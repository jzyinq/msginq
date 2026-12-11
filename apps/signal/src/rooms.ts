import {
  keyId,
  maxRoomSize,
  type AnswerFrame,
  type JoinChallengeFrame,
  type MemberFrame,
  type OfferFrame,
  type SeatReservationFrame,
  type SignalFrame,
  type SignedFrame,
  type SocketAuthFrame,
  verifyFrame as protocolVerifyFrame,
} from '@msginq/protocol';

import type { ImageStore } from './images';
import {
  issueTurnConfig,
  TURN_CREDENTIAL_LIFETIME_MS,
  type TurnConfig,
} from './turn';

const boundedTurnValidity = (expiresAt: number, now: number): number =>
  Math.max(1, Math.min(TURN_CREDENTIAL_LIFETIME_MS, Math.floor(expiresAt - now)));

const pendingClaimLifetimeMs = 15_000;
// Phones pause tabs in the background, so absent people keep their place for a
// while. The web client gives up after the same time.
const reconnectHoldLifetimeMs = 30 * 60_000;
const creatorLeaseLifetimeMs = 30 * 60_000;
// A page that said it was closing is back this soon if it was only refreshed.
const closingHoldLifetimeMs = 30_000;
// A paused phone leaves its socket open but stops answering heartbeats.
const missedHeartbeats = 4;
const heartbeatIntervalMs = 5_000;
const maxSignalBytes = 256 * 1024;
const maxOpaqueProofBytes = 64 * 1024;
// Everyone in a full room, plus room for a refresh to overlap its old socket.
const maxConnectionsPerRoom = maxRoomSize + 2;
const maxCommandsPerWindow = 60;
const maxOutstandingCommands = 256;
const commandRateWindowMs = 1_000;
const maxRooms = 1_000;
const maxEndedTombstones = 1_024;
const endedTombstoneLifetimeMs = 5 * 60_000;
const maxReleasedClaims = 4_096;
const releasedClaimLifetimeMs = 60_000;

type RoomStatus = 'open' | 'ended';
type SocketRole = 'creator' | 'guest';

type FrameVerifier = (
  token: string,
  key: JsonWebKey,
) => Promise<SignedFrame>;

export interface Connection {
  readonly id: string;
  readonly send: (message: SignalServerMessage) => void;
  readonly close?: (code?: number, reason?: string) => void;
  readonly closeAfterSend?: (
    message: SignalServerMessage,
    code?: number,
    reason?: string,
  ) => void;
}

export type SignalCommand =
  | {
      readonly type: 'open';
      readonly publicKey: JsonWebKey;
    }
  | {
      readonly type: 'resume';
      readonly roomId: string;
      readonly publicKey: JsonWebKey;
    }
  | {
      readonly type: 'join';
      readonly roomId: string;
      readonly inviteId: string;
      readonly publicKey: JsonWebKey;
    }
  | {
      readonly type: 'authenticate';
      readonly token: string;
    }
  | {
      readonly type: 'reserve';
      readonly token: string;
      readonly connectionId?: string;
    }
  | {
      readonly type: 'authorize';
      readonly token: string;
    }
  | {
      readonly type: 'signal';
      readonly token: string;
      readonly connectionId?: string;
    }
  | {
      readonly type: 'challenge';
      readonly connectionId: string;
      readonly token: string;
    }
  | {
      readonly type: 'proof';
      readonly token: string;
    }
  | {
      readonly type: 'heartbeat';
    }
  | {
      readonly type: 'refresh';
    }
  | {
      readonly type: 'invite';
      readonly inviteId: string;
    }
  | {
      readonly type: 'lookup';
      readonly inviteId: string;
    }
  | {
      readonly type: 'closing';
    }
  | {
      readonly type: 'leave';
    }
  | {
      readonly type: 'upload';
      readonly requestId: string;
    };

export type SignalInput = SignalCommand | SignalFrame;

export interface RoomServiceOptions {
  readonly now?: () => number;
  readonly clock?: () => number;
  readonly generateRoomId?: () => string;
  readonly verifyFrame?: FrameVerifier;
  readonly turn?: TurnConfig;
  readonly turnIssuer?: () => Promise<RTCIceServer[]>;
  readonly pendingClaimLifetimeMs?: number;
  readonly reconnectHoldLifetimeMs?: number;
  readonly creatorLeaseLifetimeMs?: number;
  readonly closingHoldLifetimeMs?: number;
  readonly heartbeatIntervalMs?: number;
  readonly maxGuests?: number;
  readonly maxConnectionsPerRoom?: number;
  readonly maxCommandsPerWindow?: number;
  readonly maxOutstandingCommands?: number;
  /** Where pasted images are kept. Without it, uploads are refused. */
  readonly images?: ImageStore;
}

export type SignalServerMessage = Readonly<Record<string, unknown>>;

export interface RoomSnapshot {
  readonly roomId: string;
  readonly creatorKeyId: string;
  readonly status: RoomStatus;
  readonly guestSlots: number;
  readonly pendingClaims: number;
  readonly activeClaims: number;
  readonly reconnectingSlots: number;
  readonly accepting: boolean;
  readonly creatorReachable: boolean;
}

export interface RoomService {
  handle(connection: Connection, frame: SignalInput): Promise<void>;
  disconnect(connectionId: string): void;
  sweep(nowMs: number): void;
  snapshot(roomId: string): RoomSnapshot | null;
  getRoom(roomId: string): RoomSnapshot | null;
  /** Totals for the server's own log: counts only, nothing about who. */
  usage(): RoomUsage;
}

export interface RoomUsage {
  readonly rooms: number;
  /** Creators plus admitted guests, connected or not. */
  readonly members: number;
}

interface SocketChallenge {
  readonly roomId: string;
  readonly challengeId: string;
  readonly action: 'open' | 'resume' | 'join';
  readonly role: SocketRole;
  readonly keyId: string;
  readonly publicKey: JsonWebKey;
  readonly expiresAt: number;
}

interface GuestIntroduction {
  inviteId: string;
  challengeToken?: string;
}

interface SocketState {
  readonly connectionId: string;
  connection: Connection;
  roomId?: string;
  keyId?: string;
  publicKey?: JsonWebKey;
  role?: SocketRole;
  authenticated: boolean;
  challenge?: SocketChallenge;
  introduction?: GuestIntroduction;
  connected: boolean;
  /** The page is being closed or refreshed. */
  closing: boolean;
  lastSeenAt: number;
  lastHeartbeatAt: number;
  rateWindowStartedAt: number;
  commandsInWindow: number;
}

interface GuestClaim {
  readonly inviteId: string;
  readonly guestKeyId: string;
  readonly reservationId: string;
  readonly reservationToken: string;
  readonly createdAt: number;
  status: 'pending' | 'active';
  expiresAt: number;
  reconnectUntil: number;
  connectionId?: string;
  memberToken?: string;
  member?: MemberFrame;
}

interface RoomState {
  readonly roomId: string;
  readonly creatorKeyId: string;
  readonly creatorKey: JsonWebKey;
  readonly createdAt: number;
  status: RoomStatus;
  accepting: boolean;
  /** The current invite link's public half. */
  inviteId?: string;
  creatorConnectionId?: string;
  creatorLeaseExpiresAt: number;
  readonly guestClaims: Map<string, GuestClaim>;
  readonly inviteClaims: Map<string, GuestClaim>;
  readonly connectionIds: Set<string>;
  readonly pendingCreatorConnectionIds: Set<string>;
  readonly turnIssuance: Map<string, TurnIssuance>;
  /** The presence list last sent, to send only changes. */
  presence: string;
}

interface TurnIssuance {
  inFlight: boolean;
  expiresAt: number;
  retryAt: number;
  servers?: RTCIceServer[];
  claim?: GuestClaim;
}

interface RoomTombstone {
  readonly roomId: string;
  readonly creatorKeyId: string;
  readonly endedAt: number;
  readonly inviteId?: string;
  readonly expiresAt: number;
}

function invalid(message: string): never {
  throw new TypeError(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ownKeys(value: Record<string, unknown>): string[] {
  return Reflect.ownKeys(value).filter(
    (key): key is string => typeof key === 'string',
  );
}

function requireExactKeys(
  value: Record<string, unknown>,
  required: readonly string[],
): void {
  const actual = ownKeys(value);
  if (
    actual.length !== required.length ||
    actual.some((key) => !required.includes(key))
  ) {
    invalid('unexpected signaling command fields');
  }
}

function requireText(
  value: unknown,
  name: string,
  maxBytes = 256,
): string {
  if (typeof value !== 'string') {
    invalid(`invalid ${name}`);
  }
  const bytes = new TextEncoder().encode(value);
  if (
    value.length === 0 ||
    bytes.byteLength > maxBytes ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    invalid(`invalid ${name}`);
  }
  return value;
}

function compactBytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function randomIdentifier(): string {
  const bytes = new Uint8Array(16);
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi) {
    throw new Error('Web Crypto is unavailable');
  }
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

function cloneKey(key: JsonWebKey): JsonWebKey {
  return {
    ...key,
    ...(Array.isArray(key.key_ops) ? { key_ops: [...key.key_ops] } : {}),
  };
}

function copyMessage(
  type: string,
  fields: Record<string, unknown> = {},
): SignalServerMessage {
  return { type, ...fields };
}

function isUnsignedSignalFrame(input: SignalInput): boolean {
  const value: unknown = input;
  return isRecord(value) && value.v === 1;
}

function commandType(input: SignalInput): string | null {
  return isRecord(input) && typeof input.type === 'string'
    ? input.type
    : null;
}

function claimReplayKey(
  roomId: string,
  guestKeyId: string,
  inviteId: string,
  reservationId: string,
): string {
  return `${roomId}\u0000${guestKeyId}\u0000${inviteId}\u0000${reservationId}`;
}

class InMemoryRoomService implements RoomService {
  private readonly rooms = new Map<string, RoomState>();

  private readonly sockets = new Map<string, SocketState>();

  /** Leads from an invite ID to its room. */
  private readonly invites = new Map<string, RoomState>();

  private readonly endedRooms = new Map<string, RoomTombstone>();

  private readonly releasedClaims = new Map<string, number>();

  private readonly pendingRoomIds = new Set<string>();

  private readonly now: () => number;

  private readonly generateRoomId: () => string;

  private readonly verify: FrameVerifier;

  private readonly roomIdPrefix: string;

  private nextRoomSequence = 0;

  private readonly turn?: TurnConfig;
  private readonly images?: ImageStore;
  private readonly turnIssuer?: () => Promise<RTCIceServer[]>;
  private activeTurnRequests = 0;

  private readonly pendingClaimLifetime: number;

  private readonly reconnectHoldLifetime: number;

  private readonly creatorLeaseLifetime: number;

  private readonly closingHoldLifetime: number;

  private readonly heartbeatInterval: number;

  private readonly maxGuests: number;

  private readonly maxConnections: number;

  private readonly maxCommands: number;

  private readonly maxOutstandingCommands: number;

  private outstandingCommands = 0;

  /*
   * Every service input is committed through this one executor. Signature
   * verification may await inside an operation, but every commit checks the
   * socket, challenge, lease and claim again before changing room state.
   */
  private mutation: Promise<void> = Promise.resolve();

  public constructor(options: RoomServiceOptions = {}) {
    this.now = options.now ?? options.clock ?? (() => Date.now());
    this.generateRoomId = options.generateRoomId ?? randomIdentifier;
    this.verify = options.verifyFrame ?? protocolVerifyFrame;
    this.roomIdPrefix = randomIdentifier();
    this.turn = options.turn;
    this.images = options.images;
    if (options.turn && options.turnIssuer) {
      throw new TypeError('TURN configurations are mutually exclusive');
    }
    this.turnIssuer = options.turnIssuer;
    this.pendingClaimLifetime = boundedDuration(
      options.pendingClaimLifetimeMs ?? pendingClaimLifetimeMs,
      'pending claim lifetime',
    );
    this.reconnectHoldLifetime = boundedDuration(
      options.reconnectHoldLifetimeMs ?? reconnectHoldLifetimeMs,
      'reconnect hold lifetime',
    );
    this.creatorLeaseLifetime = boundedDuration(
      options.creatorLeaseLifetimeMs ?? creatorLeaseLifetimeMs,
      'creator lease lifetime',
    );
    this.closingHoldLifetime = boundedDuration(
      options.closingHoldLifetimeMs ?? closingHoldLifetimeMs,
      'closing hold lifetime',
    );
    this.heartbeatInterval = boundedDuration(
      options.heartbeatIntervalMs ?? heartbeatIntervalMs,
      'heartbeat interval',
    );
    this.maxGuests = boundedInteger(
      options.maxGuests ?? maxRoomSize - 1,
      1,
      maxRoomSize - 1,
      'guest limit',
    );
    this.maxConnections = boundedInteger(
      options.maxConnectionsPerRoom ?? maxConnectionsPerRoom,
      1,
      maxConnectionsPerRoom,
      'connection limit',
    );
    this.maxCommands = boundedInteger(
      options.maxCommandsPerWindow ?? maxCommandsPerWindow,
      1,
      120,
      'command rate limit',
    );
    this.maxOutstandingCommands = boundedInteger(
      options.maxOutstandingCommands ?? maxOutstandingCommands,
      1,
      10_000,
      'outstanding command limit',
    );
  }

  public async handle(
    connection: Connection,
    input: SignalInput,
  ): Promise<void> {
    let state: SocketState;
    try {
      state = this.socket(connection);
      if (!this.acceptCommand(state, input)) {
        return;
      }
    } catch (error) {
      if (error instanceof TypeError || error instanceof RangeError) {
        return;
      }
      throw error;
    }

    const type = commandType(input);
    if (type === null) {
      this.sendError(state, 'invalid-frame');
      return;
    }

    if (isUnsignedSignalFrame(input)) {
      this.sendError(state, 'signed-token-required', state.roomId);
      return;
    }

    if (this.outstandingCommands >= this.maxOutstandingCommands) {
      this.sendError(state, 'service-busy', state.roomId);
      return;
    }
    this.outstandingCommands += 1;
    try {
      await this.enqueueMutation(async () => {
        switch (type) {
          case 'open':
            await this.open(state, input);
            return;
          case 'resume':
            await this.resume(state, input);
            return;
          case 'join':
            await this.join(state, input);
            return;
          case 'authenticate':
            await this.authenticate(state, input);
            return;
          case 'reserve':
          case 'authorize':
          case 'signal':
            await this.handleTokenCommand(state, input);
            return;
          case 'challenge':
            await this.challenge(state, input);
            return;
          case 'proof':
            this.proof(state, input);
            return;
          case 'heartbeat':
            this.heartbeat(state, input);
            return;
          case 'refresh':
            this.refresh(state, input);
            return;
          case 'invite':
            this.registerInvite(state, input);
            return;
          case 'lookup':
            this.lookUpInvite(state, input);
            return;
          case 'closing':
            requireExactKeys(input as unknown as Record<string, unknown>, ['type']);
            state.closing = true;
            return;
          case 'leave':
            this.leave(state, input);
            return;
          case 'upload':
            this.issueUploadTicket(state, input);
            return;
          default:
            this.sendError(state, 'unsupported-command');
        }
      });
      this.announcePresence(state.roomId);
    } catch (error) {
      if (error instanceof TypeError || error instanceof RangeError) {
        this.sendError(state, 'invalid-frame');
        return;
      }
      this.sendError(state, 'request-failed');
    } finally {
      this.outstandingCommands -= 1;
    }
  }

  public disconnect(connectionId: string): void {
    const state = this.sockets.get(connectionId);
    if (!state) {
      return;
    }

    state.connected = false;
    state.authenticated = false;
    state.challenge = undefined;
    this.sockets.delete(connectionId);

    if (state.roomId && !this.rooms.has(state.roomId)) {
      this.pendingRoomIds.delete(state.roomId);
      return;
    }

    const room = state.roomId ? this.rooms.get(state.roomId) : undefined;
    if (!room) {
      return;
    }
    room.connectionIds.delete(connectionId);
    room.pendingCreatorConnectionIds.delete(connectionId);

    if (state.role === 'creator' && room.creatorConnectionId === connectionId) {
      room.creatorConnectionId = undefined;
      room.accepting = false;
      const now = this.currentTime();
      if (now >= room.creatorLeaseExpiresAt) {
        this.endRoom(room, 'creator-unreachable', now);
      } else {
        room.creatorLeaseExpiresAt = now +
          (state.closing ? this.closingHoldLifetime : this.creatorLeaseLifetime);
        // People on their way in must wait until the creator is back.
        for (const other of this.sockets.values()) {
          if (other.roomId === room.roomId && other.role === 'guest' && other.connected &&
              room.guestClaims.get(other.keyId ?? '')?.status !== 'active') {
            this.sendError(other, 'creator-unavailable', room.roomId);
          }
        }
        this.announcePresence(room.roomId);
      }
      return;
    }

    if (state.role === 'guest' && state.keyId) {
      const claim = room.guestClaims.get(state.keyId);
      if (claim?.connectionId === connectionId) {
        claim.connectionId = undefined;
        if (claim.status === 'active') {
          claim.reconnectUntil =
            this.currentTime() +
            (state.closing ? this.closingHoldLifetime : this.reconnectHoldLifetime);
        }
        this.announcePresence(room.roomId);
      }
    }
  }

  /** Tells admitted people who holds a place and how to reach them. */
  private announcePresence(roomId: string | undefined): void {
    const room = roomId ? this.rooms.get(roomId) : undefined;
    if (!room) return;
    const reachable = (connectionId: string | undefined): string | null =>
      connectionId && this.sockets.get(connectionId)?.authenticated ? connectionId : null;
    const members = [
      { keyId: room.creatorKeyId, connectionId: reachable(room.creatorConnectionId), admitted: true },
      ...[...room.guestClaims.values()].map((claim) => ({
        keyId: claim.guestKeyId, connectionId: reachable(claim.connectionId), admitted: claim.status === 'active',
      })),
    ];
    const presence = JSON.stringify(members);
    if (presence === room.presence) return;
    room.presence = presence;
    for (const { connectionId, admitted } of members) {
      const member = connectionId ? this.sockets.get(connectionId) : undefined;
      if (member && admitted) {
        this.send(member.connection, copyMessage('presence', { roomId: room.roomId, members }));
      }
    }
  }

  public sweep(nowMs: number): void {
    if (!Number.isFinite(nowMs) || nowMs < 0) {
      throw new RangeError('invalid sweep clock');
    }

    this.purgeHousekeeping(nowMs);

    for (const state of [...this.sockets.values()]) {
      if (
        state.connected && state.authenticated &&
        nowMs - state.lastSeenAt > this.heartbeatInterval * missedHeartbeats
      ) {
        this.disconnect(state.connectionId);
        this.close(state, 4004, 'no heartbeat');
        continue;
      }
      if (
        state.connected &&
        state.authenticated &&
        nowMs - state.lastHeartbeatAt >= this.heartbeatInterval
      ) {
        this.send(state.connection, copyMessage('heartbeat', {
          roomId: state.roomId,
          at: nowMs,
        }));
        state.lastHeartbeatAt = nowMs;
      }
      if (state.challenge && nowMs >= state.challenge.expiresAt) {
        const challenge = state.challenge;
        state.challenge = undefined;
        if (challenge.action === 'open') {
          this.pendingRoomIds.delete(challenge.roomId);
          if (!this.rooms.has(challenge.roomId)) {
            state.roomId = undefined;
            state.keyId = undefined;
            state.publicKey = undefined;
            state.role = undefined;
          }
        } else if (challenge.role === 'guest' && state.roomId) {
          const room = this.rooms.get(state.roomId);
          const claim = room?.guestClaims.get(state.keyId ?? '');
          if (claim?.connectionId === state.connectionId && !state.authenticated) {
            claim.connectionId = undefined;
          }
        } else if (challenge.action === 'resume' && state.roomId) {
          this.rooms
            .get(state.roomId)
            ?.pendingCreatorConnectionIds.delete(state.connectionId);
        }
      }
    }

    for (const room of [...this.rooms.values()]) {
      this.expireClaims(room, nowMs);
      if (
        this.rooms.get(room.roomId) === room &&
        nowMs >= room.creatorLeaseExpiresAt
      ) {
        this.endRoom(room, 'creator-unreachable', nowMs);
        continue;
      }
      if (room.creatorConnectionId !== undefined) {
        const creator = this.sockets.get(room.creatorConnectionId);
        if (!creator || !creator.connected || !creator.authenticated) {
          room.creatorConnectionId = undefined;
          room.accepting = false;
          room.creatorLeaseExpiresAt = nowMs + this.creatorLeaseLifetime;
        }
      }
      if (room.creatorConnectionId === undefined) {
        room.accepting = false;
      }
      this.announcePresence(room.roomId);
    }
  }

  public snapshot(roomId: string): RoomSnapshot | null {
    const room = this.rooms.get(roomId);
    if (room) {
      const now = this.currentTime();
      this.expireClaims(room, now);
      if (now >= room.creatorLeaseExpiresAt) {
        this.endRoom(room, 'creator-unreachable', now);
        return this.snapshot(roomId);
      }
      return this.roomSnapshot(room, now);
    }
    const tombstone = this.endedRooms.get(roomId);
    if (!tombstone || tombstone.expiresAt <= this.currentTime()) {
      if (tombstone) {
        this.endedRooms.delete(roomId);
      }
      return null;
    }
    return {
      roomId: tombstone.roomId,
      creatorKeyId: tombstone.creatorKeyId,
      status: 'ended',
      guestSlots: 0,
      pendingClaims: 0,
      activeClaims: 0,
      reconnectingSlots: 0,
      accepting: false,
      creatorReachable: false,
    };
  }

  public getRoom(roomId: string): RoomSnapshot | null {
    return this.snapshot(roomId);
  }

  public usage(): RoomUsage {
    let members = 0;
    for (const room of this.rooms.values()) {
      members += 1;
      for (const claim of room.guestClaims.values()) if (claim.status === 'active') members += 1;
    }
    return { rooms: this.rooms.size, members };
  }

  private socket(connection: Connection): SocketState {
    const id = requireText(connection.id, 'connection ID');
    if (typeof connection.send !== 'function') {
      invalid('connection cannot send');
    }
    const existing = this.sockets.get(id);
    if (existing) {
      if (!existing.connected) {
        invalid('connection is closed');
      }
      existing.connection = connection;
      return existing;
    }
    const now = this.currentTime();
    const state: SocketState = {
      connectionId: id,
      connection,
      authenticated: false,
      connected: true,
      closing: false,
      lastSeenAt: now,
      lastHeartbeatAt: now,
      rateWindowStartedAt: now,
      commandsInWindow: 0,
    };
    this.sockets.set(id, state);
    return state;
  }

  private acceptCommand(state: SocketState, input: SignalInput): boolean {
    let encodedBytes: number;
    try {
      const serialized = typeof input === 'string' ? input : JSON.stringify(input);
      if (typeof serialized !== 'string') {
        this.sendError(state, 'invalid-frame');
        return false;
      }
      encodedBytes = compactBytes(serialized);
    } catch {
      this.sendError(state, 'invalid-frame');
      return false;
    }
    if (encodedBytes > maxSignalBytes) {
      this.sendError(state, 'message-too-large');
      this.close(state, 1009, 'message too large');
      return false;
    }

    const now = this.currentTime();
    if (
      now < state.rateWindowStartedAt ||
      now - state.rateWindowStartedAt >= commandRateWindowMs
    ) {
      state.rateWindowStartedAt = now;
      state.commandsInWindow = 0;
    }
    state.commandsInWindow += 1;
    if (state.commandsInWindow > this.maxCommands) {
      this.sendError(state, 'rate-limited');
      this.close(state, 1008, 'rate limit');
      return false;
    }
    state.lastSeenAt = now;
    return true;
  }

  private async open(
    state: SocketState,
    input: SignalInput,
  ): Promise<void> {
    if (!isRecord(input)) {
      this.sendError(state, 'invalid-frame');
      return;
    }
    requireExactKeys(input, ['type', 'publicKey']);
    if (input.type !== 'open') {
      this.sendError(state, 'invalid-frame');
      return;
    }
    if (
      !state.connected ||
      state.authenticated ||
      state.roomId ||
      state.challenge
    ) {
      this.sendError(state, 'socket-already-bound');
      return;
    }
    const publicKey = input.publicKey;
    if (!isRecord(publicKey)) {
      this.sendError(state, 'invalid-key');
      return;
    }
    let creatorKeyId: string;
    try {
      creatorKeyId = await keyId(publicKey as JsonWebKey);
    } catch {
      this.sendError(state, 'invalid-key');
      return;
    }
    if (!this.socketIsCurrent(state)) {
      return;
    }
    if (
      this.rooms.size >= maxRooms ||
      this.pendingRoomIds.size >= maxRooms
    ) {
      this.sendError(state, 'service-busy');
      return;
    }

    const roomId = this.allocateRoomId();
    const now = this.currentTime();
    state.roomId = roomId;
    state.keyId = creatorKeyId;
    state.publicKey = cloneKey(publicKey as JsonWebKey);
    state.role = 'creator';
    this.pendingRoomIds.add(roomId);
    this.issueChallenge(
      state,
      roomId,
      'creator',
      now,
      'open',
      state.publicKey,
    );
  }

  private async resume(
    state: SocketState,
    input: SignalInput,
  ): Promise<void> {
    if (!isRecord(input)) {
      this.sendError(state, 'invalid-frame');
      return;
    }
    requireExactKeys(input, ['type', 'roomId', 'publicKey']);
    if (input.type !== 'resume') {
      this.sendError(state, 'invalid-frame');
      return;
    }
    const requestedRoomId = requireText(input.roomId, 'room ID');
    if (
      !state.connected ||
      (state.roomId && state.roomId !== requestedRoomId) ||
      state.authenticated ||
      state.challenge
    ) {
      this.sendError(state, 'socket-already-bound', requestedRoomId);
      return;
    }
    const room = this.rooms.get(requestedRoomId);
    if (!room) {
      this.sendRoomLookupError(state, requestedRoomId);
      return;
    }
    const now = this.currentTime();
    if (!this.roomLeaseIsLive(room, now, state)) {
      return;
    }
    let resumeKeyId: string;
    try {
      resumeKeyId = await keyId(input.publicKey as JsonWebKey);
    } catch {
      this.sendError(state, 'invalid-key');
      return;
    }
    if (!this.socketIsCurrent(state) || this.rooms.get(room.roomId) !== room) {
      return;
    }
    if (resumeKeyId !== room.creatorKeyId) {
      this.sendError(state, 'creator-key-mismatch', room.roomId);
      return;
    }
    if (!this.roomLeaseIsLive(room, this.currentTime(), state)) {
      return;
    }
    if (
      !room.connectionIds.has(state.connectionId) &&
      this.countConnections(room) >= this.maxConnections
    ) {
      this.sendError(state, 'connection-limit', room.roomId);
      return;
    }
    state.roomId = room.roomId;
    state.keyId = resumeKeyId;
    state.publicKey = room.creatorKey;
    state.role = 'creator';
    room.pendingCreatorConnectionIds.add(state.connectionId);
    this.issueChallenge(
      state,
      room.roomId,
      'creator',
      this.currentTime(),
      'resume',
      room.creatorKey,
    );
  }

  private async join(
    state: SocketState,
    input: SignalInput,
  ): Promise<void> {
    if (!isRecord(input)) {
      this.sendError(state, 'invalid-frame');
      return;
    }
    requireExactKeys(input, ['type', 'roomId', 'inviteId', 'publicKey']);
    if (input.type !== 'join') {
      this.sendError(state, 'invalid-frame');
      return;
    }
    const roomId = requireText(input.roomId, 'room ID');
    const inviteId = requireText(input.inviteId, 'invite ID');
    if (
      !state.connected ||
      (state.roomId && state.roomId !== roomId) ||
      state.authenticated ||
      state.challenge
    ) {
      this.sendError(state, 'socket-already-bound', roomId);
      return;
    }
    const room = this.rooms.get(roomId);
    if (!room) {
      this.sendRoomLookupError(state, roomId);
      return;
    }
    const now = this.currentTime();
    if (!this.roomLeaseIsLive(room, now, state)) {
      return;
    }
    this.expireClaims(room, now);
    let guestKeyId: string;
    try {
      guestKeyId = await keyId(input.publicKey as JsonWebKey);
    } catch {
      this.sendError(state, 'invalid-key');
      return;
    }
    if (!this.socketIsCurrent(state) || this.rooms.get(room.roomId) !== room) {
      return;
    }
    if (!this.roomLeaseIsLive(room, this.currentTime(), state)) {
      return;
    }
    // Only the creator can let someone in, but those already in may come back.
    if (room.guestClaims.get(guestKeyId)?.status !== 'active' &&
        (!room.accepting || !this.connectedAuthenticatedCreator(room))) {
      this.sendError(state, 'creator-unavailable', room.roomId);
      return;
    }

    const existingInviteClaim = room.inviteClaims.get(inviteId);
    const existingGuestClaim = room.guestClaims.get(guestKeyId);
    if (
      existingInviteClaim &&
      (!existingGuestClaim || existingInviteClaim.guestKeyId !== guestKeyId)
    ) {
      this.sendError(state, 'invite-used', roomId);
      return;
    }

    const claim = existingGuestClaim;
    if (!claim) {
      if (
        !room.connectionIds.has(state.connectionId) &&
        this.countConnections(room) >= this.maxConnections
      ) {
        this.sendError(state, 'connection-limit', roomId);
        return;
      }
      state.roomId = roomId;
      state.keyId = guestKeyId;
      state.publicKey = cloneKey(input.publicKey as JsonWebKey);
      state.role = 'guest';
      state.introduction = { inviteId };
      room.connectionIds.add(state.connectionId);
      const creator = room.creatorConnectionId
        ? this.sockets.get(room.creatorConnectionId)
        : undefined;
      if (creator?.connected && creator.authenticated) {
        this.send(creator.connection, copyMessage('guest-introduction', {
          roomId,
          inviteId,
          guestKeyId,
          connectionId: state.connectionId,
          publicKey: cloneKey(state.publicKey as JsonWebKey),
        }));
      }
      this.sendError(state, 'reservation-required', roomId);
      return;
    }

    if (this.releasedClaims.has(
      claimReplayKey(
        room.roomId,
        claim.guestKeyId,
        claim.inviteId,
        claim.reservationId,
      ),
    )) {
      this.sendError(state, 'seat-expired', roomId);
      return;
    }
    if (claim.inviteId !== inviteId) {
      this.sendError(state, 'guest-key-used', roomId);
      return;
    }
    if (this.claimIsPinnedToOtherPendingSocket(claim, state.connectionId)) {
      this.sendError(state, 'guest-key-used', roomId);
      return;
    }
    const alreadyCounted = room.connectionIds.has(state.connectionId);
    if (!alreadyCounted) {
      const replacing =
        claim.connectionId !== undefined &&
        claim.connectionId !== state.connectionId;
      if (
        this.countConnections(room) >= this.maxConnections &&
        !replacing
      ) {
        this.sendError(state, 'connection-limit', roomId);
        return;
      }
    }
    state.roomId = roomId;
    state.keyId = guestKeyId;
    state.publicKey = cloneKey(input.publicKey as JsonWebKey);
    state.role = 'guest';
    state.introduction = undefined;
    this.issueChallenge(
      state,
      room.roomId,
      'guest',
      this.currentTime(),
      'join',
      state.publicKey,
    );
  }

  private inviteIdOf(input: SignalInput): string {
    const command = input as unknown as Record<string, unknown>;
    requireExactKeys(command, ['type', 'inviteId']);
    const inviteId = requireText(command.inviteId, 'invite ID');
    return /^[A-Za-z0-9_-]{22}$/u.test(inviteId) ? inviteId : invalid('invalid invite ID');
  }

  /** The creator's current link replaces any earlier one. */
  private registerInvite(state: SocketState, input: SignalInput): void {
    const inviteId = this.inviteIdOf(input);
    const room = state.roomId ? this.rooms.get(state.roomId) : undefined;
    if (!room || !state.authenticated || room.creatorConnectionId !== state.connectionId) {
      this.sendError(state, 'creator-auth-required', state.roomId);
      return;
    }
    if ((this.invites.get(inviteId) ?? room) !== room) {
      this.sendError(state, 'invite-conflict', room.roomId);
      return;
    }
    if (room.inviteId) this.invites.delete(room.inviteId);
    room.inviteId = inviteId;
    this.invites.set(inviteId, room);
  }

  private lookUpInvite(state: SocketState, input: SignalInput): void {
    const inviteId = this.inviteIdOf(input);
    const room = this.invites.get(inviteId);
    if (room) {
      this.send(state.connection, copyMessage('invite-found', {
        roomId: room.roomId, creatorKey: cloneKey(room.creatorKey),
      }));
      return;
    }
    const ended = [...this.endedRooms.values()].find((tombstone) => tombstone.inviteId === inviteId);
    this.sendError(state, ended ? 'room-ended' : 'invite-unknown', ended?.roomId);
  }

  private issueChallenge(
    state: SocketState,
    roomId: string,
    role: SocketRole,
    now: number,
    action: 'open' | 'resume' | 'join',
    publicKey: JsonWebKey,
  ): void {
    const challengeId = randomIdentifier();
    const challenge: SocketChallenge = {
      roomId,
      challengeId,
      action,
      role,
      keyId: state.keyId ?? '',
      publicKey,
      expiresAt: now + this.pendingClaimLifetime,
    };
    state.challenge = challenge;
    this.send(state.connection, copyMessage('socket-challenge', {
      roomId,
      connectionId: state.connectionId,
      challengeId,
      keyId: challenge.keyId,
      role,
      expiresAt: challenge.expiresAt,
    }));
  }

  private ensureGuestChallenge(
    state: SocketState,
    room: RoomState,
    now: number,
  ): void {
    const challenge = state.challenge;
    if (
      challenge &&
      challenge.roomId === room.roomId &&
      challenge.action === 'join' &&
      challenge.role === 'guest' &&
      challenge.keyId === state.keyId &&
      challenge.expiresAt > now
    ) {
      return;
    }
    this.issueChallenge(
      state,
      room.roomId,
      'guest',
      now,
      'join',
      state.publicKey ?? room.creatorKey,
    );
  }

  private async authenticate(
    state: SocketState,
    input: SignalInput,
  ): Promise<void> {
    if (!isRecord(input)) {
      this.sendError(state, 'invalid-frame');
      return;
    }
    requireExactKeys(input, ['type', 'token']);
    if (input.type !== 'authenticate' || typeof input.token !== 'string') {
      this.sendError(state, 'invalid-frame');
      return;
    }
    const challenge = state.challenge;
    if (!challenge) {
      this.sendError(state, 'no-challenge');
      return;
    }
    if (!this.socketIsCurrent(state) || this.currentTime() >= challenge.expiresAt) {
      this.consumeChallenge(state, challenge);
      this.sendError(state, 'challenge-expired', challenge.roomId);
      return;
    }

    let frame: SocketAuthFrame;
    try {
      const verified = await this.verify(input.token, challenge.publicKey);
      if (verified.type !== 'socket-auth') {
        throw new TypeError('not a socket auth frame');
      }
      frame = verified;
    } catch {
      this.consumeChallenge(state, challenge);
      this.sendError(state, 'invalid-auth', challenge.roomId);
      return;
    }

    if (
      !this.socketIsCurrent(state) ||
      state.challenge !== challenge ||
      this.currentTime() >= challenge.expiresAt
    ) {
      if (this.socketIsCurrent(state) && state.challenge === challenge) {
        this.consumeChallenge(state, challenge);
        this.sendError(state, 'challenge-expired', challenge.roomId);
      }
      return;
    }
    if (
      frame.roomId !== challenge.roomId ||
      frame.connectionId !== state.connectionId ||
      frame.challengeId !== challenge.challengeId ||
      frame.keyId !== challenge.keyId ||
      frame.role !== challenge.role
    ) {
      this.consumeChallenge(state, challenge);
      this.sendError(state, 'invalid-auth', challenge.roomId);
      return;
    }

    const now = this.currentTime();
    let room = this.rooms.get(challenge.roomId);
    if (challenge.action === 'open') {
      if (
        this.pendingRoomIds.has(challenge.roomId) === false ||
        room ||
        this.rooms.size >= maxRooms
      ) {
        this.consumeChallenge(state, challenge);
        this.sendError(state, 'service-busy', challenge.roomId);
        return;
      }
      const creatorKey = cloneKey(challenge.publicKey);
      room = {
        roomId: challenge.roomId,
        creatorKeyId: challenge.keyId,
        creatorKey,
        createdAt: now,
        status: 'open',
        accepting: false,
        creatorLeaseExpiresAt: now + this.creatorLeaseLifetime,
        guestClaims: new Map(),
        inviteClaims: new Map(),
        connectionIds: new Set([state.connectionId]),
        pendingCreatorConnectionIds: new Set(),
        turnIssuance: new Map(),
        presence: '',
      };
      this.rooms.set(room.roomId, room);
      this.pendingRoomIds.delete(room.roomId);
    } else {
      if (!room || !this.roomLeaseIsLive(room, now, state)) {
        this.consumeChallenge(state, challenge);
        return;
      }
    }

    state.challenge = undefined;
    state.authenticated = true;
    state.lastSeenAt = now;
    state.lastHeartbeatAt = now;
    if (challenge.role === 'creator') {
      if (
        !room ||
        room.creatorKeyId !== frame.keyId ||
        room.status !== 'open' ||
        (challenge.action === 'resume' &&
          !room.pendingCreatorConnectionIds.has(state.connectionId))
      ) {
        state.authenticated = false;
        this.consumeChallenge(state, challenge);
        if (challenge.action === 'open' && room) {
          this.rooms.delete(room.roomId);
        }
        this.sendError(state, 'invalid-auth', challenge.roomId);
        return;
      }
      if (challenge.action === 'resume') {
        // The old socket can outlive a refresh or a dropped network.
        const previous = room.creatorConnectionId
          ? this.sockets.get(room.creatorConnectionId)
          : undefined;
        if (previous && previous !== state) {
          room.connectionIds.delete(previous.connectionId);
          previous.authenticated = false;
          previous.connected = false;
          this.close(previous, 4001, 'connection replaced');
          this.sockets.delete(previous.connectionId);
        }
        const countedConnections = this.countConnections(room);
        room.pendingCreatorConnectionIds.delete(state.connectionId);
        if (countedConnections > this.maxConnections) {
          state.authenticated = false;
          this.sendError(state, 'connection-limit', challenge.roomId);
          return;
        }
        this.revokeSupersededResumes(room, state.connectionId);
      }
      room.connectionIds.add(state.connectionId);
      room.creatorConnectionId = state.connectionId;
      room.accepting = true;
      room.creatorLeaseExpiresAt = now + this.creatorLeaseLifetime;
      this.sendTurn(state, room);
      this.send(state.connection, copyMessage(
        challenge.action === 'open' ? 'room-opened' : 'room-resumed',
        {
          roomId: room.roomId,
          creatorKeyId: room.creatorKeyId,
        },
      ));
      if (challenge.action === 'resume') {
        for (const claim of room.guestClaims.values()) {
          if (!claim.connectionId) continue;
          const guest = this.sockets.get(claim.connectionId);
          if (
            !guest?.connected ||
            !guest.authenticated ||
            guest.role !== 'guest'
          ) {
            continue;
          }
          this.send(guest.connection, copyMessage('guest-connected', {
            roomId: room.roomId,
            guestKeyId: claim.guestKeyId,
            admitted: claim.status === 'active',
            reservationId: claim.reservationId,
            creatorConnectionId: room.creatorConnectionId,
          }));
        }
      }
      return;
    }

    if (!room || !this.roomLeaseIsLive(room, now, state)) {
      state.authenticated = false;
      return;
    }
    if (room.guestClaims.get(challenge.keyId)?.status !== 'active' &&
        !this.connectedAuthenticatedCreator(room)) {
      state.authenticated = false;
      this.sendError(state, 'creator-unavailable', room.roomId);
      return;
    }
    this.expireClaims(room, now);
    const claim = state.keyId
      ? room.guestClaims.get(state.keyId)
      : undefined;
    if (!claim) {
      state.authenticated = false;
      this.sendError(state, 'reservation-required', room.roomId);
      return;
    }
    if (
      claim.status !== 'pending' &&
      claim.status !== 'active'
    ) {
      state.authenticated = false;
      this.sendError(state, 'reservation-required', room.roomId);
      return;
    }
    if (this.claimIsPinnedToOtherPendingSocket(claim, state.connectionId)) {
      state.authenticated = false;
      this.consumeChallenge(state, challenge);
      this.sendError(state, 'guest-key-used', room.roomId);
      return;
    }

    const previous =
      claim.connectionId && claim.connectionId !== state.connectionId
        ? this.sockets.get(claim.connectionId)
        : undefined;
    const replacingConnection =
      previous && room.connectionIds.has(previous.connectionId)
        ? 1
        : 0;
    if (
      !room.connectionIds.has(state.connectionId) &&
      this.countConnections(room) - replacingConnection >=
        this.maxConnections
    ) {
      state.authenticated = false;
      this.sendError(state, 'connection-limit', room.roomId);
      return;
    }

    if (previous) {
      room.connectionIds.delete(previous.connectionId);
      if (previous?.connected) {
        previous.authenticated = false;
        previous.challenge = undefined;
        previous.connected = false;
        this.roomConnectionRemoved(room, previous.connectionId);
        this.close(previous, 4001, 'connection replaced');
        this.sockets.delete(previous.connectionId);
      }
    }
    room.connectionIds.add(state.connectionId);
    claim.connectionId = state.connectionId;
    claim.reconnectUntil = 0;
    this.sendTurn(state, room);
    this.send(state.connection, copyMessage('guest-connected', {
      roomId: room.roomId,
      guestKeyId: claim.guestKeyId,
      admitted: claim.status === 'active',
      reservationId: claim.reservationId,
      creatorConnectionId: room.creatorConnectionId,
    }));
    const creator = room.creatorConnectionId
      ? this.sockets.get(room.creatorConnectionId)
      : undefined;
    if (creator?.connected && creator.authenticated) {
      this.send(creator.connection, copyMessage('guest-authenticated', {
        roomId: room.roomId,
        guestKeyId: claim.guestKeyId,
        connectionId: state.connectionId,
        reservationId: claim.reservationId,
        publicKey: cloneKey(state.publicKey as JsonWebKey),
      }));
    }
    if (claim.status === 'active' && claim.member) {
      this.send(state.connection, copyMessage('guest-admitted', {
        roomId: room.roomId,
        guestKeyId: claim.guestKeyId,
        member: claim.member,
        credential: claim.memberToken,
      }));
    }
  }

  private async handleTokenCommand(
    state: SocketState,
    input: SignalInput,
  ): Promise<void> {
    if (!isRecord(input)) {
      this.sendError(state, 'invalid-frame');
      return;
    }
    if (
      input.type !== 'reserve' &&
      input.type !== 'authorize' &&
      input.type !== 'signal'
    ) {
      this.sendError(state, 'invalid-frame');
      return;
    }
    const hasConnectionId = ownKeys(input).includes('connectionId');
    if (input.type === 'authorize') {
      requireExactKeys(input, ['type', 'token']);
    } else if (hasConnectionId) {
      requireExactKeys(input, ['type', 'token', 'connectionId']);
    } else {
      requireExactKeys(input, ['type', 'token']);
    }
    const connectionId = hasConnectionId
      ? requireText(
          (input as Record<string, unknown>).connectionId,
          'connection ID',
        )
      : undefined;
    if (
      typeof input.token !== 'string' ||
      compactBytes(input.token) > maxSignalBytes
    ) {
      this.sendError(state, 'invalid-frame');
      return;
    }
    if (!state.authenticated || !state.roomId) {
      this.sendError(state, 'socket-auth-required', state.roomId);
      return;
    }
    const room = this.rooms.get(state.roomId);
    if (!room || !this.roomLeaseIsLive(room, this.currentTime(), state)) {
      return;
    }
    if (input.type === 'reserve') {
      await this.reserve(state, room, input.token, connectionId);
      return;
    }
    if (input.type === 'authorize') {
      await this.authorize(state, room, input.token);
      return;
    }
    await this.signalToken(state, room, input.token, connectionId);
  }

  private async reserve(
    state: SocketState,
    room: RoomState,
    token: string,
    connectionId?: string,
  ): Promise<void> {
    if (
      !state.authenticated ||
      state.role !== 'creator' ||
      state.keyId !== room.creatorKeyId ||
      room.creatorConnectionId !== state.connectionId ||
      !this.socketIsCurrent(state)
    ) {
      this.sendError(state, 'creator-auth-required', room.roomId);
      return;
    }
    if (!this.roomLeaseIsLive(room, this.currentTime(), state)) {
      return;
    }

    let frame: SeatReservationFrame;
    try {
      const verified = await this.verify(token, room.creatorKey);
      if (verified.type !== 'seat-reservation') {
        throw new TypeError('not a reservation');
      }
      frame = verified;
    } catch {
      this.sendError(state, 'invalid-reservation', room.roomId);
      return;
    }

    if (
      !this.socketIsCurrent(state) ||
      !state.authenticated ||
      state.role !== 'creator' ||
      state.keyId !== room.creatorKeyId ||
      room.creatorConnectionId !== state.connectionId ||
      this.rooms.get(room.roomId) !== room
    ) {
      return;
    }
    const now = this.currentTime();
    if (!this.roomLeaseIsLive(room, now, state)) {
      return;
    }
    this.expireClaims(room, now);
    if (frame.roomId !== room.roomId) {
      this.sendError(state, 'wrong-room', room.roomId);
      return;
    }
    const target = connectionId
      ? this.findProspect(
          room,
          connectionId,
          frame.guestKeyId,
          frame.inviteId,
        )
      : undefined;
    if (connectionId && !target) {
      this.sendError(state, 'guest-not-found', room.roomId);
      return;
    }

    const replayKey = claimReplayKey(
      room.roomId,
      frame.guestKeyId,
      frame.inviteId,
      frame.reservationId,
    );
    if (this.isReleasedClaim(replayKey, now)) {
      this.sendError(state, 'seat-expired', room.roomId);
      return;
    }
    const existingInvite = room.inviteClaims.get(frame.inviteId);
    const existingKey = room.guestClaims.get(frame.guestKeyId);
    if (
      existingInvite &&
      (existingInvite.guestKeyId !== frame.guestKeyId || !existingKey)
    ) {
      this.sendError(state, 'invite-used', room.roomId);
      return;
    }
    if (existingKey) {
      if (
        existingKey.inviteId !== frame.inviteId ||
        existingKey.reservationId !== frame.reservationId
      ) {
        this.sendError(state, 'guest-key-used', room.roomId);
        return;
      }
      this.send(state.connection, copyMessage(
        existingKey.status === 'active' ? 'seat-active' : 'seat-pending',
        {
          roomId: room.roomId,
          guestKeyId: frame.guestKeyId,
          inviteId: frame.inviteId,
          reservationId: frame.reservationId,
        },
      ));
      if (
        target &&
        existingKey.connectionId === undefined
      ) {
        existingKey.connectionId = target.connectionId;
      }
      if (
        target &&
        existingKey.connectionId === target.connectionId &&
        !target.authenticated
      ) {
        this.ensureGuestChallenge(target, room, now);
      }
      return;
    }
    if (this.countSlots(room) >= this.maxGuests) {
      this.sendError(state, 'room-full', room.roomId);
      if (target) this.sendError(target, 'room-full', room.roomId);
      return;
    }
    const claim: GuestClaim = {
      inviteId: frame.inviteId,
      guestKeyId: frame.guestKeyId,
      reservationId: frame.reservationId,
      reservationToken: token,
      createdAt: now,
      status: 'pending',
      expiresAt: now + this.pendingClaimLifetime,
      reconnectUntil: 0,
      connectionId: target?.connectionId,
    };
    room.guestClaims.set(claim.guestKeyId, claim);
    room.inviteClaims.set(claim.inviteId, claim);
    this.send(state.connection, copyMessage('seat-pending', {
      roomId: room.roomId,
      guestKeyId: claim.guestKeyId,
      inviteId: claim.inviteId,
      reservationId: claim.reservationId,
      expiresAt: claim.expiresAt,
    }));
    if (target && !target.authenticated) {
      this.ensureGuestChallenge(target, room, now);
    }
  }

  private async authorize(
    state: SocketState,
    room: RoomState,
    token: string,
  ): Promise<void> {
    if (
      !state.authenticated ||
      state.role !== 'creator' ||
      state.keyId !== room.creatorKeyId ||
      room.creatorConnectionId !== state.connectionId ||
      !this.socketIsCurrent(state)
    ) {
      this.sendError(state, 'creator-auth-required', room.roomId);
      return;
    }
    if (!this.roomLeaseIsLive(room, this.currentTime(), state)) {
      return;
    }

    let frame: MemberFrame;
    try {
      const verified = await this.verify(token, room.creatorKey);
      if (verified.type !== 'member') {
        throw new TypeError('not a member authorization');
      }
      frame = verified;
    } catch {
      this.sendError(state, 'invalid-authorization', room.roomId);
      return;
    }

    if (
      !this.socketIsCurrent(state) ||
      !state.authenticated ||
      state.role !== 'creator' ||
      state.keyId !== room.creatorKeyId ||
      room.creatorConnectionId !== state.connectionId ||
      this.rooms.get(room.roomId) !== room
    ) {
      return;
    }
    const now = this.currentTime();
    if (!this.roomLeaseIsLive(room, now, state)) {
      return;
    }
    this.expireClaims(room, now);
    if (
      frame.roomId !== room.roomId ||
      frame.guestKeyId === room.creatorKeyId
    ) {
      this.sendError(state, 'invalid-authorization', room.roomId);
      return;
    }
    const claim = room.guestClaims.get(frame.guestKeyId);
    if (!claim || claim.inviteId !== frame.inviteId) {
      this.sendError(state, 'reservation-required', room.roomId);
      return;
    }
    if (claim.reservationId !== frame.reservationId) {
      this.sendError(state, 'reservation-mismatch', room.roomId);
      return;
    }
    if (claim.status === 'active') {
      if (claim.memberToken !== token) {
        this.sendError(state, 'authorization-conflict', room.roomId);
        return;
      }
    } else {
      const owner = claim.connectionId
        ? this.sockets.get(claim.connectionId)
        : undefined;
      if (
        !owner ||
        !owner.connected ||
        !owner.authenticated ||
        owner.role !== 'guest' ||
        owner.roomId !== room.roomId ||
        owner.keyId !== claim.guestKeyId
      ) {
        this.sendError(state, 'guest-unavailable', room.roomId);
        return;
      }
      claim.status = 'active';
      claim.expiresAt = Number.POSITIVE_INFINITY;
      claim.memberToken = token;
      claim.member = frame;
    }
    this.send(state.connection, copyMessage('seat-active', {
      roomId: room.roomId,
      guestKeyId: claim.guestKeyId,
      reservationId: claim.reservationId,
    }));
    if (claim.connectionId) {
      const guest = this.sockets.get(claim.connectionId);
      if (guest?.connected && guest.authenticated) {
        this.send(guest.connection, copyMessage('guest-admitted', {
          roomId: room.roomId,
          guestKeyId: claim.guestKeyId,
          member: claim.member,
          credential: claim.memberToken,
        }));
      }
    }
  }

  private async signalToken(
    state: SocketState,
    room: RoomState,
    token: string,
    connectionId?: string,
  ): Promise<void> {
    if (
      !state.authenticated ||
      state.roomId !== room.roomId ||
      !state.publicKey ||
      !this.socketIsCurrent(state)
    ) {
      this.sendError(state, 'socket-auth-required', room.roomId);
      return;
    }
    if (!this.roomLeaseIsLive(room, this.currentTime(), state)) {
      return;
    }

    let frame: SignalFrame;
    try {
      const verified = await this.verify(token, state.publicKey);
      if (
        verified.type === 'chat' ||
        verified.type === 'reaction' ||
        verified.type === 'member' ||
        verified.type === 'welcome' ||
        verified.type === 'socket-auth' ||
        verified.type === 'seat-reservation' ||
        verified.type === 'roster' ||
        verified.type === 'guest-leave' ||
        verified.type === 'liveness-challenge' ||
        verified.type === 'liveness-response'
      ) {
        throw new TypeError('unsupported signaling frame');
      }
      frame = verified;
    } catch {
      this.sendError(state, 'invalid-frame', room.roomId);
      return;
    }

    if (
      !this.socketIsCurrent(state) ||
      !state.authenticated ||
      state.roomId !== room.roomId ||
      this.rooms.get(room.roomId) !== room
    ) {
      return;
    }
    const now = this.currentTime();
    if (!this.roomLeaseIsLive(room, now, state)) {
      return;
    }
    this.expireClaims(room, now);
    if (frame.roomId !== room.roomId) {
      this.sendError(state, 'wrong-room', room.roomId);
      return;
    }

    if (frame.type === 'room-end') {
      if (
        state.role !== 'creator' ||
        state.keyId !== room.creatorKeyId ||
        frame.creatorKeyId !== room.creatorKeyId
      ) {
        this.sendError(state, 'creator-auth-required', room.roomId);
        return;
      }
      this.endRoom(room, 'creator-ended', now);
      return;
    }

    if (
      (frame.type === 'offer' || frame.type === 'answer') &&
      frame.fromKeyId !== state.keyId
    ) {
      this.sendError(state, 'sender-key-mismatch', room.roomId);
      return;
    }
    if (
      (frame.type === 'offer' || frame.type === 'answer') &&
      frame.fromConnectionId !== state.connectionId
    ) {
      this.sendError(state, 'sender-connection-mismatch', room.roomId);
      return;
    }
    if (frame.type === 'join-challenge') {
      if (
        state.role !== 'creator' ||
        frame.guestKeyId === room.creatorKeyId
      ) {
        this.sendError(state, 'sender-not-authorized', room.roomId);
        return;
      }
      if (!connectionId) {
        this.sendError(state, 'connection-context-required', room.roomId);
        return;
      }
      if (!this.forwardToProspect(room, connectionId, token, frame)) {
        this.sendError(state, 'guest-not-found', room.roomId);
      }
      return;
    }
    if (frame.type === 'offer' || frame.type === 'answer') {
      if (
        connectionId !== undefined &&
        connectionId !== frame.toConnectionId
      ) {
        this.sendError(state, 'recipient-connection-mismatch', room.roomId);
        return;
      }
      if (state.role === 'guest') {
        const claim = state.keyId
          ? room.guestClaims.get(state.keyId)
          : undefined;
        if (
          !claim ||
          claim.connectionId !== state.connectionId ||
          (claim.status !== 'active' &&
            frame.toKeyId !== room.creatorKeyId)
        ) {
          this.sendError(state, 'sender-not-authorized', room.roomId);
          return;
        }
      }
      const forwarded = this.forward(
        room,
        frame.toKeyId,
        token,
        frame,
        state.role === 'creator',
        frame.toConnectionId,
        state.connectionId,
      );
      if (!forwarded) {
        this.sendError(state, 'recipient-connection-mismatch', room.roomId);
      }
      return;
    }
    this.sendError(state, 'unsupported-frame', room.roomId);
  }

  private async challenge(
    state: SocketState,
    input: SignalInput,
  ): Promise<void> {
    if (!isRecord(input)) {
      this.sendError(state, 'invalid-frame');
      return;
    }
    requireExactKeys(input, ['type', 'connectionId', 'token']);
    if (
      input.type !== 'challenge' ||
      typeof input.connectionId !== 'string' ||
      typeof input.token !== 'string' ||
      compactBytes(input.token) > maxSignalBytes
    ) {
      this.sendError(state, 'invalid-frame', state.roomId);
      return;
    }
    if (
      !state.authenticated ||
      state.role !== 'creator' ||
      !state.roomId ||
      !state.publicKey ||
      !this.socketIsCurrent(state)
    ) {
      this.sendError(state, 'creator-auth-required', state.roomId);
      return;
    }
    const connectionId = requireText(input.connectionId, 'connection ID');
    const room = this.rooms.get(state.roomId);
    if (!room || !this.roomLeaseIsLive(room, this.currentTime(), state)) {
      return;
    }
    let frame: JoinChallengeFrame;
    try {
      const verified = await this.verify(input.token, state.publicKey);
      if (verified.type !== 'join-challenge') {
        throw new TypeError('not a join challenge');
      }
      frame = verified;
    } catch {
      this.sendError(state, 'invalid-challenge', room.roomId);
      return;
    }
    if (
      !this.socketIsCurrent(state) ||
      !state.authenticated ||
      state.role !== 'creator' ||
      state.roomId !== room.roomId ||
      room.creatorConnectionId !== state.connectionId ||
      this.rooms.get(room.roomId) !== room
    ) {
      return;
    }
    if (!this.roomLeaseIsLive(room, this.currentTime(), state)) {
      return;
    }
    this.expireClaims(room, this.currentTime());
    if (frame.roomId !== room.roomId) {
      this.sendError(state, 'wrong-room', room.roomId);
      return;
    }
    const prospect = this.findProspect(
      room,
      connectionId,
      frame.guestKeyId,
      frame.inviteId,
    );
    if (!prospect) {
      this.sendError(state, 'guest-not-found', room.roomId);
      return;
    }
    const introduction = prospect.introduction;
    if (!introduction || introduction.inviteId !== frame.inviteId) {
      this.sendError(state, 'guest-not-found', room.roomId);
      return;
    }
    introduction.challengeToken = input.token;
    this.send(prospect.connection, copyMessage('join-challenge', {
      roomId: room.roomId,
      connectionId: prospect.connectionId,
      inviteId: frame.inviteId,
      guestKeyId: frame.guestKeyId,
      token: input.token,
    }));
  }

  private proof(
    state: SocketState,
    input: SignalInput,
  ): void {
    if (!isRecord(input)) {
      this.sendError(state, 'invalid-frame');
      return;
    }
    requireExactKeys(input, ['type', 'token']);
    if (
      input.type !== 'proof' ||
      typeof input.token !== 'string' ||
      input.token.length === 0 ||
      compactBytes(input.token) > maxOpaqueProofBytes
    ) {
      this.sendError(state, 'invalid-frame', state.roomId);
      return;
    }
    if (
      !state.connected ||
      state.authenticated ||
      state.role !== 'guest' ||
      !state.roomId ||
      !state.keyId ||
      !state.introduction?.challengeToken ||
      !this.socketIsCurrent(state)
    ) {
      this.sendError(state, 'introduction-required', state.roomId);
      return;
    }
    const room = this.rooms.get(state.roomId);
    if (!room || !this.roomLeaseIsLive(room, this.currentTime(), state)) {
      return;
    }
    const introduction = state.introduction;
    if (
      !introduction ||
      !this.findProspect(
        room,
        state.connectionId,
        state.keyId,
        introduction.inviteId,
      )
    ) {
      this.sendError(state, 'introduction-required', room.roomId);
      return;
    }
    const creator = room.creatorConnectionId
      ? this.sockets.get(room.creatorConnectionId)
      : undefined;
    if (!creator?.connected || !creator.authenticated) {
      this.sendError(state, 'creator-unavailable', room.roomId);
      return;
    }
    this.send(creator.connection, copyMessage('join-proof', {
      roomId: room.roomId,
      inviteId: introduction.inviteId,
      guestKeyId: state.keyId,
      connectionId: state.connectionId,
      token: input.token,
    }));
  }

  private heartbeat(
    state: SocketState,
    input: SignalInput,
  ): void {
    if (!isRecord(input) || input.type !== 'heartbeat') {
      this.sendError(state, 'invalid-frame', state.roomId);
      return;
    }
    requireExactKeys(input, ['type']);
    if (!state.authenticated || !state.roomId || !this.socketIsCurrent(state)) {
      this.sendError(state, 'socket-auth-required', state.roomId);
      return;
    }
    const room = this.rooms.get(state.roomId);
    if (!room || !this.roomLeaseIsLive(room, this.currentTime(), state)) {
      return;
    }
    this.expireClaims(room, this.currentTime());
    if (state.role === 'guest') {
      const claim = state.keyId
        ? room.guestClaims.get(state.keyId)
        : undefined;
      if (
        !claim ||
        claim.connectionId !== state.connectionId ||
        !claim.status
      ) {
        this.sendError(state, 'reservation-required', room.roomId);
        return;
      }
    }
    const now = this.currentTime();
    state.lastSeenAt = now;
    // Still here, so the page was not closed after all.
    state.closing = false;
    if (
      state.role === 'creator' &&
      room.creatorConnectionId === state.connectionId
    ) {
      room.creatorLeaseExpiresAt = now + this.creatorLeaseLifetime;
    }
    this.send(state.connection, copyMessage('heartbeat-ack', {
      roomId: state.roomId,
      at: now,
    }));
  }

  private refresh(
    state: SocketState,
    input: SignalInput,
  ): void {
    if (!isRecord(input) || input.type !== 'refresh') {
      this.sendError(state, 'invalid-frame', state.roomId);
      return;
    }
    requireExactKeys(input, ['type']);
    if (
      !state.authenticated ||
      !state.roomId ||
      !state.keyId ||
      !this.socketIsCurrent(state)
    ) {
      this.sendError(state, 'socket-auth-required', state.roomId);
      return;
    }
    const room = this.rooms.get(state.roomId);
    if (!room || !this.roomLeaseIsLive(room, this.currentTime(), state)) {
      return;
    }
    this.expireClaims(room, this.currentTime());
    if (state.role === 'creator') {
      if (room.creatorConnectionId !== state.connectionId) {
        this.sendError(state, 'creator-auth-required', room.roomId);
        return;
      }
      room.creatorLeaseExpiresAt =
        this.currentTime() + this.creatorLeaseLifetime;
    } else {
      const claim = room.guestClaims.get(state.keyId);
      if (
        !claim ||
        claim.connectionId !== state.connectionId ||
        !claim.status
      ) {
        this.sendError(state, 'reservation-required', room.roomId);
        return;
      }
    }
    this.send(state.connection, copyMessage('refresh-ack', {
      roomId: room.roomId,
    }));
    this.sendTurn(state, room, true);
  }

  /** Lets a member who holds a seat upload one image to the room. */
  private issueUploadTicket(
    state: SocketState,
    input: SignalInput,
  ): void {
    if (!isRecord(input) || input.type !== 'upload') {
      this.sendError(state, 'invalid-frame', state.roomId);
      return;
    }
    requireExactKeys(input, ['type', 'requestId']);
    const requestId = input.requestId;
    if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/u.test(requestId)) {
      this.sendError(state, 'invalid-frame', state.roomId);
      return;
    }
    if (!this.images) {
      this.sendError(state, 'unsupported-command', state.roomId);
      return;
    }
    if (
      !state.authenticated ||
      !state.roomId ||
      !state.keyId ||
      !this.socketIsCurrent(state)
    ) {
      this.sendError(state, 'socket-auth-required', state.roomId);
      return;
    }
    const room = this.rooms.get(state.roomId);
    if (!room || !this.roomLeaseIsLive(room, this.currentTime(), state)) {
      return;
    }
    this.expireClaims(room, this.currentTime());
    const seated = state.role === 'creator'
      ? room.creatorConnectionId === state.connectionId
      : room.guestClaims.get(state.keyId)?.connectionId === state.connectionId;
    if (!seated) {
      this.send(state.connection, copyMessage('upload-refused', {
        roomId: room.roomId,
        requestId,
        reason: 'not-seated',
      }));
      return;
    }
    const issued = this.images.issueTicket(room.roomId);
    this.send(state.connection, issued.ok
      ? copyMessage('upload-ticket', { roomId: room.roomId, requestId, ticket: issued.ticket })
      : copyMessage('upload-refused', { roomId: room.roomId, requestId, reason: issued.error }));
  }

  private leave(
    state: SocketState,
    input: SignalInput,
  ): void {
    if (!isRecord(input) || input.type !== 'leave') {
      this.sendError(state, 'invalid-frame', state.roomId);
      return;
    }
    requireExactKeys(input, ['type']);
    if (
      !state.authenticated ||
      state.role !== 'guest' ||
      !state.roomId ||
      !state.keyId ||
      !this.socketIsCurrent(state)
    ) {
      this.sendError(state, 'socket-auth-required', state.roomId);
      return;
    }
    const room = this.rooms.get(state.roomId);
    if (!room || !this.roomLeaseIsLive(room, this.currentTime(), state)) {
      return;
    }
    const claim = room.guestClaims.get(state.keyId);
    if (
      !claim ||
      claim.connectionId !== state.connectionId ||
      claim.status !== 'active'
    ) {
      this.sendError(state, 'reservation-required', room.roomId);
      return;
    }
    const creator = room.creatorConnectionId
      ? this.sockets.get(room.creatorConnectionId)
      : undefined;
    if (creator?.connected && creator.authenticated) {
      this.send(creator.connection, copyMessage('guest-left', {
        roomId: room.roomId,
        guestKeyId: claim.guestKeyId,
        memberId: claim.member?.memberId,
        connectionId: state.connectionId,
        reservationId: claim.reservationId,
      }));
    }
    const now = this.currentTime();
    this.releaseClaim(room, claim, now);
    room.guestClaims.delete(claim.guestKeyId);
    if (!room.turnIssuance.get(claim.guestKeyId)?.inFlight) {
      room.turnIssuance.delete(claim.guestKeyId);
    }
    room.connectionIds.delete(state.connectionId);
    state.authenticated = false;
    state.connected = false;
    state.challenge = undefined;
    this.close(state, 4000, 'guest left');
    this.sockets.delete(state.connectionId);
  }

  /**
   * The identity's TURN issuance entry, discarding one whose guest claim was
   * replaced. Both TURN paths share this, so a reconnecting socket reuses the
   * grant its identity already holds instead of minting a new per-socket one.
   */
  private turnIssuanceFor(
    room: RoomState,
    key: string,
    claim: GuestClaim | undefined,
  ): TurnIssuance | undefined {
    const entry = room.turnIssuance.get(key);
    if (entry && entry.claim !== claim && !entry.inFlight) {
      room.turnIssuance.delete(key);
      return undefined;
    }
    return entry;
  }

  /**
   * Re-sends the cached grant while the identity still holds it and more than
   * a minute of its life remains. Returns true when a grant was sent, so the
   * caller need not issue a new one. Reusing the grant keeps a reconnect's
   * credentials identical, which is what stops the client from rotating
   * signaling a second time for a grant that did not really change.
   */
  private sendCachedTurn(
    connection: Connection,
    room: RoomState,
    entry: TurnIssuance | undefined,
    claim: GuestClaim | undefined,
    now: number,
  ): boolean {
    if (entry?.servers && entry.claim === claim && entry.expiresAt - now > 60_000) {
      this.send(connection, copyMessage('turn', {
        roomId: room.roomId,
        servers: entry.servers,
        validForMs: boundedTurnValidity(entry.expiresAt, now),
      }));
      return true;
    }
    return false;
  }

  private sendTurn(state: SocketState, room: RoomState, refreshed = false): void {
    if (!state.keyId || !state.connected || !state.authenticated) {
      return;
    }
    if (this.turnIssuer) {
      this.sendHostedTurn(state, room);
      return;
    }
    if (!this.turn) return;
    const key = state.keyId;
    const now = this.currentTime();
    const claim = state.role === 'guest' ? room.guestClaims.get(key) : undefined;
    // A refresh always gets freshly issued credentials: the client rotates
    // signaling for changed credentials and rebinds over the new grant. A
    // reconnecting socket instead re-receives the grant its identity already
    // holds, so the replacement socket does not rotate signaling again for
    // credentials that did not really change. The hosted path keeps reusing
    // its cache on refresh because every hosted issuance costs a provider
    // call, and its clients see the same cached-grant convergence.
    if (
      !refreshed &&
      this.sendCachedTurn(state.connection, room, this.turnIssuanceFor(room, key, claim), claim, now)
    ) {
      return;
    }
    try {
      const subject = `${room.roomId}.${state.connectionId}.${key}`;
      const servers = issueTurnConfig(this.turn, subject, now);
      const expiresAt = now - (now % 1000) + TURN_CREDENTIAL_LIFETIME_MS;
      room.turnIssuance.set(key, {
        inFlight: false,
        expiresAt,
        retryAt: 0,
        servers,
        claim,
      });
      this.send(state.connection, copyMessage('turn', {
        roomId: room.roomId,
        servers,
        validForMs: boundedTurnValidity(expiresAt, now),
      }));
    } catch {
      this.sendError(state, 'turn-unavailable', room.roomId);
    }
  }

  private sendHostedTurn(state: SocketState, room: RoomState): void {
    const key = state.keyId;
    if (!key || !this.turnIssuer) return;
    const claim = state.role === 'guest' ? room.guestClaims.get(key) : undefined;
    const connection = state.connection;
    const identityIsLive = (): boolean =>
      this.rooms.get(room.roomId) === room &&
      this.currentTime() < room.creatorLeaseExpiresAt &&
      (state.role === 'creator'
        ? key === room.creatorKeyId
        : state.role === 'guest' && claim !== undefined &&
          room.guestClaims.get(key) === claim &&
          ((claim.status === 'active' && (claim.connectionId !== undefined ||
            claim.reconnectUntil === 0 || this.currentTime() < claim.reconnectUntil)) ||
            (claim.status === 'pending' && this.currentTime() < claim.expiresAt)));
    const authorized = (): boolean =>
      identityIsLive() &&
      this.socketIsCurrent(state) && state.connection === connection &&
      state.authenticated && state.roomId === room.roomId && state.keyId === key &&
      room.connectionIds.has(state.connectionId) &&
      (state.role === 'creator'
        ? key === room.creatorKeyId && room.creatorConnectionId === state.connectionId
        : state.role === 'guest' && claim !== undefined &&
          claim.connectionId === state.connectionId);
    if (!authorized()) return;
    const now = this.currentTime();
    let entry = this.turnIssuanceFor(room, key, claim);
    if (this.sendCachedTurn(connection, room, entry, claim, now)) {
      return;
    }
    if (entry?.inFlight || (entry && now < entry.retryAt) || this.activeTurnRequests >= 32) {
      this.sendError(state, 'turn-unavailable', room.roomId);
      return;
    }
    entry = { inFlight: true, expiresAt: now + TURN_CREDENTIAL_LIFETIME_MS, retryAt: 0, claim };
    room.turnIssuance.set(key, entry);
    this.activeTurnRequests++;
    const request = entry;
    void Promise.resolve().then(() => this.turnIssuer!()).then(
      (servers) => this.enqueueMutation(() => {
        request.inFlight = false;
        this.activeTurnRequests--;
        if (!identityIsLive() || this.currentTime() >= request.expiresAt) {
          if (room.turnIssuance.get(key) === request) room.turnIssuance.delete(key);
          return;
        }
        request.servers = servers;
        if (authorized()) this.send(connection, copyMessage('turn', {
          roomId: room.roomId,
          servers,
          validForMs: boundedTurnValidity(request.expiresAt, this.currentTime()),
        }));
      }),
      () => this.enqueueMutation(() => {
        request.inFlight = false;
        this.activeTurnRequests--;
        if (!identityIsLive()) {
          if (room.turnIssuance.get(key) === request) room.turnIssuance.delete(key);
          return;
        }
        request.retryAt = this.currentTime() + 5_000;
        if (authorized()) this.sendError(state, 'turn-unavailable', room.roomId);
      }),
    );
  }

  private endRoom(
    room: RoomState,
    reason: string,
    nowMs: number,
  ): void {
    if (this.rooms.get(room.roomId) !== room) {
      return;
    }
    room.status = 'ended';
    room.accepting = false;
    this.rooms.delete(room.roomId);
    this.images?.deleteRoom(room.roomId);
    if (room.inviteId) this.invites.delete(room.inviteId);
    this.endedRooms.set(room.roomId, {
      ...(room.inviteId ? { inviteId: room.inviteId } : {}),
      roomId: room.roomId,
      creatorKeyId: room.creatorKeyId,
      endedAt: nowMs,
      expiresAt: nowMs + endedTombstoneLifetimeMs,
    });
    this.trimEndedRooms();

    for (const state of [...this.sockets.values()]) {
      if (state.roomId !== room.roomId || !state.connected) {
        continue;
      }
      const terminal = copyMessage('room-ended', {
        roomId: room.roomId,
        reason,
      });
      state.authenticated = false;
      state.connected = false;
      state.challenge = undefined;
      this.close(state, 4002, 'room ended', terminal);
      this.sockets.delete(state.connectionId);
    }
    room.connectionIds.clear();
    room.pendingCreatorConnectionIds.clear();
    room.guestClaims.clear();
    room.inviteClaims.clear();
    room.turnIssuance.clear();
    if (room.creatorConnectionId) {
      room.creatorConnectionId = undefined;
    }
  }

  private expireClaims(room: RoomState, nowMs: number): void {
    if (this.rooms.get(room.roomId) !== room) {
      return;
    }
    for (const [keyIdValue, claim] of room.guestClaims) {
      if (claim.status === 'pending' && nowMs >= claim.expiresAt) {
        const owner = claim.connectionId
          ? this.sockets.get(claim.connectionId)
          : undefined;
        if (owner?.connected) {
          this.sendError(owner, 'reservation-expired', room.roomId);
          owner.authenticated = false;
          owner.challenge = undefined;
          room.connectionIds.delete(owner.connectionId);
          this.close(owner, 4003, 'reservation expired');
          owner.connected = false;
          this.sockets.delete(owner.connectionId);
        }
        room.guestClaims.delete(keyIdValue);
        room.inviteClaims.delete(claim.inviteId);
        continue;
      }
      if (
        claim.status === 'active' &&
        !claim.connectionId &&
        claim.reconnectUntil > 0 &&
        nowMs >= claim.reconnectUntil
      ) {
        this.releaseClaim(room, claim, nowMs);
        room.guestClaims.delete(keyIdValue);
      }
    }
    for (const [key, entry] of room.turnIssuance) {
      if (!entry.inFlight && (
        (key !== room.creatorKeyId && room.guestClaims.get(key) !== entry.claim) ||
        (!entry.servers && nowMs >= entry.retryAt) ||
        (entry.servers && nowMs >= entry.expiresAt)
      )) room.turnIssuance.delete(key);
    }
  }

  private releaseClaim(
    room: RoomState,
    claim: GuestClaim,
    nowMs: number,
  ): void {
    // Every guest brings a fresh claim ID, so keeping old ones would only let
    // a long-lived room grow. The creator decides which claims are valid.
    if (room.inviteClaims.get(claim.inviteId) === claim) room.inviteClaims.delete(claim.inviteId);
    this.releasedClaims.set(
      claimReplayKey(
        room.roomId,
        claim.guestKeyId,
        claim.inviteId,
        claim.reservationId,
      ),
      nowMs + releasedClaimLifetimeMs,
    );
    this.trimReleasedClaims();
  }

  private countSlots(room: RoomState): number {
    return room.guestClaims.size;
  }

  private countConnections(room: RoomState): number {
    const connectionIds = new Set(room.connectionIds);
    for (const connectionId of room.pendingCreatorConnectionIds) {
      connectionIds.add(connectionId);
    }
    return connectionIds.size;
  }

  private consumeChallenge(
    state: SocketState,
    challenge: SocketChallenge,
  ): void {
    if (state.challenge === challenge) {
      state.challenge = undefined;
    }
    if (challenge.action === 'open') {
      this.pendingRoomIds.delete(challenge.roomId);
      if (
        !state.authenticated &&
        state.roomId === challenge.roomId &&
        state.keyId === challenge.keyId &&
        state.role === challenge.role
      ) {
        state.roomId = undefined;
        state.keyId = undefined;
        state.publicKey = undefined;
        state.role = undefined;
        state.introduction = undefined;
      }
      return;
    }
    if (challenge.action === 'resume') {
      this.rooms
        .get(challenge.roomId)
        ?.pendingCreatorConnectionIds.delete(state.connectionId);
      return;
    }
    const room = this.rooms.get(challenge.roomId);
    const claim = room?.guestClaims.get(challenge.keyId);
    if (claim?.connectionId === state.connectionId && !state.authenticated) {
      claim.connectionId = undefined;
    }
  }

  private revokeSupersededResumes(
    room: RoomState,
    winnerConnectionId: string,
  ): void {
    for (const connectionId of [...room.pendingCreatorConnectionIds]) {
      if (connectionId === winnerConnectionId) {
        continue;
      }
      room.pendingCreatorConnectionIds.delete(connectionId);
      const state = this.sockets.get(connectionId);
      if (!state) {
        continue;
      }
      state.challenge = undefined;
      state.authenticated = false;
      state.connected = false;
      room.connectionIds.delete(connectionId);
      this.close(state, 4001, 'connection replaced');
      this.sockets.delete(connectionId);
    }
  }

  private claimIsPinnedToOtherPendingSocket(
    claim: GuestClaim,
    connectionId: string,
  ): boolean {
    if (
      claim.status !== 'pending' ||
      claim.connectionId === undefined ||
      claim.connectionId === connectionId
    ) {
      return false;
    }
    const owner = this.sockets.get(claim.connectionId);
    return Boolean(owner?.connected && !owner.authenticated);
  }

  private findProspect(
    room: RoomState,
    connectionId: string,
    guestKeyId: string,
    inviteId: string,
  ): SocketState | undefined {
    const state = this.sockets.get(connectionId);
    if (
      state?.connected &&
      !state.authenticated &&
      state.roomId === room.roomId &&
      state.role === 'guest' &&
      state.keyId === guestKeyId &&
      state.introduction?.inviteId === inviteId
    ) {
      return state;
    }
    return undefined;
  }

  private connectedAuthenticatedCreator(room: RoomState): boolean {
    if (!room.creatorConnectionId) {
      return false;
    }
    const state = this.sockets.get(room.creatorConnectionId);
    return Boolean(
      state?.connected &&
      state.authenticated &&
      state.role === 'creator' &&
      state.keyId === room.creatorKeyId,
    );
  }

  private roomLeaseIsLive(
    room: RoomState,
    nowMs: number,
    state?: SocketState,
  ): boolean {
    if (this.rooms.get(room.roomId) !== room) {
      if (state) {
        this.sendRoomLookupError(state, room.roomId);
      }
      return false;
    }
    this.expireClaims(room, nowMs);
    if (nowMs >= room.creatorLeaseExpiresAt) {
      this.endRoom(room, 'creator-unreachable', nowMs);
      if (state) {
        this.sendError(state, 'room-ended', room.roomId);
      }
      return false;
    }
    return true;
  }

  private socketIsCurrent(state: SocketState): boolean {
    return state.connected && this.sockets.get(state.connectionId) === state;
  }

  private roomConnectionRemoved(room: RoomState, connectionId: string): void {
    room.connectionIds.delete(connectionId);
    if (
      room.creatorConnectionId === connectionId
    ) {
      room.creatorConnectionId = undefined;
      room.accepting = false;
      room.creatorLeaseExpiresAt =
        this.currentTime() + this.creatorLeaseLifetime;
    }
  }

  private forward(
    room: RoomState,
    recipientKeyId: string,
    token: string,
    frame: JoinChallengeFrame | OfferFrame | AnswerFrame,
    allowPendingRecipient = false,
    recipientConnectionId: string,
    sourceConnectionId: string,
  ): boolean {
    const message = {
      roomId: room.roomId,
      token,
      frame,
      connectionId: recipientConnectionId,
      sourceConnectionId,
    };
    if (recipientKeyId === room.creatorKeyId) {
      const creator = room.creatorConnectionId
        ? this.sockets.get(room.creatorConnectionId)
        : undefined;
      if (
        creator?.connected &&
        creator.authenticated &&
        creator.role === 'creator' &&
        creator.roomId === room.roomId &&
        creator.keyId === room.creatorKeyId &&
        recipientConnectionId === creator.connectionId
      ) {
        this.send(creator.connection, copyMessage('signal', message));
        return true;
      }
      return false;
    }
    const claim = room.guestClaims.get(recipientKeyId);
    if (
      !claim ||
      !claim.connectionId ||
      (claim.status !== 'active' && !allowPendingRecipient)
    ) {
      return false;
    }
    const target = this.sockets.get(claim.connectionId);
    if (
      target?.connected &&
      target.authenticated &&
      target.roomId === room.roomId &&
      target.role === 'guest' &&
      target.keyId === recipientKeyId &&
      recipientConnectionId === target.connectionId
    ) {
      this.send(target.connection, copyMessage('signal', message));
      return true;
    }
    return false;
  }

  private forwardToProspect(
    room: RoomState,
    connectionId: string,
    token: string,
    frame: JoinChallengeFrame,
  ): boolean {
    const prospect = this.findProspect(
      room,
      connectionId,
      frame.guestKeyId,
      frame.inviteId,
    );
    if (!prospect) {
      return false;
    }
    if (!prospect.introduction) {
      return false;
    }
    prospect.introduction.challengeToken = token;
    this.send(prospect.connection, copyMessage('signal', {
      roomId: room.roomId,
      connectionId: prospect.connectionId,
      token,
      frame,
    }));
    return true;
  }

  private enqueueMutation(task: () => Promise<void> | void): Promise<void> {
    const run = this.mutation.then(task, task);
    this.mutation = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private allocateRoomId(): string {
    const base = requireText(this.generateRoomId(), 'room ID', 192);
    const roomId = `${base}.${this.roomIdPrefix}.${this.nextRoomSequence}`;
    this.nextRoomSequence += 1;
    if (
      compactBytes(roomId) > 256 ||
      this.rooms.has(roomId) ||
      this.endedRooms.has(roomId) ||
      this.pendingRoomIds.has(roomId)
    ) {
      return this.allocateRoomId();
    }
    return roomId;
  }

  private sendRoomLookupError(state: SocketState, roomId: string): void {
    if (this.endedRooms.has(roomId)) {
      this.sendError(state, 'room-ended', roomId);
    } else {
      this.sendError(state, 'room-not-found', roomId);
    }
  }

  private isReleasedClaim(key: string, nowMs: number): boolean {
    const expiresAt = this.releasedClaims.get(key);
    if (expiresAt === undefined) {
      return false;
    }
    if (expiresAt <= nowMs) {
      this.releasedClaims.delete(key);
      return false;
    }
    return true;
  }

  private purgeHousekeeping(nowMs: number): void {
    for (const [roomId, tombstone] of this.endedRooms) {
      if (tombstone.expiresAt <= nowMs) {
        this.endedRooms.delete(roomId);
      }
    }
    for (const [key, expiresAt] of this.releasedClaims) {
      if (expiresAt <= nowMs) {
        this.releasedClaims.delete(key);
      }
    }
    this.trimEndedRooms();
    this.trimReleasedClaims();
  }

  private trimEndedRooms(): void {
    while (this.endedRooms.size > maxEndedTombstones) {
      const oldest = this.endedRooms.keys().next().value as string | undefined;
      if (oldest === undefined) {
        return;
      }
      this.endedRooms.delete(oldest);
    }
  }

  private trimReleasedClaims(): void {
    while (this.releasedClaims.size > maxReleasedClaims) {
      const oldest = this.releasedClaims.keys().next().value as string | undefined;
      if (oldest === undefined) {
        return;
      }
      this.releasedClaims.delete(oldest);
    }
  }

  private roomSnapshot(room: RoomState, nowMs: number): RoomSnapshot {
    let pendingClaims = 0;
    let activeClaims = 0;
    let reconnectingSlots = 0;
    for (const claim of room.guestClaims.values()) {
      if (claim.status === 'pending') pendingClaims += 1;
      if (claim.status === 'active') {
        activeClaims += 1;
        if (!claim.connectionId && claim.reconnectUntil > nowMs) {
          reconnectingSlots += 1;
        }
      }
    }
    return {
      roomId: room.roomId,
      creatorKeyId: room.creatorKeyId,
      status: room.status,
      guestSlots: pendingClaims + activeClaims,
      pendingClaims,
      activeClaims,
      reconnectingSlots,
      accepting: room.accepting,
      creatorReachable: room.creatorConnectionId !== undefined,
    };
  }

  private sendError(
    state: SocketState,
    type: string,
    roomId?: string,
  ): void {
    if (!state.connected) {
      return;
    }
    this.send(state.connection, copyMessage(type, roomId ? { roomId } : {}));
  }

  private send(connection: Connection, message: SignalServerMessage): void {
    try {
      connection.send(message);
    } catch {
      // A broken socket is dealt with by the transport's close callback. Do
      // not log message bodies or activity identifiers from this boundary.
    }
  }

  private close(
    state: SocketState,
    code: number,
    reason: string,
    terminal?: SignalServerMessage,
  ): void {
    if (terminal && state.connection.closeAfterSend) {
      try {
        state.connection.closeAfterSend(terminal, code, reason);
        return;
      } catch {
        // Fall through to the immediate close path.
      }
    }
    if (terminal) {
      this.send(state.connection, terminal);
    }
    try {
      state.connection.close?.(code, reason);
    } catch {
      // The transport may already have closed.
    }
  }

  private currentTime(): number {
    const value = this.now();
    if (!Number.isFinite(value) || value < 0) {
      throw new RangeError('invalid service clock');
    }
    return value;
  }
}

function boundedDuration(value: number, field: string): number {
  if (!Number.isInteger(value) || value <= 0 || value > 24 * 60 * 60 * 1000) {
    throw new RangeError(`invalid ${field}`);
  }
  return value;
}

function boundedInteger(
  value: number,
  minimum: number,
  maximum: number,
  field: string,
): number {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new RangeError(`invalid ${field}`);
  }
  return value;
}

export function createRoomService(
  options: RoomServiceOptions = {},
): RoomService {
  return new InMemoryRoomService(options);
}
