import {
  parseData,
  parseSignal,
  keyId,
  signFrame,
  verifyFrame,
  type AnswerFrame,
  type DataFrame,
  type Identity,
  type OfferFrame,
  type SignalFrame,
} from '@msginq/protocol';

const defaultChannelLabel = 'room';
const defaultGatherTimeoutMs = 4_000;
const relayGraceMs = 500;

type NegotiationFrame = OfferFrame | AnswerFrame;
export type PeerRole = 'creator' | 'guest';

export interface RoutedSignal {
  readonly token: string;
  readonly frame: SignalFrame;
  readonly roomId: string;
  readonly connectionId: string;
  readonly sourceConnectionId: string;
}

export interface PeerAuthenticationContext {
  readonly roomId: string;
  readonly memberId: string;
  readonly attemptId: string;
  readonly localKeyId: string;
  readonly remoteKeyId: string;
  readonly localConnectionId: string;
  readonly remoteConnectionId: string;
  readonly remoteDescription: RTCSessionDescriptionInit;
  readonly channel: RTCDataChannel;
}

export interface PeerOptions {
  readonly roomId: string;
  readonly memberId: string;
  readonly localKeyId: string;
  readonly remoteKeyId: string;
  readonly remotePublicKey: JsonWebKey;
  readonly rosterMember: {
    readonly memberId: string;
    readonly keyId: string;
    readonly role: PeerRole;
    readonly credential?: string;
  };
  readonly localConnectionId: string;
  readonly remoteConnectionId: string;
  /**
   * TURN configuration is supplied by the already-authorized signaling
   * connection. This module never fetches, refreshes, or interprets provider
   * credentials.
   */
  readonly iceServers: readonly RTCIceServer[];
  readonly identity?: Identity;
  readonly localMemberId?: string;
  readonly attemptId?: string;
  readonly reservationId?: string;
  readonly remoteReservationId?: string;
  readonly pendingGuestReservation?: string;
  readonly channelLabel?: string;
  readonly autoStart?: boolean;
  readonly allowIncomingOffer?: boolean;
  readonly localRole: PeerRole;
  readonly remoteRole: PeerRole;
  readonly creatorKeyId: string;
  readonly creatorPublicKey: JsonWebKey;
  readonly gatherTimeoutMs?: number;
  readonly connectionFactory?: (
    configuration: RTCConfiguration,
  ) => RTCPeerConnection;
  readonly onSignal?: (
    signal: RoutedSignal,
  ) => void | Promise<void>;
  readonly signSignal?: (frame: NegotiationFrame) => Promise<string>;
  readonly verifySignal?: (
    token: string,
    frame: SignalFrame,
  ) => Promise<SignalFrame | void>;
  readonly onFrame?: (frame: DataFrame) => void | Promise<void>;
  readonly onReadyChange?: (ready: boolean) => void;
  readonly authenticatePeer?: (
    context: PeerAuthenticationContext,
  ) => boolean | Promise<boolean>;
}

export interface PeerSession {
  readonly memberId: string;
  readonly attemptId: string | undefined;
  readonly ready: boolean;
  readonly relayVerified: boolean;
  readonly authenticated: boolean;
  acceptSignal(frame: SignalFrame | RoutedSignal): Promise<void>;
  promoteGuest?(credential: string): Promise<void>;
  /** The browser's view of the transport, for troubleshooting. */
  readonly transportState?: string;
  send(frame: DataFrame): boolean;
  close(): void;
}

interface PendingOffer {
  readonly attemptId: string;
  readonly token: string;
  readonly frame: OfferFrame;
  readonly hash: string;
  answered: boolean;
}

function invalid(message: string): never {
  throw new TypeError(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireIdentifier(value: unknown, field: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 256 ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    invalid(`invalid ${field}`);
  }
  return value;
}

function randomIdentifier(): string {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi) {
    throw new Error('Web Crypto is unavailable');
  }
  const bytes = new Uint8Array(16);
  cryptoApi.getRandomValues(bytes);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '');
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '');
}

function sameFrame(left: SignalFrame, right: SignalFrame): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function parseCandidateType(line: string): string | null {
  const match = /\btyp\s+([A-Za-z0-9_-]+)/u.exec(line);
  return match?.[1]?.toLowerCase() ?? null;
}

function validateRelaySdp(sdp: string, field: string): void {
  if (typeof sdp !== 'string' || sdp.length === 0) {
    invalid(`invalid ${field}`);
  }
  const lines = sdp.split(/\r\n|\n/u);
  if (lines[0] !== 'v=0') {
    invalid(`${field} is not an SDP description`);
  }
  if (!lines.some((line) => line.startsWith('a=fingerprint:'))) {
    invalid(`${field} has no DTLS fingerprint`);
  }
  if (!lines.some((line) => line.startsWith('a=ice-ufrag:'))) {
    invalid(`${field} has no ICE username fragment`);
  }
  if (!lines.some((line) => line.startsWith('a=ice-pwd:'))) {
    invalid(`${field} has no ICE password`);
  }

  const candidates = lines.filter((line) => line.startsWith('a=candidate:'));
  if (candidates.length === 0) {
    invalid(`${field} has no ICE candidates`);
  }
  for (const candidate of candidates) {
    if (parseCandidateType(candidate) !== 'relay') {
      invalid(`${field} contains a non-relay candidate`);
    }
  }
}

function candidateStatType(stat: unknown): string | null {
  if (!isRecord(stat) || typeof stat.candidateType !== 'string') {
    return null;
  }
  return stat.candidateType.toLowerCase();
}

function statsEntries(report: RTCStatsReport): Record<string, unknown>[] {
  const entries: Record<string, unknown>[] = [];
  if (typeof report.forEach === 'function') {
    report.forEach((value) => {
      if (isRecord(value)) entries.push(value);
    });
    return entries;
  }
  const iterable = report as unknown as Iterable<unknown>;
  if (iterable && typeof iterable[Symbol.iterator] === 'function') {
    for (const value of iterable) {
      if (Array.isArray(value) && isRecord(value[1])) {
        entries.push(value[1]);
      } else if (isRecord(value)) {
        entries.push(value);
      }
    }
  }
  return entries;
}

async function selectedPairIsRelay(
  connection: RTCPeerConnection,
): Promise<boolean> {
  if (typeof connection.getStats !== 'function') {
    return false;
  }
  let report: RTCStatsReport;
  try {
    report = await connection.getStats();
  } catch {
    return false;
  }
  const entries = statsEntries(report);
  const byId = new Map<string, Record<string, unknown>>();
  for (const entry of entries) {
    if (typeof entry.id === 'string') byId.set(entry.id, entry);
  }

  const selectedIds = new Set<string>();
  for (const entry of entries) {
    if (
      entry.type === 'candidate-pair' &&
      entry.state === 'succeeded' &&
      (entry.selected === true || entry.nominated === true) &&
      typeof entry.id === 'string'
    ) {
      selectedIds.add(entry.id);
    }
  }
  for (const entry of entries) {
    if (
      entry.type === 'transport' &&
      typeof entry.selectedCandidatePairId === 'string'
    ) {
      selectedIds.add(entry.selectedCandidatePairId);
    }
  }

  for (const selectedId of selectedIds) {
    const pair = byId.get(selectedId);
    if (
      !pair ||
      typeof pair.localCandidateId !== 'string' ||
      typeof pair.remoteCandidateId !== 'string'
    ) {
      continue;
    }
    const local = byId.get(pair.localCandidateId);
    const remote = byId.get(pair.remoteCandidateId);
    if (
      candidateStatType(local) === 'relay' &&
      candidateStatType(remote) === 'relay'
    ) {
      return true;
    }
  }
  return false;
}

function configurationFor(options: PeerOptions): RTCConfiguration {
  return {
    iceServers: [...options.iceServers],
    iceTransportPolicy: 'relay',
  };
}

function channelIsReliable(channel: RTCDataChannel): boolean {
  if (channel.ordered === false) return false;
  if (
    channel.maxRetransmits !== null &&
    channel.maxRetransmits !== undefined
  ) {
    return false;
  }
  if (
    channel.maxPacketLifeTime !== null &&
    channel.maxPacketLifeTime !== undefined
  ) {
    return false;
  }
  return true;
}

function isRoutedSignal(
  input: SignalFrame | RoutedSignal,
): input is RoutedSignal {
  return (
    isRecord(input) &&
    typeof input.token === 'string' &&
    ('frame' in input || 'connectionId' in input)
  );
}

function isNegotiationFrame(frame: SignalFrame): frame is NegotiationFrame {
  return frame.type === 'offer' || frame.type === 'answer';
}

async function offerHash(token: string): Promise<string> {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi) throw new Error('Web Crypto is unavailable');
  const digest = await cryptoApi.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(token),
  );
  return encodeBase64Url(new Uint8Array(digest));
}

export function createPeer(options: PeerOptions): PeerSession {
  requireIdentifier(options.roomId, 'room ID');
  requireIdentifier(options.memberId, 'member ID');
  requireIdentifier(options.localKeyId, 'local key ID');
  requireIdentifier(options.remoteKeyId, 'remote key ID');
  if (options.localKeyId === options.remoteKeyId) {
    invalid('peer keys must be distinct');
  }
  if (!Array.isArray(options.iceServers)) {
    invalid('ICE servers are required');
  }
  if (!options.remotePublicKey || typeof options.remotePublicKey !== 'object') {
    invalid('remote public key is required');
  }

  if (
    options.localRole === undefined ||
    options.remoteRole === undefined ||
    options.creatorKeyId === undefined ||
    options.creatorPublicKey === undefined ||
    !options.rosterMember
  ) {
    invalid('explicit peer authorization context is required');
  }
  if (
    (options.localRole !== 'creator' && options.localRole !== 'guest') ||
    (options.remoteRole !== 'creator' && options.remoteRole !== 'guest') ||
    (options.rosterMember.role !== 'creator' &&
      options.rosterMember.role !== 'guest')
  ) {
    invalid('invalid peer authorization role');
  }
  if (
    options.localConnectionId === undefined ||
    options.remoteConnectionId === undefined
  ) {
    invalid('local and remote connection IDs are required');
  }
  requireIdentifier(options.localConnectionId, 'local connection ID');
  requireIdentifier(options.remoteConnectionId, 'remote connection ID');
  requireIdentifier(options.rosterMember.memberId, 'roster member ID');
  requireIdentifier(options.rosterMember.keyId, 'roster member key ID');
  requireIdentifier(options.creatorKeyId, 'creator key ID');
  if (!options.creatorPublicKey || typeof options.creatorPublicKey !== 'object') {
    invalid('invalid creator public key');
  }
  if (options.rosterMember.memberId !== options.memberId) {
    invalid('roster member does not match peer member');
  }
  const provisionalGuest = options.pendingGuestReservation !== undefined;
  if (provisionalGuest) {
    if (
      options.localRole !== 'creator' ||
      options.remoteRole !== 'guest' ||
      options.memberId !== options.remoteKeyId ||
      options.rosterMember.memberId !== options.remoteKeyId ||
      options.rosterMember.keyId !== options.remoteKeyId ||
      options.rosterMember.credential !== undefined
    ) {
      invalid('invalid provisional guest identity');
    }
  }
  if (options.rosterMember.keyId !== options.remoteKeyId) {
    invalid('roster member does not match peer key');
  }
  if (options.rosterMember.role !== options.remoteRole) {
    invalid('roster member does not match peer role');
  }
  if (
    options.localRole === 'creator' &&
    options.creatorKeyId !== options.localKeyId
  ) {
    invalid('creator key ID does not match local role');
  }
  if (
    options.remoteRole === 'creator' &&
    options.creatorKeyId !== options.remoteKeyId
  ) {
    invalid('creator key ID does not match remote role');
  }
  if (options.reservationId !== undefined) {
    requireIdentifier(options.reservationId, 'reservation ID');
  }
  if (options.remoteReservationId !== undefined) {
    requireIdentifier(options.remoteReservationId, 'remote reservation ID');
  }
  if (options.localMemberId !== undefined) {
    requireIdentifier(options.localMemberId, 'local member ID');
  }
  const creatorKeyId = options.creatorKeyId;
  const creatorPublicKey = options.creatorPublicKey;
  const remoteIsCreator = options.remoteRole === 'creator';
  const localIsCreator = options.localRole === 'creator';
  const channelLabel = options.channelLabel ?? defaultChannelLabel;
  const gatherTimeoutMs = options.gatherTimeoutMs ?? defaultGatherTimeoutMs;
  if (
    !Number.isInteger(gatherTimeoutMs) ||
    gatherTimeoutMs <= 0 ||
    gatherTimeoutMs > 120_000
  ) {
    invalid('invalid ICE gathering timeout');
  }
  const factory =
    options.connectionFactory ??
    ((configuration: RTCConfiguration) => new RTCPeerConnection(configuration));
  const connection = factory(configurationFor(options));
  const localIsOfferer = options.localKeyId < options.remoteKeyId;

  let closed = false;
  let channel: RTCDataChannel | undefined;
  let activeAttemptId = options.attemptId;
  let remoteDescription: RTCSessionDescriptionInit | undefined;
  let pendingOffer: PendingOffer | undefined;
  let acceptedOfferAttemptId: string | undefined;
  let relayVerified = false;
  let authenticated = false;
  let ready = false;
  let relayCheckInFlight: Promise<void> | undefined;
  let readyCheckPending = false;
  let authenticationInFlight: Promise<boolean> | undefined;
  let lifecycle = 0;
  const gatheringCancellations = new Set<() => void>();
  let terminal = false;
  let authorityVerified = false;
  let localAdmitted = localIsCreator || options.localMemberId !== undefined;
  let promotedMemberId: string | undefined;
  let promotedCredential: string | undefined;
  let authorityVerification: Promise<void> | undefined;
  let terminate: () => void = () => undefined;
  const bootstrapFrames: string[] = [];
  let initialReadinessPending = true;
  let drainingBootstrap = false;

  const setReady = (value: boolean): void => {
    if (ready === value) return;
    ready = value;
    try {
      options.onReadyChange?.(value);
    } catch {
      // Session observers must not break peer lifecycle.
    }
  };

  const isLive = (generation: number): boolean =>
    !closed && lifecycle === generation;

  const requireLive = (generation: number): void => {
    if (!isLive(generation)) {
      throw new Error('peer is closed');
    }
  };

  const verifyAuthority = async (): Promise<void> => {
    if (authorityVerified) return;
    if (!authorityVerification) {
      authorityVerification = (async () => {
        const [creatorId, remoteId] = await Promise.all([
          keyId(creatorPublicKey),
          keyId(options.remotePublicKey),
        ]);
        if (creatorId !== creatorKeyId) {
          throw new Error('creator public key does not match pinned key ID');
        }
        if (remoteId !== options.remoteKeyId) {
          throw new Error('remote public key does not match pinned key ID');
        }
        if (
          (options.remoteRole === 'creator' &&
            creatorId !== options.remoteKeyId) ||
          (options.localRole === 'creator' &&
            creatorId !== options.localKeyId)
        ) {
          throw new Error('creator public key does not match peer role');
        }
        if (options.rosterMember.role === 'guest') {
          if (provisionalGuest) {
            const reservation = await verifyFrame(
              options.pendingGuestReservation as string,
              creatorPublicKey,
            );
            if (
              reservation.type !== 'seat-reservation' ||
              reservation.roomId !== options.roomId ||
              reservation.guestKeyId !== options.remoteKeyId
            ) {
              throw new Error('creator-signed guest reservation mismatch');
            }
          } else if (!options.rosterMember.credential) {
            throw new Error('creator-signed roster credential is required');
          } else {
            const member = await verifyFrame(
              options.rosterMember.credential,
              creatorPublicKey,
            );
            if (
              member.type !== 'member' ||
              member.roomId !== options.roomId ||
              member.guestKeyId !== options.rosterMember.keyId ||
              member.memberId !== options.rosterMember.memberId ||
              (options.remoteReservationId !== undefined &&
                member.reservationId !== options.remoteReservationId)
            ) {
              throw new Error('creator-signed roster credential mismatch');
            }
          }
        }
        authorityVerified = true;
      })();
    }
    await authorityVerification;
  };

  const emitSignal = async (
    frame: NegotiationFrame,
    token: string,
  ): Promise<void> => {
    if (!options.onSignal) return;
    await options.onSignal({
      token,
      frame,
      roomId: options.roomId,
      connectionId: options.remoteConnectionId,
      sourceConnectionId: options.localConnectionId,
    });
  };

  const signSignal = async (frame: NegotiationFrame): Promise<string> => {
    if (options.signSignal) {
      return options.signSignal(frame);
    }
    if (!options.identity || options.identity.keyId !== options.localKeyId) {
      throw new Error('a matching signing identity is required');
    }
    return signFrame(options.identity, frame);
  };

  const refreshReady = async (): Promise<void> => {
    const generation = lifecycle;
    if (
      !isLive(generation) ||
      !channel ||
      channel.readyState !== 'open' ||
      !remoteDescription ||
      !authorityVerified
    ) {
      setReady(false);
      return;
    }
    const selectedRelay = await selectedPairIsRelay(connection);
    if (!isLive(generation)) return;
    relayVerified = selectedRelay;
    if (!relayVerified) {
      authenticated = false;
      setReady(false);
      return;
    }
    if (options.authenticatePeer) {
      if (!authenticationInFlight) {
        authenticationInFlight = Promise.resolve(
          options.authenticatePeer({
            roomId: options.roomId,
            memberId: options.memberId,
            attemptId: activeAttemptId as string,
            localKeyId: options.localKeyId,
            remoteKeyId: options.remoteKeyId,
            localConnectionId: options.localConnectionId,
            remoteConnectionId: options.remoteConnectionId,
            remoteDescription,
            channel,
          }),
        )
          .then((result) => result === true)
          .catch(() => {
            return false;
          })
          .finally(() => {
            authenticationInFlight = undefined;
          });
      }
      const authentication = authenticationInFlight;
      if (!authentication) return;
      const authenticatedResult = await authentication;
      if (!isLive(generation)) return;
      authenticated = authenticatedResult;
    } else {
      // The signed SDP is pinned to the remote identity and DTLS checks its
      // fingerprint before the data channel can open.
      if (!isLive(generation)) return;
      authenticated = true;
    }
    if (!isLive(generation)) return;
    setReady(relayVerified && authenticated && channel.readyState === 'open');
    if (ready) {
      initialReadinessPending = false;
      void drainBootstrap();
    }
  };

  const scheduleReadyCheck = (): void => {
    if (closed) return;
    if (relayCheckInFlight) {
      readyCheckPending = true;
      return;
    }
    relayCheckInFlight = refreshReady().finally(() => {
      relayCheckInFlight = undefined;
      if (!closed && readyCheckPending) {
        readyCheckPending = false;
        scheduleReadyCheck();
      }
    });
  };

  const wireChannel = (candidate: RTCDataChannel): void => {
    if (
      channel ||
      candidate.label !== channelLabel ||
      !channelIsReliable(candidate)
    ) {
      try {
        candidate.close();
      } catch {
        // A malformed or duplicate channel is not a usable session.
      }
      return;
    }
    channel = candidate;
    candidate.onopen = scheduleReadyCheck;
    candidate.onmessage = (event: MessageEvent): void => {
      if (typeof event.data !== 'string') {
        return;
      }
      if (!ready) {
        if (
          !initialReadinessPending ||
          closed ||
          terminal ||
          channel !== candidate ||
          candidate.readyState !== 'open' ||
          !remoteIsCreator ||
          options.localRole !== 'guest' ||
          event.data.length > 65_536 ||
          bootstrapFrames.length >= 2
        ) return;
        let type: unknown;
        try {
          const value: unknown = JSON.parse(event.data);
          type = isRecord(value) ? value.type : undefined;
        } catch {
          return;
        }
        if (
          (bootstrapFrames.length === 0 && type !== 'welcome') ||
          (bootstrapFrames.length === 1 && type !== 'roster')
        ) return;
        bootstrapFrames.push(event.data);
        return;
      }
      void handleDataFrame(event).catch(() => undefined);
    };
    candidate.onclose = () => {
      bootstrapFrames.length = 0;
      initialReadinessPending = false;
      setReady(false);
      relayVerified = false;
      authenticated = false;
    };
    scheduleReadyCheck();
  };

  const dataFrameAllowed = (frame: DataFrame): boolean => {
    if (!authorityVerified) return false;
    if (!authenticated) return false;
    if (provisionalGuest && promotedMemberId === undefined) return false;
    if ((frame.type === 'audience-request' || frame.type === 'audience-assignment' ||
      frame.type === 'audience-rejected' || frame.type === 'chat-message' || frame.type === 'reaction-message' ||
      frame.type === 'sync-request' || frame.type === 'sync-done' ||
      frame.type === 'typing' || frame.type === 'nickname' || frame.type === 'receipt') && !localAdmitted) return false;
    if (frame.type === 'audience-request') {
      return options.localRole === 'creator' && options.remoteRole === 'guest';
    }
    if (frame.type === 'audience-assignment' || frame.type === 'audience-rejected') {
      return options.localRole === 'guest' && options.remoteRole === 'creator';
    }
    if (frame.type === 'chat-message' || frame.type === 'reaction-message' || frame.type === 'typing' || frame.type === 'nickname' || frame.type === 'receipt' ||
        frame.type === 'sync-request' || frame.type === 'sync-done') {
      return true;
    }
    if (frame.type === 'room-end') {
      return (
        remoteIsCreator &&
        frame.creatorKeyId === creatorKeyId
      );
    }
    if (frame.type === 'welcome') {
      return (
        remoteIsCreator &&
        options.localRole === 'guest' &&
        options.reservationId !== undefined
      );
    }
    if (frame.type === 'roster') {
      return (
        remoteIsCreator &&
        options.localRole === 'guest' &&
        frame.creatorKeyId === creatorKeyId
      );
    }
    if (frame.type === 'guest-leave') {
      return (
        !remoteIsCreator &&
        options.localRole === 'creator' &&
        frame.guestKeyId === options.remoteKeyId &&
        frame.memberId === (promotedMemberId ?? options.rosterMember.memberId)
      );
    }
    if (
      frame.type !== 'liveness-challenge' &&
      frame.type !== 'liveness-response'
    ) {
      return false;
    }
    return (
      frame.fromKeyId === options.remoteKeyId &&
      frame.toKeyId === options.localKeyId
    );
  };

  const handleDataFrame = async (event: MessageEvent): Promise<void> => {
    if (
      terminal ||
      !ready ||
      !authenticated ||
      typeof event.data !== 'string'
    ) {
      return;
    }
    let frame: DataFrame;
    try {
      frame = parseData(JSON.parse(event.data));
    } catch {
      return;
    }
    if (frame.roomId !== options.roomId) {
      return;
    }
    const generation = lifecycle;
    try {
      await verifyAuthority();
    } catch {
      return;
    }
    if (!isLive(generation) || !dataFrameAllowed(frame)) {
      return;
    }
    if (frame.type === 'room-end' && 'credential' in frame) {
      try {
        const signed = await verifyFrame(frame.credential, creatorPublicKey);
        if (
          !isLive(generation) ||
          signed.type !== 'room-end' ||
          signed.roomId !== frame.roomId ||
          signed.creatorKeyId !== frame.creatorKeyId
        ) {
          return;
        }
      } catch {
        return;
      }
    }
    if (frame.type === 'room-end' && !('credential' in frame)) {
      return;
    }
    if (frame.type === 'roster') {
      try {
        const signed = await verifyFrame(frame.credential, creatorPublicKey);
        if (
          !isLive(generation) ||
          signed.type !== 'roster' ||
          signed.roomId !== frame.roomId ||
          signed.creatorKeyId !== frame.creatorKeyId ||
          signed.revision !== frame.revision
        ) {
          return;
        }
      } catch {
        return;
      }
    }
    if (frame.type === 'guest-leave') {
      try {
        const signed = await verifyFrame(frame.credential, options.remotePublicKey);
        if (
          !isLive(generation) ||
          signed.type !== 'guest-leave' ||
          signed.roomId !== frame.roomId ||
          signed.guestKeyId !== frame.guestKeyId ||
          signed.memberId !== frame.memberId
        ) {
          return;
        }
      } catch {
        return;
      }
    }
    if (
      frame.type === 'liveness-challenge' ||
      frame.type === 'liveness-response'
    ) {
      try {
        const signed = await verifyFrame(frame.credential, options.remotePublicKey);
        if (
          !isLive(generation) ||
          signed.type !== frame.type ||
          signed.roomId !== frame.roomId ||
          signed.fromKeyId !== frame.fromKeyId ||
          signed.toKeyId !== frame.toKeyId ||
          signed.nonce !== frame.nonce
        ) {
          return;
        }
      } catch {
        return;
      }
    }
    if (frame.type === 'welcome') {
      let credential: Awaited<ReturnType<typeof verifyFrame>>;
      try {
        credential = await verifyFrame(frame.credential, creatorPublicKey);
      } catch {
        return;
      }
      if (
        !isLive(generation) ||
        credential.type !== 'member' ||
        credential.roomId !== options.roomId ||
        credential.guestKeyId !== options.localKeyId ||
        (options.localMemberId !== undefined &&
          credential.memberId !== options.localMemberId) ||
        credential.reservationId !== options.reservationId
      ) {
        return;
      }
      localAdmitted = true;
    }
    if (frame.type === 'room-end') {
      terminal = true;
      try {
        await options.onFrame?.(frame);
      } finally {
        terminate();
      }
      return;
    }
    if (!options.onFrame) return;
    await options.onFrame(frame);
  };

  const drainBootstrap = async (): Promise<void> => {
    if (drainingBootstrap) return;
    drainingBootstrap = true;
    try {
      while (bootstrapFrames.length > 0) {
        const currentChannel = channel;
        if (
          closed ||
          terminal ||
          !ready ||
          !currentChannel ||
          currentChannel.readyState !== 'open'
        ) {
          bootstrapFrames.length = 0;
          return;
        }
        const data = bootstrapFrames.shift();
        if (data === undefined) return;
        await handleDataFrame({ data } as MessageEvent);
      }
    } finally {
      drainingBootstrap = false;
    }
  };

  connection.ondatachannel = (event: RTCDataChannelEvent): void => {
    wireChannel(event.channel);
  };
  connection.onconnectionstatechange = scheduleReadyCheck;
  connection.oniceconnectionstatechange = scheduleReadyCheck;

  if (localIsOfferer) {
    const created = connection.createDataChannel(channelLabel, {
      ordered: true,
    });
    if (!channelIsReliable(created)) {
      connection.close();
      throw new Error('reliable ordered data channel is required');
    }
    wireChannel(created);
  }

  const waitForGathering = async (): Promise<void> => {
    if (connection.iceGatheringState === 'complete') return;
    await new Promise<void>((resolve, reject) => {
      // Declared before finish() because finish closes over them; each is
      // assigned exactly once below.
      // eslint-disable-next-line prefer-const
      let timer: ReturnType<typeof setTimeout> | undefined;
      let relayTimer: ReturnType<typeof setTimeout> | undefined;
      const previous = connection.onicegatheringstatechange;
      let settled = false;
      // eslint-disable-next-line prefer-const
      let cancel: () => void;
      const finish = (error?: Error): void => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (relayTimer) clearTimeout(relayTimer);
        connection.onicecandidate = null;
        gatheringCancellations.delete(cancel);
        if (connection.onicegatheringstatechange === handler) {
          connection.onicegatheringstatechange = previous;
        }
        if (error) reject(error);
        else resolve();
      };
      const handler = (event: Event): void => {
        previous?.call(connection, event);
        if (connection.iceGatheringState === 'complete') finish();
      };
      cancel = () => finish(new Error('peer is closed'));
      gatheringCancellations.add(cancel);
      connection.onicegatheringstatechange = handler;
      // One relay route is enough to connect. Browsers can spend many seconds
      // on unreachable ones, such as IPv6, so give the rest only a moment.
      connection.onicecandidate = ({ candidate }) => {
        if (candidate && / typ relay(?: |$)/u.test(candidate.candidate)) {
          relayTimer ??= setTimeout(() => finish(), relayGraceMs);
        }
      };
      timer = setTimeout(() => {
        finish();
      }, gatherTimeoutMs);
    });
  };

  const startOffer = async (): Promise<void> => {
    const generation = lifecycle;
    if (!isLive(generation) || pendingOffer) return;
    await verifyAuthority();
    requireLive(generation);
    activeAttemptId ??= randomIdentifier();
    const offer = await connection.createOffer();
    requireLive(generation);
    if (offer.type !== 'offer' || typeof offer.sdp !== 'string') {
      throw new Error('invalid local offer');
    }
    await connection.setLocalDescription(offer);
    requireLive(generation);
    await waitForGathering();
    requireLive(generation);
    const local = connection.localDescription;
    if (!local || local.type !== 'offer' || typeof local.sdp !== 'string') {
      throw new Error('missing gathered local offer');
    }
    validateRelaySdp(local.sdp, 'local offer');
    const frame: OfferFrame = {
      v: 1,
      type: 'offer',
      roomId: options.roomId,
      attemptId: activeAttemptId,
      fromKeyId: options.localKeyId,
      toKeyId: options.remoteKeyId,
      fromConnectionId: options.localConnectionId,
      toConnectionId: options.remoteConnectionId,
      sdp: local.sdp,
    };
    const token = await signSignal(frame);
    requireLive(generation);
    const hash = await offerHash(token);
    requireLive(generation);
    pendingOffer = {
      attemptId: activeAttemptId,
      token,
      frame,
      hash,
      answered: false,
    };
    requireLive(generation);
    await emitSignal(frame, token);
  };

  const startAnswer = async (
    frame: OfferFrame,
    token: string,
  ): Promise<void> => {
    const generation = lifecycle;
    requireLive(generation);
    await verifyAuthority();
    requireLive(generation);
    await connection.setRemoteDescription({
      type: 'offer',
      sdp: frame.sdp,
    });
    requireLive(generation);
    remoteDescription = { type: 'offer', sdp: frame.sdp };
    const answer = await connection.createAnswer();
    requireLive(generation);
    if (answer.type !== 'answer' || typeof answer.sdp !== 'string') {
      throw new Error('invalid local answer');
    }
    await connection.setLocalDescription(answer);
    requireLive(generation);
    await waitForGathering();
    requireLive(generation);
    const local = connection.localDescription;
    if (!local || local.type !== 'answer' || typeof local.sdp !== 'string') {
      throw new Error('missing gathered local answer');
    }
    validateRelaySdp(local.sdp, 'local answer');
    const answerFrame: AnswerFrame = {
      v: 1,
      type: 'answer',
      roomId: options.roomId,
      attemptId: frame.attemptId,
      fromKeyId: options.localKeyId,
      toKeyId: options.remoteKeyId,
      fromConnectionId: options.localConnectionId,
      toConnectionId: options.remoteConnectionId,
      offerHash: await offerHash(token),
      sdp: local.sdp,
    };
    requireLive(generation);
    const answerToken = await signSignal(answerFrame);
    requireLive(generation);
    await emitSignal(answerFrame, answerToken);
  };

  const acceptSignal = async (
    input: SignalFrame | RoutedSignal,
  ): Promise<void> => {
    if (closed) throw new Error('peer is closed');

    let token = '';
    let candidate: SignalFrame;
    let outerRoomId: string | undefined;
    let connectionId: string | undefined;
    let sourceConnectionId: string | undefined;
    if (isRoutedSignal(input)) {
      token = input.token;
      connectionId = input.connectionId;
      sourceConnectionId = input.sourceConnectionId;
      outerRoomId = input.roomId;
      candidate = input.frame ?? ({} as SignalFrame);
    } else {
      candidate = input;
    }
    const parsedCandidate = parseSignal(candidate);
    // Every path below either assigns this or throws, so the frame is always
    // set before it is read.
    let frame: SignalFrame;
    if (token) {
      if ((await keyId(options.remotePublicKey)) !== options.remoteKeyId) {
        throw new Error('remote key ID does not match pinned key');
      }
      const verified = await verifyFrame(token, options.remotePublicKey);
      const parsedVerified = parseSignal(verified);
      if (!sameFrame(parsedCandidate, parsedVerified)) {
        throw new Error('signaling token and frame differ');
      }
      frame = parsedVerified;
    } else {
      throw new Error('signed signaling token required');
    }
    if (options.verifySignal) {
      const verified = await options.verifySignal(token, frame);
      if (verified) {
        const parsedVerified = parseSignal(verified);
        if (!sameFrame(frame, parsedVerified)) {
          throw new Error('signal verifier changed the signed frame');
        }
        frame = parsedVerified;
      }
    }
    if (closed) throw new Error('peer is closed');
    if (!isNegotiationFrame(frame)) {
      throw new Error('unsupported peer signal');
    }
    if (
      sourceConnectionId === undefined ||
      connectionId === undefined ||
      sourceConnectionId !== frame.fromConnectionId ||
      connectionId !== frame.toConnectionId ||
      sourceConnectionId !== options.remoteConnectionId ||
      connectionId !== options.localConnectionId
    ) {
      throw new Error('signaling connection mismatch');
    }
    if (
      outerRoomId !== options.roomId ||
      frame.roomId !== options.roomId ||
      frame.fromKeyId !== options.remoteKeyId ||
      frame.toKeyId !== options.localKeyId
    ) {
      throw new Error('peer signal identity mismatch');
    }
    await verifyAuthority();
    if (closed) throw new Error('peer is closed');
    if (activeAttemptId !== undefined && frame.attemptId !== activeAttemptId) {
      throw new Error('stale peer signal');
    }
    activeAttemptId ??= frame.attemptId;

    if (frame.type === 'offer') {
      if (
        localIsOfferer &&
        !options.allowIncomingOffer &&
        !pendingOffer
      ) {
        throw new Error('offerer cannot accept an unsolicited offer');
      }
      if (pendingOffer && pendingOffer.frame.attemptId === frame.attemptId) {
        throw new Error('duplicate offer');
      }
      if (acceptedOfferAttemptId === frame.attemptId) {
        throw new Error('duplicate offer');
      }
      validateRelaySdp(frame.sdp, 'remote offer');
      acceptedOfferAttemptId = frame.attemptId;
      await startAnswer(frame, token);
      return;
    }

    if (!pendingOffer || pendingOffer.attemptId !== frame.attemptId) {
      throw new Error('answer has no pending offer');
    }
    if (pendingOffer.answered) {
      throw new Error('duplicate answer');
    }
    if (frame.offerHash !== pendingOffer.hash) {
      throw new Error('answer does not bind to the offer');
    }
    validateRelaySdp(frame.sdp, 'remote answer');
    pendingOffer.answered = true;
    await connection.setRemoteDescription({
      type: 'answer',
      sdp: frame.sdp,
    });
    if (closed) throw new Error('peer is closed');
    remoteDescription = { type: 'answer', sdp: frame.sdp };
    scheduleReadyCheck();
  };

  const send = (frame: DataFrame): boolean => {
    if (
      terminal ||
      !ready ||
      !channel ||
      channel.readyState !== 'open'
    ) {
      return false;
    }
    let parsed: DataFrame;
    try {
      parsed = parseData(frame);
    } catch {
      return false;
    }
    if (parsed.roomId !== options.roomId) return false;
    if (provisionalGuest && promotedMemberId === undefined) return false;
    if ((parsed.type === 'audience-request' || parsed.type === 'audience-assignment' ||
      parsed.type === 'audience-rejected' || parsed.type === 'chat-message' || parsed.type === 'reaction-message' ||
      parsed.type === 'sync-request' || parsed.type === 'sync-done' ||
      parsed.type === 'typing' || parsed.type === 'nickname' || parsed.type === 'receipt') &&
      !localAdmitted) return false;
    if (parsed.type === 'audience-request' &&
      !(options.localRole === 'guest' && options.remoteRole === 'creator')) return false;
    if (
      (parsed.type === 'audience-assignment' || parsed.type === 'audience-rejected') &&
      !(options.localRole === 'creator' && options.remoteRole === 'guest')
    ) return false;
    if (parsed.type === 'room-end' && !('credential' in parsed)) {
      return false;
    }
    if (parsed.type === 'room-end') {
      if (!localIsCreator || parsed.creatorKeyId !== creatorKeyId) return false;
    } else if (parsed.type === 'welcome') {
      if (
        !localIsCreator ||
        options.remoteRole === 'creator' ||
        (options.reservationId === undefined && !provisionalGuest)
      ) {
        return false;
      }
      if (
        provisionalGuest &&
        parsed.credential !== promotedCredential
      ) {
        return false;
      }
    } else if (parsed.type === 'roster') {
      if (
        !localIsCreator ||
        options.remoteRole !== 'guest' ||
        parsed.creatorKeyId !== creatorKeyId
      ) {
        return false;
      }
    } else if (parsed.type === 'guest-leave') {
      if (
        localIsCreator ||
        options.remoteRole !== 'creator' ||
        parsed.guestKeyId !== options.localKeyId
      ) {
        return false;
      }
    } else if (
      (parsed.type === 'liveness-challenge' ||
        parsed.type === 'liveness-response') &&
      (parsed.fromKeyId !== options.localKeyId ||
        parsed.toKeyId !== options.remoteKeyId)
    ) {
      return false;
    }
    try {
      channel.send(JSON.stringify(parsed));
      return true;
    } catch {
      setReady(false);
      return false;
    }
  };

  const close = (): void => {
    if (closed) return;
    closed = true;
    lifecycle += 1;
    bootstrapFrames.length = 0;
    const cancellations = [...gatheringCancellations];
    gatheringCancellations.clear();
    connection.onicegatheringstatechange = null;
    for (const cancel of cancellations) cancel();
    setReady(false);
    relayVerified = false;
    authenticated = false;
    try {
      connection.close();
    } catch {
      // The browser may already have closed the transport.
    }
  };
  terminate = close;

  if (options.autoStart !== false && localIsOfferer) {
    queueMicrotask(() => {
      void startOffer().catch(close);
    });
  }

  return {
    get memberId() {
      return promotedMemberId ?? options.memberId;
    },
    get attemptId() {
      return activeAttemptId;
    },
    get ready() {
      return ready;
    },
    get relayVerified() {
      return relayVerified;
    },
    get transportState() {
      return closed ? 'closed' : connection.connectionState;
    },
    get authenticated() {
      return authenticated;
    },
    acceptSignal,
    async promoteGuest(credential: string) {
      if (!provisionalGuest) throw new Error('peer is not provisional');
      if (closed || !ready || !relayVerified || !authenticated) {
        throw new Error('provisional peer is not ready');
      }
      const signed = await verifyFrame(credential, creatorPublicKey);
      if (
        signed.type !== 'member' ||
        signed.roomId !== options.roomId ||
        signed.guestKeyId !== options.remoteKeyId
      ) {
        throw new Error('creator-signed member credential mismatch');
      }
      const reservation = await verifyFrame(
        options.pendingGuestReservation as string,
        creatorPublicKey,
      );
      if (
        reservation.type !== 'seat-reservation' ||
        signed.reservationId !== reservation.reservationId ||
        signed.inviteId !== reservation.inviteId
      ) {
        throw new Error('member credential does not match reservation');
      }
      if (closed || !ready || !relayVerified || !authenticated) {
        throw new Error('provisional peer is no longer ready');
      }
      if (
        promotedCredential !== undefined &&
        promotedCredential !== credential
      ) {
        throw new Error('provisional peer already promoted');
      }
      promotedCredential = credential;
      promotedMemberId = signed.memberId;
    },
    send,
    close,
  };
}
