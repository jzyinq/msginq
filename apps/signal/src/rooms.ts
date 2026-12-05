import {
  keyId,
  parseSignal,
  verifyFrame,
  type AnswerFrame,
  type JoinChallengeFrame,
  type MemberFrame,
  type OfferFrame,
  type SeatReservationFrame,
  type SignalFrame,
  type SocketAuthFrame,
} from '@msginq/protocol';

import { issueTurnConfig, type TurnConfig } from './turn';

const pendingClaimLifetimeMs = 15_000;
const reconnectHoldLifetimeMs = 30_000;
const creatorLeaseLifetimeMs = 30_000;
const heartbeatIntervalMs = 5_000;
const maxSignalBytes = 256 * 1024;
const maxConnectionsPerRoom = 8;
const maxCommandsPerWindow = 60;
const commandRateWindowMs = 1_000;
const maxRooms = 1_000;

type RoomStatus = 'open' | 'ended';
type ClaimStatus = 'pending' | 'active' | 'released';
type SocketRole = 'creator' | 'guest';

export interface Connection {
  readonly id: string;
  readonly send: (message: SignalServerMessage) => void;
  readonly close?: (code?: number, reason?: string) => void;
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
      readonly publicKey: JsonWebKey;
    }
  | {
      readonly type: 'authenticate';
      readonly token: string;
    }
  | {
      readonly type: 'reserve';
      readonly token: string;
    }
  | {
      readonly type: 'authorize';
      readonly token: string;
    }
  | {
      readonly type: 'signal';
      readonly token: string;
    }
  | {
      readonly type: 'heartbeat';
    }
  | {
      readonly type: 'refresh';
    };

export type SignalInput = SignalCommand | SignalFrame;

export interface RoomServiceOptions {
  readonly now?: () => number;
  readonly clock?: () => number;
  readonly generateRoomId?: () => string;
  readonly turn?: TurnConfig;
  readonly pendingClaimLifetimeMs?: number;
  readonly reconnectHoldLifetimeMs?: number;
  readonly creatorLeaseLifetimeMs?: number;
  readonly heartbeatIntervalMs?: number;
  readonly maxGuests?: number;
  readonly maxConnectionsPerRoom?: number;
  readonly maxCommandsPerWindow?: number;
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

interface SocketState {
  readonly connectionId: string;
  connection: Connection;
  roomId?: string;
  keyId?: string;
  publicKey?: JsonWebKey;
  role?: SocketRole;
  authenticated: boolean;
  challenge?: SocketChallenge;
  connected: boolean;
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
  status: ClaimStatus;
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
  creatorConnectionId?: string;
  creatorLeaseExpiresAt: number;
  readonly guestClaims: Map<string, GuestClaim>;
  readonly inviteClaims: Map<string, GuestClaim>;
  readonly connectionIds: Set<string>;
  mutation: Promise<void>;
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

function tokenPayload(token: string): Record<string, unknown> | null {
  try {
    const segments = token.split('.');
    if (segments.length !== 3 || segments.some((segment) => segment.length === 0)) {
      return null;
    }
    const encoded = segments[1];
    const binary = atob(
      encoded.replaceAll('-', '+').replaceAll('_', '/') +
        '==='.slice((encoded.length + 3) % 4),
    );
    const value = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(
        Uint8Array.from(binary, (character) => character.charCodeAt(0)),
      ),
    ) as unknown;
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

function tokenRoomId(token: string): string | null {
  const payload = tokenPayload(token);
  return typeof payload?.roomId === 'string' ? payload.roomId : null;
}

function isSignalFrame(input: SignalInput): input is SignalFrame {
  return isRecord(input) && 'v' in input && input.v === 1;
}

function commandType(input: SignalInput): string | null {
  return isRecord(input) && typeof input.type === 'string'
    ? input.type
    : null;
}

class InMemoryRoomService implements RoomService {
  private readonly rooms = new Map<string, RoomState>();

  private readonly sockets = new Map<string, SocketState>();

  private readonly now: () => number;

  private readonly generateRoomId: () => string;

  private readonly turn?: TurnConfig;

  private readonly pendingClaimLifetime: number;

  private readonly reconnectHoldLifetime: number;

  private readonly creatorLeaseLifetime: number;

  private readonly heartbeatInterval: number;

  private readonly maxGuests: number;

  private readonly maxConnections: number;

  private readonly maxCommands: number;

  private globalMutation: Promise<void> = Promise.resolve();

  public constructor(options: RoomServiceOptions = {}) {
    this.now = options.now ?? options.clock ?? (() => Date.now());
    this.generateRoomId = options.generateRoomId ?? randomIdentifier;
    this.turn = options.turn;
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
    this.heartbeatInterval = boundedDuration(
      options.heartbeatIntervalMs ?? heartbeatIntervalMs,
      'heartbeat interval',
    );
    this.maxGuests = boundedInteger(options.maxGuests ?? 5, 1, 5, 'guest limit');
    this.maxConnections = boundedInteger(
      options.maxConnectionsPerRoom ?? maxConnectionsPerRoom,
      1,
      8,
      'connection limit',
    );
    this.maxCommands = boundedInteger(
      options.maxCommandsPerWindow ?? maxCommandsPerWindow,
      1,
      120,
      'command rate limit',
    );
  }

  public async handle(
    connection: Connection,
    input: SignalInput,
  ): Promise<void> {
    const state = this.socket(connection);
    if (!this.acceptCommand(state, input)) {
      return;
    }

    const type = commandType(input);
    if (type === null) {
      this.sendError(state, 'invalid-frame');
      return;
    }

    try {
      if (isSignalFrame(input)) {
        const roomId = requireText(input.roomId, 'room ID');
        await this.enqueueRoom(roomId, () =>
          this.handleDirectFrame(state, input),
        );
        return;
      }

      switch (type) {
        case 'open':
          await this.enqueueGlobal(() => this.open(state, input));
          return;
        case 'resume':
          {
            const roomId = requireText(
              (input as Record<string, unknown>).roomId,
              'room ID',
            );
            if (!this.rooms.has(roomId)) {
              this.sendError(state, 'room-not-found', roomId);
              return;
            }
            await this.enqueueRoom(roomId, () => this.resume(state, input));
          }
          return;
        case 'join':
          {
            const roomId = requireText(
              (input as Record<string, unknown>).roomId,
              'room ID',
            );
            if (!this.rooms.has(roomId)) {
              this.sendError(state, 'room-not-found', roomId);
              return;
            }
            await this.enqueueRoom(roomId, () => this.join(state, input));
          }
          return;
        case 'authenticate':
          await this.authenticate(state, input);
          return;
        case 'reserve':
        case 'authorize':
        case 'signal':
          await this.enqueueGlobal(() => this.handleTokenCommand(state, input));
          return;
        case 'heartbeat':
          await this.enqueueRoom(
            state.roomId ?? '',
            () => this.heartbeat(state, input),
          );
          return;
        case 'refresh':
          await this.enqueueRoom(
            state.roomId ?? '',
            () => this.refresh(state, input),
          );
          return;
        default:
          this.sendError(state, 'unsupported-command');
      }
    } catch (error) {
      if (error instanceof TypeError || error instanceof RangeError) {
        this.sendError(state, 'invalid-frame');
        return;
      }
      this.sendError(state, 'request-failed');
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

    if (!state.roomId) {
      return;
    }
    const room = this.rooms.get(state.roomId);
    if (!room) {
      return;
    }
    room.connectionIds.delete(connectionId);

    if (state.role === 'creator' && room.creatorConnectionId === connectionId) {
      room.creatorConnectionId = undefined;
      room.accepting = false;
      room.creatorLeaseExpiresAt =
        this.currentTime() + this.creatorLeaseLifetime;
      return;
    }

    if (state.role === 'guest' && state.keyId) {
      const claim = room.guestClaims.get(state.keyId);
      if (claim?.connectionId === connectionId) {
        claim.connectionId = undefined;
        if (claim.status === 'active') {
          claim.reconnectUntil =
            this.currentTime() + this.reconnectHoldLifetime;
        }
      }
    }
  }

  public sweep(nowMs: number): void {
    if (!Number.isFinite(nowMs) || nowMs < 0) {
      throw new RangeError('invalid sweep clock');
    }
    for (const state of this.sockets.values()) {
      if (
        state.connected &&
        nowMs - state.lastHeartbeatAt >= this.heartbeatInterval
      ) {
        this.send(state.connection, copyMessage('heartbeat', {
          roomId: state.roomId,
          at: nowMs,
        }));
        state.lastHeartbeatAt = nowMs;
      }
      if (state.challenge && nowMs >= state.challenge.expiresAt) {
        state.challenge = undefined;
      }
    }

    for (const room of this.rooms.values()) {
      this.expireClaims(room, nowMs);
      if (
        room.status === 'open' &&
        nowMs >= room.creatorLeaseExpiresAt
      ) {
        this.endRoom(room, 'creator-unreachable');
      }
      if (room.status === 'open' && room.creatorConnectionId !== undefined) {
        const creator = this.sockets.get(room.creatorConnectionId);
        if (!creator || !creator.connected) {
          room.creatorConnectionId = undefined;
          room.accepting = false;
          room.creatorLeaseExpiresAt = nowMs + this.creatorLeaseLifetime;
        }
      }
      if (room.status === 'open' && room.creatorConnectionId === undefined) {
        room.accepting = false;
      }
      // Keep terminal tombstones for this process. A new process starts with
      // an empty map and can never resurrect this room ID.
    }
  }

  public snapshot(roomId: string): RoomSnapshot | null {
    const room = this.rooms.get(roomId);
    if (!room) {
      return null;
    }
    let pendingClaims = 0;
    let activeClaims = 0;
    let reconnectingSlots = 0;
    for (const claim of room.guestClaims.values()) {
      if (claim.status === 'pending') pendingClaims += 1;
      if (claim.status === 'active') {
        activeClaims += 1;
        if (!claim.connectionId && claim.reconnectUntil > this.currentTime()) {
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

  public getRoom(roomId: string): RoomSnapshot | null {
    return this.snapshot(roomId);
  }

  private socket(connection: Connection): SocketState {
    const id = requireText(connection.id, 'connection ID');
    if (typeof connection.send !== 'function') {
      invalid('connection cannot send');
    }
    const existing = this.sockets.get(id);
    if (existing) {
      existing.connection = connection;
      existing.connected = true;
      return existing;
    }
    const now = this.currentTime();
    const state: SocketState = {
      connectionId: id,
      connection,
      authenticated: false,
      connected: true,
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
      encodedBytes =
        typeof input === 'string'
          ? compactBytes(input)
          : compactBytes(JSON.stringify(input));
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
    if (now - state.rateWindowStartedAt >= commandRateWindowMs) {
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
    if (state.authenticated || state.roomId || state.challenge) {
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
    if (this.rooms.size >= maxRooms) {
      this.sendError(state, 'service-busy');
      return;
    }
    let roomId = this.generateRoomId();
    for (let attempt = 0; this.rooms.has(roomId) && attempt < 4; attempt += 1) {
      roomId = this.generateRoomId();
    }
    if (this.rooms.has(roomId)) {
      this.sendError(state, 'service-busy');
      return;
    }
    const now = this.currentTime();
    const room: RoomState = {
      roomId: requireText(roomId, 'room ID'),
      creatorKeyId,
      creatorKey: cloneKey(publicKey as JsonWebKey),
      createdAt: now,
      status: 'open',
      accepting: false,
      creatorLeaseExpiresAt: now + this.creatorLeaseLifetime,
      guestClaims: new Map(),
      inviteClaims: new Map(),
      connectionIds: new Set([state.connectionId]),
      mutation: Promise.resolve(),
    };
    this.rooms.set(room.roomId, room);
    state.roomId = room.roomId;
    state.keyId = creatorKeyId;
    state.publicKey = room.creatorKey;
    state.role = 'creator';
    this.issueChallenge(state, room, 'creator', now, 'open');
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
    if (state.roomId && state.roomId !== requestedRoomId) {
      this.sendError(state, 'socket-already-bound', requestedRoomId);
      return;
    }
    if (state.authenticated) {
      this.sendError(state, 'socket-already-bound', requestedRoomId);
      return;
    }
    const room = this.rooms.get(requestedRoomId);
    if (!room) {
      this.sendError(state, 'room-not-found', input.roomId);
      return;
    }
    if (room.status === 'ended') {
      this.sendError(state, 'room-ended', room.roomId);
      return;
    }
    if (room.creatorConnectionId !== undefined) {
      this.sendError(state, 'creator-already-connected', room.roomId);
      return;
    }
    let resumeKeyId: string;
    try {
      resumeKeyId = await keyId(input.publicKey as JsonWebKey);
    } catch {
      this.sendError(state, 'invalid-key');
      return;
    }
    if (resumeKeyId !== room.creatorKeyId) {
      this.sendError(state, 'creator-key-mismatch', room.roomId);
      return;
    }
    if (this.currentTime() >= room.creatorLeaseExpiresAt) {
      this.endRoom(room, 'creator-unreachable');
      this.sendError(state, 'room-ended', room.roomId);
      return;
    }
    state.roomId = room.roomId;
    state.keyId = resumeKeyId;
    state.publicKey = room.creatorKey;
    state.role = 'creator';
    room.connectionIds.add(state.connectionId);
    this.issueChallenge(state, room, 'creator', this.currentTime(), 'resume');
  }

  private async join(
    state: SocketState,
    input: SignalInput,
  ): Promise<void> {
    if (!isRecord(input)) {
      this.sendError(state, 'invalid-frame');
      return;
    }
    requireExactKeys(input, ['type', 'roomId', 'publicKey']);
    if (input.type !== 'join') {
      this.sendError(state, 'invalid-frame');
      return;
    }
    const roomId = requireText(input.roomId, 'room ID');
    if (state.roomId && state.roomId !== roomId) {
      this.sendError(state, 'socket-already-bound', roomId);
      return;
    }
    if (state.authenticated) {
      this.sendError(state, 'socket-already-bound', roomId);
      return;
    }
    const room = this.rooms.get(roomId);
    if (!room) {
      this.sendError(state, 'room-not-found', roomId);
      return;
    }
    if (room.status === 'ended') {
      this.sendError(state, 'room-ended', roomId);
      return;
    }
    if (this.currentTime() >= room.creatorLeaseExpiresAt) {
      this.endRoom(room, 'creator-unreachable');
      return;
    }
    this.expireClaims(room, this.currentTime());
    let guestKeyId: string;
    try {
      guestKeyId = await keyId(input.publicKey as JsonWebKey);
    } catch {
      this.sendError(state, 'invalid-key');
      return;
    }
    const claim = room.guestClaims.get(guestKeyId);
    state.roomId = roomId;
    state.keyId = guestKeyId;
    state.publicKey = cloneKey(input.publicKey as JsonWebKey);
    state.role = 'guest';
    if (!room.accepting || room.creatorConnectionId === undefined) {
      this.sendError(state, 'creator-unavailable', roomId);
      return;
    }
    if (!claim || claim.status === 'released') {
      if (
        !room.connectionIds.has(state.connectionId) &&
        room.connectionIds.size >= this.maxConnections
      ) {
        this.sendError(state, 'connection-limit', roomId);
        return;
      }
      room.connectionIds.add(state.connectionId);
      this.sendError(state, 'reservation-required', roomId);
      return;
    }
    if (
      claim.connectionId &&
      claim.connectionId !== state.connectionId
    ) {
      const previous = this.sockets.get(claim.connectionId);
      if (previous) {
        previous.authenticated = false;
        previous.connected = false;
        this.close(previous, 4001, 'connection replaced');
      }
      room.connectionIds.delete(claim.connectionId);
      claim.connectionId = undefined;
      if (claim.status === 'active') {
        claim.reconnectUntil =
          this.currentTime() + this.reconnectHoldLifetime;
      }
    }
    if (
      !room.connectionIds.has(state.connectionId) &&
      room.connectionIds.size >= this.maxConnections
    ) {
      this.sendError(state, 'connection-limit', roomId);
      return;
    }
    room.connectionIds.add(state.connectionId);
    this.issueChallenge(state, room, 'guest', this.currentTime(), 'join');
  }

  private issueChallenge(
    state: SocketState,
    room: RoomState,
    role: SocketRole,
    now: number,
    action: 'open' | 'resume' | 'join',
  ): void {
    const challengeId = randomIdentifier();
    const challenge: SocketChallenge = {
      roomId: room.roomId,
      challengeId,
      action,
      role,
      keyId: state.keyId ?? '',
      publicKey: state.publicKey ?? room.creatorKey,
      expiresAt: now + this.pendingClaimLifetime,
    };
    state.challenge = challenge;
    this.send(state.connection, copyMessage('socket-challenge', {
      roomId: room.roomId,
      connectionId: state.connectionId,
      challengeId,
      keyId: challenge.keyId,
      role,
      expiresAt: challenge.expiresAt,
    }));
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
    const room = this.rooms.get(challenge.roomId);
    if (!room) {
      this.sendError(state, 'room-not-found', challenge.roomId);
      return;
    }
    await this.enqueueRoom(room.roomId, async () => {
      if (this.currentTime() >= challenge.expiresAt) {
        state.challenge = undefined;
        this.sendError(state, 'challenge-expired', room.roomId);
        return;
      }
      let frame: SocketAuthFrame;
      try {
        const verified = await verifyFrame(input.token, challenge.publicKey);
        if (verified.type !== 'socket-auth') {
          throw new TypeError('not a socket auth frame');
        }
        frame = verified;
      } catch {
        this.sendError(state, 'invalid-auth', room.roomId);
        return;
      }
      if (
        frame.roomId !== challenge.roomId ||
        frame.connectionId !== state.connectionId ||
        frame.challengeId !== challenge.challengeId ||
        frame.keyId !== challenge.keyId ||
        frame.role !== challenge.role
      ) {
        this.sendError(state, 'invalid-auth', room.roomId);
        return;
      }
      state.challenge = undefined;
      state.authenticated = true;
      state.connected = true;
      state.lastSeenAt = this.currentTime();
      state.lastHeartbeatAt = state.lastSeenAt;
      room.connectionIds.add(state.connectionId);
      if (challenge.role === 'creator') {
        if (
          room.creatorKeyId !== frame.keyId ||
          room.status === 'ended'
        ) {
          state.authenticated = false;
          this.sendError(state, 'invalid-auth', room.roomId);
          return;
        }
        room.creatorConnectionId = state.connectionId;
        room.accepting = true;
        room.creatorLeaseExpiresAt =
          this.currentTime() + this.creatorLeaseLifetime;
        this.send(state.connection, copyMessage(
          challenge.action === 'open' ? 'room-opened' : 'room-resumed',
          {
            roomId: room.roomId,
            creatorKeyId: room.creatorKeyId,
          },
        ));
        this.sendTurn(state, room);
        return;
      }

      const claim = state.keyId
        ? room.guestClaims.get(state.keyId)
        : undefined;
      if (!claim || claim.status === 'released') {
        state.authenticated = false;
        this.sendError(state, 'reservation-required', room.roomId);
        return;
      }
      claim.connectionId = state.connectionId;
      claim.reconnectUntil = 0;
      this.send(state.connection, copyMessage('guest-connected', {
        roomId: room.roomId,
        guestKeyId: claim.guestKeyId,
        admitted: claim.status === 'active',
        reservationId: claim.reservationId,
      }));
      if (claim.status === 'active' && claim.member) {
        this.send(state.connection, copyMessage('guest-admitted', {
          roomId: room.roomId,
          guestKeyId: claim.guestKeyId,
          member: claim.member,
        }));
      }
      this.sendTurn(state, room);
    });
  }

  private async handleTokenCommand(
    state: SocketState,
    input: SignalInput,
  ): Promise<void> {
    if (!isRecord(input)) {
      this.sendError(state, 'invalid-frame');
      return;
    }
    requireExactKeys(input, ['type', 'token']);
    if (
      (input.type !== 'reserve' &&
        input.type !== 'authorize' &&
        input.type !== 'signal') ||
      typeof input.token !== 'string' ||
      compactBytes(input.token) > maxSignalBytes
    ) {
      this.sendError(state, 'invalid-frame');
      return;
    }
    const token = input.token;
    const roomId =
      state.roomId ??
      tokenRoomId(token);
    if (!roomId) {
      this.sendError(state, 'invalid-frame');
      return;
    }
    const room = this.rooms.get(roomId);
    if (!room) {
      this.sendError(state, 'room-not-found', roomId);
      return;
    }
    if (input.type === 'reserve') {
      await this.reserve(state, room, token);
      return;
    }
    if (input.type === 'authorize') {
      await this.authorize(state, room, token);
      return;
    }
    await this.signalToken(state, room, token);
  }

  private async reserve(
    state: SocketState,
    room: RoomState,
    token: string,
  ): Promise<void> {
    if (room.status === 'ended') {
      this.sendError(state, 'room-ended', room.roomId);
      return;
    }
    if (this.currentTime() >= room.creatorLeaseExpiresAt) {
      this.endRoom(room, 'creator-unreachable');
      return;
    }
    if (
      !room.accepting ||
      room.creatorConnectionId === undefined ||
      !this.sockets.get(room.creatorConnectionId)?.connected
    ) {
      this.sendError(state, 'creator-unavailable', room.roomId);
      return;
    }
    let frame: SeatReservationFrame;
    try {
      const verified = await verifyFrame(token, room.creatorKey);
      if (verified.type !== 'seat-reservation') {
        throw new TypeError('not a reservation');
      }
      frame = verified;
    } catch {
      this.sendError(state, 'invalid-reservation', room.roomId);
      return;
    }
    if (frame.roomId !== room.roomId) {
      this.sendError(state, 'wrong-room', room.roomId);
      return;
    }
    if (
      state.role === 'guest' &&
      (!state.authenticated || state.keyId !== frame.guestKeyId)
    ) {
      this.sendError(state, 'guest-key-mismatch', room.roomId);
      return;
    }
    this.expireClaims(room, this.currentTime());
    const existingInvite = room.inviteClaims.get(frame.inviteId);
    if (existingInvite && existingInvite.guestKeyId !== frame.guestKeyId) {
      this.sendError(state, 'invite-used', room.roomId);
      return;
    }
    const existingKey = room.guestClaims.get(frame.guestKeyId);
    if (existingKey) {
      if (existingKey.status === 'released') {
        this.sendError(state, 'seat-expired', room.roomId);
        return;
      }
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
      return;
    }
    if (this.countSlots(room) >= this.maxGuests) {
      this.sendError(state, 'room-full', room.roomId);
      return;
    }
    const now = this.currentTime();
    const claim: GuestClaim = {
      inviteId: frame.inviteId,
      guestKeyId: frame.guestKeyId,
      reservationId: frame.reservationId,
      reservationToken: token,
      createdAt: now,
      status: 'pending',
      expiresAt: now + this.pendingClaimLifetime,
      reconnectUntil: 0,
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
    for (const connectionId of room.connectionIds) {
      const candidate = this.sockets.get(connectionId);
      if (
        candidate?.role === 'guest' &&
        candidate.keyId === claim.guestKeyId &&
        candidate.connected
      ) {
        this.issueChallenge(candidate, room, 'guest', now, 'join');
      }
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
      state.keyId !== room.creatorKeyId
    ) {
      this.sendError(state, 'creator-auth-required', room.roomId);
      return;
    }
    if (room.status === 'ended') {
      this.sendError(state, 'room-ended', room.roomId);
      return;
    }
    if (this.currentTime() >= room.creatorLeaseExpiresAt) {
      this.endRoom(room, 'creator-unreachable');
      return;
    }
    let frame: MemberFrame;
    try {
      const verified = await verifyFrame(token, room.creatorKey);
      if (verified.type !== 'member') {
        throw new TypeError('not a member authorization');
      }
      frame = verified;
    } catch {
      this.sendError(state, 'invalid-authorization', room.roomId);
      return;
    }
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
    if (claim.status === 'released') {
      this.sendError(state, 'seat-expired', room.roomId);
      return;
    }
    if (claim.status === 'active') {
      if (claim.memberToken !== token) {
        this.sendError(state, 'authorization-conflict', room.roomId);
        return;
      }
    } else {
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
      if (guest?.connected) {
        this.send(guest.connection, copyMessage('guest-admitted', {
          roomId: room.roomId,
          guestKeyId: claim.guestKeyId,
          member: claim.member,
        }));
      }
    }
  }

  private async signalToken(
    state: SocketState,
    room: RoomState,
    token: string,
  ): Promise<void> {
    if (!state.authenticated || state.roomId !== room.roomId || !state.publicKey) {
      this.sendError(state, 'socket-auth-required', room.roomId);
      return;
    }
    if (room.status === 'ended') {
      this.sendError(state, 'room-ended', room.roomId);
      return;
    }
    let frame: SignalFrame | MemberFrame;
    try {
      frame = await verifyFrame(token, state.publicKey);
    } catch {
      this.sendError(state, 'invalid-frame', room.roomId);
      return;
    }
    if (frame.type === 'socket-auth' || frame.type === 'seat-reservation') {
      this.sendError(state, 'unsupported-frame', room.roomId);
      return;
    }
    if (frame.type === 'member') {
      this.sendError(state, 'unsupported-frame', room.roomId);
      return;
    }
    if (frame.type === 'room-end') {
      if (
        state.role !== 'creator' ||
        state.keyId !== room.creatorKeyId ||
        frame.creatorKeyId !== room.creatorKeyId ||
        frame.roomId !== room.roomId
      ) {
        this.sendError(state, 'creator-auth-required', room.roomId);
        return;
      }
      this.endRoom(room, 'creator-ended');
      return;
    }
    if (frame.roomId !== room.roomId) {
      this.sendError(state, 'wrong-room', room.roomId);
      return;
    }
    if (
      (frame.type === 'offer' || frame.type === 'answer') &&
      frame.fromKeyId !== state.keyId
    ) {
      this.sendError(state, 'sender-key-mismatch', room.roomId);
      return;
    }
    if (frame.type === 'join-challenge') {
      if (state.role !== 'creator' || frame.guestKeyId === room.creatorKeyId) {
        this.sendError(state, 'sender-not-authorized', room.roomId);
        return;
      }
      this.forward(room, frame.guestKeyId, token, frame);
      return;
    }
    if (frame.type === 'offer' || frame.type === 'answer') {
      this.forward(room, frame.toKeyId, token, frame);
      return;
    }
    this.sendError(state, 'unsupported-frame', room.roomId);
  }

  private async handleDirectFrame(
    state: SocketState,
    frame: SignalFrame,
  ): Promise<void> {
    try {
      parseSignal(frame);
    } catch {
      this.sendError(state, 'invalid-frame', frame.roomId);
      return;
    }
    if (!state.authenticated || !state.roomId || !state.keyId) {
      this.sendError(state, 'socket-auth-required', frame.roomId);
      return;
    }
    const room = this.rooms.get(frame.roomId);
    if (!room || room.roomId !== state.roomId) {
      this.sendError(state, 'room-not-found', frame.roomId);
      return;
    }
    if (frame.type === 'room-end') {
      if (
        state.role === 'creator' &&
        state.keyId === room.creatorKeyId &&
        frame.creatorKeyId === room.creatorKeyId
      ) {
        this.endRoom(room, 'creator-ended');
      } else {
        this.sendError(state, 'creator-auth-required', room.roomId);
      }
      return;
    }
    if (frame.type === 'socket-auth' || frame.type === 'seat-reservation') {
      this.sendError(state, 'signed-token-required', room.roomId);
      return;
    }
    if (
      (frame.type === 'offer' || frame.type === 'answer') &&
      frame.fromKeyId === state.keyId
    ) {
      this.forward(room, frame.toKeyId, undefined, frame);
      return;
    }
    if (frame.type === 'join-challenge' && state.role === 'creator') {
      this.forward(room, frame.guestKeyId, undefined, frame);
      return;
    }
    this.sendError(state, 'sender-not-authorized', room.roomId);
  }

  private forward(
    room: RoomState,
    recipientKeyId: string,
    token: string | undefined,
    frame: JoinChallengeFrame | OfferFrame | AnswerFrame,
  ): void {
    const message = {
      roomId: room.roomId,
      ...(token ? { token } : {}),
      frame,
    };
    if (recipientKeyId === room.creatorKeyId) {
      const creator = room.creatorConnectionId
        ? this.sockets.get(room.creatorConnectionId)
        : undefined;
      if (creator?.connected) {
        this.send(creator.connection, copyMessage('signal', message));
      }
      return;
    }
    const claim = room.guestClaims.get(recipientKeyId);
    if (!claim || claim.status === 'released') {
      return;
    }
    const target = claim.connectionId
      ? this.sockets.get(claim.connectionId)
      : undefined;
    if (target?.connected) {
      this.send(target.connection, copyMessage('signal', message));
    }
  }

  private heartbeat(
    state: SocketState,
    input: SignalInput,
  ): Promise<void> | void {
    if (!isRecord(input) || input.type !== 'heartbeat') {
      this.sendError(state, 'invalid-frame', state.roomId);
      return;
    }
    requireExactKeys(input, ['type']);
    if (!state.authenticated || !state.roomId) {
      this.sendError(state, 'socket-auth-required');
      return;
    }
    state.lastSeenAt = this.currentTime();
    if (state.role === 'creator') {
      const room = this.rooms.get(state.roomId);
      if (room?.creatorConnectionId === state.connectionId) {
        room.creatorLeaseExpiresAt =
          state.lastSeenAt + this.creatorLeaseLifetime;
      }
    }
    this.send(state.connection, copyMessage('heartbeat-ack', {
      roomId: state.roomId,
      at: state.lastSeenAt,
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
    if (!state.authenticated || !state.roomId || !state.keyId) {
      this.sendError(state, 'socket-auth-required', state.roomId);
      return;
    }
    const room = this.rooms.get(state.roomId);
    if (!room || room.status === 'ended') {
      this.sendError(state, 'room-ended', state.roomId);
      return;
    }
    if (this.currentTime() >= room.creatorLeaseExpiresAt) {
      this.endRoom(room, 'creator-unreachable');
      return;
    }
    if (state.role === 'creator') {
      if (room.creatorConnectionId !== state.connectionId) {
        this.sendError(state, 'creator-auth-required', room.roomId);
        return;
      }
      room.creatorLeaseExpiresAt =
        this.currentTime() + this.creatorLeaseLifetime;
    }
    this.send(state.connection, copyMessage('refresh-ack', {
      roomId: room.roomId,
    }));
    this.sendTurn(state, room);
  }

  private sendTurn(state: SocketState, room: RoomState): void {
    if (!this.turn || !state.keyId) {
      return;
    }
    try {
      const subject = `${room.roomId}.${state.connectionId}.${state.keyId}`;
      this.send(state.connection, copyMessage('turn', {
        roomId: room.roomId,
        servers: issueTurnConfig(this.turn, subject, this.currentTime()),
      }));
    } catch {
      this.sendError(state, 'turn-unavailable', room.roomId);
    }
  }

  private endRoom(room: RoomState, reason: string): void {
    if (room.status === 'ended') {
      return;
    }
    room.status = 'ended';
    room.accepting = false;
    room.creatorConnectionId = undefined;
    for (const connectionId of room.connectionIds) {
      const state = this.sockets.get(connectionId);
      if (state?.connected) {
        state.authenticated = false;
        state.connected = false;
        state.challenge = undefined;
        this.send(state.connection, copyMessage('room-ended', {
          roomId: room.roomId,
          reason,
        }));
        this.close(state, 4002, 'room ended');
        this.sockets.delete(connectionId);
      }
    }
    room.connectionIds.clear();
  }

  private expireClaims(room: RoomState, nowMs: number): void {
    for (const [keyIdValue, claim] of room.guestClaims) {
      if (claim.status === 'pending' && nowMs >= claim.expiresAt) {
        room.guestClaims.delete(keyIdValue);
        room.inviteClaims.delete(claim.inviteId);
        if (claim.connectionId) {
          const state = this.sockets.get(claim.connectionId);
          if (state) {
            this.sendError(state, 'reservation-expired', room.roomId);
          }
        }
        continue;
      }
      if (
        claim.status === 'active' &&
        !claim.connectionId &&
        claim.reconnectUntil > 0 &&
        nowMs >= claim.reconnectUntil
      ) {
        claim.status = 'released';
        claim.reconnectUntil = 0;
        claim.expiresAt = Number.POSITIVE_INFINITY;
      }
    }
  }

  private countSlots(room: RoomState): number {
    let count = 0;
    for (const claim of room.guestClaims.values()) {
      if (claim.status === 'pending' || claim.status === 'active') {
        count += 1;
      }
    }
    return count;
  }

  private enqueueGlobal(task: () => Promise<void> | void): Promise<void> {
    const run = this.globalMutation.then(task, task);
    this.globalMutation = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private enqueueRoom(
    roomId: string,
    task: () => Promise<void> | void,
  ): Promise<void> {
    if (!roomId || !this.rooms.has(roomId)) {
      const state = [...this.sockets.values()].find(
        (candidate) => candidate.roomId === roomId,
      );
      if (state) {
        this.sendError(state, 'room-not-found', roomId);
      }
      return Promise.resolve();
    }
    const room = this.rooms.get(roomId);
    if (!room) {
      return Promise.resolve();
    }
    const run = room.mutation.then(task, task);
    room.mutation = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private sendError(
    state: SocketState,
    type: string,
    roomId?: string,
  ): void {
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

  private close(state: SocketState, code: number, reason: string): void {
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
