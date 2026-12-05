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
const defaultGatherTimeoutMs = 15_000;

type NegotiationFrame = OfferFrame | AnswerFrame;

export interface RoutedSignal {
  readonly token: string;
  readonly frame?: SignalFrame;
  readonly roomId?: string;
  readonly connectionId?: string;
}

export interface PeerAuthenticationContext {
  readonly roomId: string;
  readonly memberId: string;
  readonly attemptId: string;
  readonly localKeyId: string;
  readonly remoteKeyId: string;
  readonly remoteDescription: RTCSessionDescriptionInit;
  readonly channel: RTCDataChannel;
}

export interface PeerOptions {
  readonly roomId: string;
  readonly memberId: string;
  readonly localKeyId: string;
  readonly remoteKeyId: string;
  readonly remotePublicKey: JsonWebKey;
  /**
   * TURN configuration is supplied by the already-authorized signaling
   * connection. This module never fetches, refreshes, or interprets provider
   * credentials.
   */
  readonly iceServers: readonly RTCIceServer[];
  readonly identity?: Identity;
  readonly attemptId?: string;
  readonly remoteConnectionId?: string;
  readonly channelLabel?: string;
  readonly autoStart?: boolean;
  readonly allowIncomingOffer?: boolean;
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

  const factory =
    options.connectionFactory ??
    ((configuration: RTCConfiguration) => new RTCPeerConnection(configuration));
  const connection = factory(configurationFor(options));
  const localIsOfferer = options.localKeyId < options.remoteKeyId;
  const channelLabel = options.channelLabel ?? defaultChannelLabel;
  const gatherTimeoutMs = options.gatherTimeoutMs ?? defaultGatherTimeoutMs;
  if (
    !Number.isInteger(gatherTimeoutMs) ||
    gatherTimeoutMs <= 0 ||
    gatherTimeoutMs > 120_000
  ) {
    invalid('invalid ICE gathering timeout');
  }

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
  let authenticationInFlight: Promise<void> | undefined;

  const emitSignal = async (
    frame: NegotiationFrame,
    token: string,
  ): Promise<void> => {
    if (!options.onSignal) return;
    await options.onSignal({
      token,
      frame,
      connectionId: options.remoteConnectionId,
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
    if (
      closed ||
      !channel ||
      channel.readyState !== 'open' ||
      !remoteDescription
    ) {
      ready = false;
      return;
    }
    relayVerified = await selectedPairIsRelay(connection);
    if (!relayVerified) {
      authenticated = false;
      ready = false;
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
            remoteDescription,
            channel,
          }),
        )
          .then((result) => {
            authenticated = result === true;
          })
          .catch(() => {
            authenticated = false;
          })
          .finally(() => {
            authenticationInFlight = undefined;
          });
      }
      await authenticationInFlight;
    } else {
      // The signed SDP is pinned to the remote identity and DTLS checks its
      // fingerprint before the data channel can open.
      authenticated = true;
    }
    ready = relayVerified && authenticated && channel.readyState === 'open';
  };

  const scheduleReadyCheck = (): void => {
    if (relayCheckInFlight) {
      readyCheckPending = true;
      return;
    }
    relayCheckInFlight = refreshReady().finally(() => {
      relayCheckInFlight = undefined;
      if (readyCheckPending) {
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
      if (!ready || !options.onFrame || typeof event.data !== 'string') {
        return;
      }
      try {
        const frame = parseData(JSON.parse(event.data));
        if (frame.roomId !== options.roomId) return;
        void Promise.resolve(options.onFrame(frame)).catch(() => undefined);
      } catch {
        // Invalid or out-of-room application data is ignored.
      }
    };
    candidate.onclose = () => {
      ready = false;
      relayVerified = false;
      authenticated = false;
    };
    scheduleReadyCheck();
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
      let timer: ReturnType<typeof setTimeout> | undefined;
      const previous = connection.onicegatheringstatechange;
      const finish = (error?: Error): void => {
        if (timer) clearTimeout(timer);
        connection.onicegatheringstatechange = previous;
        if (error) reject(error);
        else resolve();
      };
      connection.onicegatheringstatechange = (event: Event): void => {
        previous?.call(connection, event);
        if (connection.iceGatheringState === 'complete') finish();
      };
      timer = setTimeout(() => {
        finish(new Error('ICE gathering timed out'));
      }, gatherTimeoutMs);
    });
  };

  const startOffer = async (): Promise<void> => {
    if (closed || pendingOffer) return;
    activeAttemptId ??= randomIdentifier();
    const offer = await connection.createOffer();
    if (offer.type !== 'offer' || typeof offer.sdp !== 'string') {
      throw new Error('invalid local offer');
    }
    await connection.setLocalDescription(offer);
    await waitForGathering();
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
      sdp: local.sdp,
    };
    const token = await signSignal(frame);
    pendingOffer = {
      attemptId: activeAttemptId,
      token,
      frame,
      hash: await offerHash(token),
      answered: false,
    };
    await emitSignal(frame, token);
  };

  const startAnswer = async (
    frame: OfferFrame,
    token: string,
  ): Promise<void> => {
    if (closed) return;
    await connection.setRemoteDescription({
      type: 'offer',
      sdp: frame.sdp,
    });
    remoteDescription = { type: 'offer', sdp: frame.sdp };
    const answer = await connection.createAnswer();
    if (answer.type !== 'answer' || typeof answer.sdp !== 'string') {
      throw new Error('invalid local answer');
    }
    await connection.setLocalDescription(answer);
    await waitForGathering();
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
      offerHash: await offerHash(token),
      sdp: local.sdp,
    };
    await emitSignal(answerFrame, await signSignal(answerFrame));
  };

  const acceptSignal = async (
    input: SignalFrame | RoutedSignal,
  ): Promise<void> => {
    if (closed) throw new Error('peer is closed');

    let token = '';
    let candidate: SignalFrame;
    let outerRoomId: string | undefined;
    let connectionId: string | undefined;
    if (isRoutedSignal(input)) {
      token = input.token;
      connectionId = input.connectionId;
      outerRoomId = input.roomId;
      candidate = input.frame ?? ({} as SignalFrame);
    } else {
      candidate = input;
    }
    const parsedCandidate = parseSignal(candidate);
    let frame = parsedCandidate;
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
    if (!isNegotiationFrame(frame)) {
      throw new Error('unsupported peer signal');
    }
    if (
      connectionId !== undefined &&
      options.remoteConnectionId !== undefined &&
      connectionId !== options.remoteConnectionId
    ) {
      throw new Error('signaling connection mismatch');
    }
    if (
      (outerRoomId !== undefined && outerRoomId !== options.roomId) ||
      frame.roomId !== options.roomId ||
      frame.fromKeyId !== options.remoteKeyId ||
      frame.toKeyId !== options.localKeyId
    ) {
      throw new Error('peer signal identity mismatch');
    }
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
    remoteDescription = { type: 'answer', sdp: frame.sdp };
    scheduleReadyCheck();
  };

  const send = (frame: DataFrame): boolean => {
    if (!ready || !channel || channel.readyState !== 'open') return false;
    let parsed: DataFrame;
    try {
      parsed = parseData(frame);
    } catch {
      return false;
    }
    if (parsed.roomId !== options.roomId) return false;
    try {
      channel.send(JSON.stringify(parsed));
      return true;
    } catch {
      ready = false;
      return false;
    }
  };

  const close = (): void => {
    if (closed) return;
    closed = true;
    ready = false;
    relayVerified = false;
    authenticated = false;
    try {
      connection.close();
    } catch {
      // The browser may already have closed the transport.
    }
  };

  if (options.autoStart !== false && localIsOfferer) {
    queueMicrotask(() => {
      void startOffer().catch(close);
    });
  }

  return {
    memberId: options.memberId,
    get attemptId() {
      return activeAttemptId;
    },
    get ready() {
      return ready;
    },
    get relayVerified() {
      return relayVerified;
    },
    get authenticated() {
      return authenticated;
    },
    acceptSignal,
    send,
    close,
  };
}
