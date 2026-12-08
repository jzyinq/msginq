import { describe, expect, it, vi } from 'vitest';

import {
  createIdentity,
  createInvite,
  decodeInvite,
  keyId,
  signFrame,
  verifyFrame,
  type DataFrame,
  type Identity,
} from '@msginq/protocol';
import {
  createRoomSession,
  type RoomSession,
  type SessionDependencies,
} from '../src/room/session';
import {
  type PeerOptions,
  type PeerSession,
} from '../src/rtc/peer';
import {
  type SignalingAdapter,
  type SignalingCommand,
  type SignalingConnection,
  type SignalingMessage,
} from '../src/rtc/signaling';

class FakeConnection implements SignalingConnection {
  public readonly sent: SignalingCommand[] = [];

  private readonly listeners = new Set<(message: SignalingMessage) => void>();

  private readonly closeListeners = new Set<() => void>();

  public constructor(
    public readonly id: string,
    private readonly hub: FakeSignalingHub,
  ) {}

  public async send(command: SignalingCommand): Promise<void> {
    this.sent.push(command);
    await this.hub.route(this, command);
  }

  public subscribe(listener: (message: SignalingMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public onClose(listener: () => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  public close(): void {
    for (const listener of [...this.closeListeners]) listener();
  }

  public emit(message: SignalingMessage): void {
    for (const listener of [...this.listeners]) listener(message);
  }
}

class FakeSignalingHub implements SignalingAdapter {
  public readonly commands: SignalingCommand[] = [];
  public delayAdmission = false;
  public failCreatorTurn = false;
  private delayedAdmission?: () => void;

  public releaseAdmission(): void {
    this.delayedAdmission?.();
    this.delayedAdmission = undefined;
  }

  private readonly connections = new Map<string, FakeConnection>();

  private readonly identities = new Map<string, Identity>();

  private connectionCount = 0;

  private readonly guests = new Map<string, {
    readonly connection: FakeConnection;
    readonly inviteId: string;
    readonly publicKey: JsonWebKey;
    readonly guestKeyId: string;
    admitted?: boolean;
    member?: Record<string, unknown>;
    credential?: string;
  }>();

  private creator?: FakeConnection;

  private creatorIdentity?: Identity;

  private roomId = 'room-1';

  public async connect(): Promise<SignalingConnection> {
    this.connectionCount += 1;
    const id =
      this.connectionCount === 1
        ? 'creator-socket'
        : this.connectionCount === 2
          ? 'guest-socket'
          : `socket-${this.connectionCount}`;
    const connection = new FakeConnection(id, this);
    this.connections.set(id, connection);
    return connection;
  }

  public drop(connectionId: string): void {
    this.connections.get(connectionId)?.close();
  }

  public emit(connectionId: string, message: SignalingMessage): void {
    this.message(connectionId).emit(message);
  }

  public connection(connectionId: string): FakeConnection {
    return this.message(connectionId);
  }

  private message(connectionId: string): FakeConnection {
    const connection = this.connections.get(connectionId);
    if (!connection) throw new Error(`unknown connection ${connectionId}`);
    return connection;
  }

  public async route(
    connection: FakeConnection,
    command: SignalingCommand,
  ): Promise<void> {
    this.commands.push(command);
    switch (command.type) {
      case 'open': {
        this.creator = connection;
        this.creatorIdentity = this.identities.get(connection.id);
        connection.emit({
          type: 'socket-challenge',
          roomId: this.roomId,
          connectionId: connection.id,
          challengeId: 'creator-challenge',
          keyId: String(this.creatorIdentity?.keyId ?? ''),
          role: 'creator',
        });
        if (this.failCreatorTurn) connection.emit({ type: 'turn-unavailable', roomId: this.roomId });
        connection.emit({
          type: 'room-opened',
          roomId: this.roomId,
          creatorKeyId: String(this.creatorIdentity?.keyId ?? ''),
        });
        return;
      }
      case 'resume': {
        this.creator = connection;
        connection.emit({
          type: 'socket-challenge',
          roomId: command.roomId,
          connectionId: connection.id,
          challengeId: 'creator-resume-challenge',
          keyId: String(this.creatorIdentity?.keyId ?? ''),
          role: 'creator',
        });
        connection.emit({
          type: 'room-resumed',
          roomId: command.roomId,
          creatorKeyId: String(this.creatorIdentity?.keyId ?? ''),
        });
        for (const guest of this.guests.values()) {
          guest.connection.emit({
            type: 'guest-connected',
            roomId: command.roomId,
            guestKeyId: guest.guestKeyId,
            admitted: true,
            reservationId: 'reservation-1',
            creatorConnectionId: connection.id,
          });
        }
        return;
      }
      case 'join': {
        const publicKey = command.publicKey as JsonWebKey;
        const guestKeyId = await keyId(publicKey);
        const previous = [...this.guests.values()].find(
          (guest) => guest.guestKeyId === guestKeyId,
        );
        this.guests.set(connection.id, {
          connection,
          inviteId: String(command.inviteId),
          publicKey,
          guestKeyId,
          admitted: previous?.admitted,
          member: previous?.member,
          credential: previous?.credential,
        });
        if (previous?.admitted) {
          connection.emit({
            type: 'socket-challenge',
            roomId: this.roomId,
            connectionId: connection.id,
            challengeId: 'guest-reconnect-challenge',
            keyId: guestKeyId,
            role: 'guest',
            reservationId: 'reservation-1',
          });
          return;
        }
        connection.emit({
          type: 'reservation-required',
          roomId: this.roomId,
        });
        this.creator?.emit({
          type: 'guest-introduction',
          roomId: this.roomId,
          inviteId: String(command.inviteId),
          guestKeyId,
          connectionId: connection.id,
          publicKey,
        });
        return;
      }
      case 'challenge': {
        const guest = this.guests.get(String(command.connectionId));
        guest?.connection.emit({
          type: 'join-challenge',
          roomId: this.roomId,
          connectionId: guest.connection.id,
          token: command.token,
        });
        return;
      }
      case 'proof': {
        this.creator?.emit({
          type: 'join-proof',
          roomId: this.roomId,
          inviteId: this.guests.get(connection.id)?.inviteId,
          guestKeyId: this.guests.get(connection.id)?.guestKeyId,
          connectionId: connection.id,
          token: command.token,
        });
        return;
      }
      case 'reserve': {
        const guest = this.guests.get(String(command.connectionId));
        if (!guest || !this.creatorIdentity) return;
        const reservation = await verifyFrame(
          String(command.token),
          this.creatorIdentity.publicKey,
        );
        if (reservation.type !== 'seat-reservation') return;
        guest.connection.emit({
          type: 'socket-challenge',
          roomId: this.roomId,
          connectionId: guest.connection.id,
          challengeId: 'guest-challenge',
          keyId: guest.guestKeyId,
          role: 'guest',
          reservationId: reservation.reservationId,
        });
        return;
      }
      case 'authenticate': {
        const guest = this.guests.get(connection.id);
        const creator = this.creator;
        if (!guest || !creator) return;
        connection.emit({
          type: 'guest-connected',
          roomId: this.roomId,
          guestKeyId: guest.guestKeyId,
          admitted: false,
          reservationId: 'reservation-1',
          creatorConnectionId: creator.id,
        });
        if (guest.admitted && guest.member && guest.credential) {
          connection.emit({
            type: 'guest-admitted',
            roomId: this.roomId,
            guestKeyId: guest.guestKeyId,
            member: guest.member,
            credential: guest.credential,
          });
        }
        creator.emit({
          type: 'guest-authenticated',
          roomId: this.roomId,
          guestKeyId: guest.guestKeyId,
          connectionId: connection.id,
          reservationId: 'reservation-1',
          publicKey: guest.publicKey,
        });
        return;
      }
      case 'authorize': {
        if (!this.creatorIdentity) return;
        const member = await verifyFrame(
          String(command.token),
          this.creatorIdentity.publicKey,
        );
        if (member.type !== 'member') return;
        const guest = [...this.guests.values()].find(
          (candidate) => candidate.guestKeyId === member.guestKeyId,
        );
        if (!guest) return;
        guest.admitted = true;
        guest.member = { ...member };
        guest.credential = String(command.token);
        const deliver = (): void => guest.connection.emit({
          type: 'guest-admitted',
          roomId: this.roomId,
          guestKeyId: member.guestKeyId,
          member,
          credential: command.token,
        });
        if (this.delayAdmission) this.delayedAdmission = deliver;
        else deliver();
        return;
      }
      case 'signal':
      case 'heartbeat':
      case 'refresh':
        return;
      case 'leave':
        this.creator?.emit({
          type: 'guest-left',
          roomId: this.roomId,
          guestKeyId: this.guests.get(connection.id)?.guestKeyId,
          connectionId: connection.id,
        });
        return;
      default:
        return;
    }
  }

  public notifyGuestReconnected(): void {
    const guest = [...this.guests.values()][0];
    if (!guest || !this.creator) return;
    this.creator.emit({
      type: 'guest-authenticated',
      roomId: this.roomId,
      guestKeyId: guest.guestKeyId,
      connectionId: 'guest-reconnected',
      reservationId: 'reservation-1',
      publicKey: guest.publicKey,
    });
  }

  public notifyGuestAuthenticated(connectionId: string): void {
    const guest = [...this.guests.values()][0];
    if (!guest || !this.creator) throw new Error('missing guest');
    this.creator.emit({
      type: 'guest-authenticated',
      roomId: this.roomId,
      guestKeyId: guest.guestKeyId,
      connectionId,
      reservationId: 'reservation-1',
      publicKey: guest.publicKey,
    });
  }

  public notifyCreatorReconnected(connectionId: string): void {
    const guest = [...this.guests.values()][0];
    if (!guest) throw new Error('missing guest');
    guest.connection.emit({
      type: 'guest-connected', roomId: this.roomId, guestKeyId: guest.guestKeyId,
      admitted: true, reservationId: 'reservation-1', creatorConnectionId: connectionId,
    });
  }

  public bindIdentity(connectionId: string, identity: Identity): void {
    this.identities.set(connectionId, identity);
  }
}

class FakePeer implements PeerSession {
  public readonly memberId: string;

  public readonly attemptId = 'fake-attempt';

  public ready = false;

  public relayVerified = true;

  public authenticated = true;

  private remote?: FakePeer;

  public constructor(
    public readonly options: PeerOptions,
    public readonly network: FakePeerNetwork,
  ) {
    this.memberId = options.memberId;
  }

  public connect(remote: FakePeer): void {
    this.remote = remote;
  }

  public activate(): void {
    if (this.ready) return;
    this.ready = true;
    queueMicrotask(() => this.options.onReadyChange?.(true));
  }

  public async acceptSignal(): Promise<void> {}

  public async promoteGuest(_credential: string): Promise<void> {}

  public send(frame: Parameters<NonNullable<PeerOptions['onFrame']>>[0]): boolean {
    if (!this.ready) return false;
    if (frame.type === 'chat-message' && this.network.blockChat) return false;
    this.network.sentFrames.push(frame);
    if (frame.type === 'receipt' && this.network.suppressReceipts) return true;
    if (frame.type === 'audience-assignment' && this.network.suppressAudienceAssignments) return true;
    if (
      this.network.suppressLivenessResponses &&
      frame.type === 'liveness-challenge'
    ) {
      return true;
    }
    this.remote?.options.onFrame?.(
      frame.type === 'welcome' && this.network.overrideWelcome
        ? this.network.overrideWelcome
        : frame,
    );
    return true;
  }

  public close(): void {
    if (!this.ready) return;
    this.ready = false;
    this.options.onReadyChange?.(false);
    if (this.remote?.ready) {
      this.remote.ready = false;
      this.remote.options.onReadyChange?.(false);
    }
  }

  public receive(frame: Parameters<NonNullable<PeerOptions['onFrame']>>[0]): void {
    this.options.onFrame?.(frame);
  }
}

class FakePeerNetwork {
  public suppressReceipts = false;
  public suppressAudienceAssignments = false;
  public blockChat = false;
  public suppressLivenessResponses = false;
  public suppressPairing = false;
  public overrideWelcome?: DataFrame;

  public readonly sentFrames: DataFrame[] = [];

  private readonly peers: FakePeer[] = [];

  public optionsFor(remoteKeyId: string): PeerOptions | undefined {
    return this.peers.find((peer) => peer.options.remoteKeyId === remoteKeyId)?.options;
  }

  public provisionalPeers(): FakePeer[] {
    return this.peers.filter((peer) => peer.options.pendingGuestReservation !== undefined);
  }

  public create = (options: PeerOptions): PeerSession => {
    const peer = new FakePeer(options, this);
    for (const existing of this.peers) {
      if (
        !this.suppressPairing &&
        existing.options.localKeyId === options.remoteKeyId &&
        existing.options.remoteKeyId === options.localKeyId
      ) {
        existing.connect(peer);
        peer.connect(existing);
        peer.activate();
        existing.activate();
      }
    }
    this.peers.push(peer);
    return peer;
  };

  public dropPair(): void {
    this.peers.at(0)?.close();
  }

  public guestPeers(): FakePeer[] {
    return this.peers.filter((peer) => peer.options.localRole === 'guest');
  }

  public creatorPeers(): FakePeer[] {
    return this.peers.filter((peer) => peer.options.localRole === 'creator');
  }

  public deliverToGuest(frame: DataFrame): void {
    this.peers.find((peer) => peer.options.localRole === 'guest')?.receive(frame);
  }
}

function dependencies(
  identity: Identity,
  signaling: SignalingAdapter,
  peers: FakePeerNetwork,
  now: () => number,
  provisionalPeerTimeoutMs?: number,
  reconnectWindowMs = 3_000,
): SessionDependencies {
  return {
    identity,
    signaling,
    createPeer: peers.create,
    iceServers: [{ urls: 'turn:relay.example.test', username: 'test', credential: 'test' }],
    now,
    openingMessage: 'Opening',
    livenessIntervalMs: 1_000,
    livenessTimeoutMs: 3_000,
    reconnectWindowMs,
    provisionalPeerTimeoutMs,
  };
}

async function connectedRoom(reconnectWindowMs = 3_000): Promise<{
  creator: RoomSession;
  guest: RoomSession;
  hub: FakeSignalingHub;
  peers: FakePeerNetwork;
  now: { value: number };
  creatorIdentity: Identity;
}> {
  const creatorIdentity = await createIdentity();
  const guestIdentity = await createIdentity();
  const hub = new FakeSignalingHub();
  const peers = new FakePeerNetwork();
  const now = { value: 1_000 };
  hub.bindIdentity('creator-socket', creatorIdentity);
  const creator = createRoomSession(
    dependencies(creatorIdentity, hub, peers, () => now.value, undefined, reconnectWindowMs),
  );
  await creator.enter(null);
  const inviteLink = creator.invite();
  const invite = await decodeInvite(new URL(inviteLink.url).hash);
  if (!invite) throw new Error('invite did not decode');
  const guest = createRoomSession(
    dependencies(guestIdentity, hub, peers, () => now.value, undefined, reconnectWindowMs),
  );
  hub.bindIdentity('guest-socket', guestIdentity);
  await guest.enter(invite);
  await vi.waitFor(() => {
    expect(creator.view().state).toBe('connected');
    expect(guest.view().state).toBe('connected');
  });
  const creatorMember = creator.view().people.find(
    (person) => person.role === 'creator',
  );
  expect(guest.view().transcript).toMatchObject([{
    authorId: creatorMember?.memberId,
    text: 'Opening',
  }]);
  const openingId = `opening:${creatorMember?.memberId}`;
  expect(creator.view().transcript.find((entry) => entry.id === openingId)?.receipts)
    .toMatchObject({ total: 1, delivered: 1, waiting: false });
  guest.markViewed(openingId, creatorMember!.memberId);
  expect(creator.view().transcript.find((entry) => entry.id === openingId)?.receipts)
    .toMatchObject({ total: 1, delivered: 1, viewed: 1 });
  return { creator, guest, hub, peers, now, creatorIdentity };
}

describe('creator-controlled room sessions', () => {
  it('clears creator room material on leave before a new entry', async () => {
    const identity = await createIdentity();
    const hub = new FakeSignalingHub();
    hub.bindIdentity('creator-socket', identity);
    hub.bindIdentity('guest-socket', identity);
    const session = createRoomSession({
      ...dependencies(identity, hub, new FakePeerNetwork(), () => 1000),
      createIdentity: async () => identity,
      openingMessage: 'private opener',
    });
    await session.enter(null);
    session.invite();
    expect(session.view().transcript[0]?.text).toBe('private opener');
    await session.leave();
    expect(session.view()).toMatchObject({ state: 'ended', transcript: [], people: [] });
    expect(() => session.invite()).toThrow();
    await session.enter(null);
    expect(session.view().transcript).toEqual([]);
    await session.leave();
  });
  it('keeps one shared link until the creator replaces it', async () => {
    const identity = await createIdentity();
    const hub = new FakeSignalingHub();
    hub.bindIdentity('creator-socket', identity);
    const session = createRoomSession(dependencies(identity, hub, new FakePeerNetwork(), () => 1000));
    await session.enter(null);
    const first = session.invite().url;
    expect(session.invite().url).toBe(first);
    const second = session.replaceInvite().url;
    expect(second).not.toBe(first);
    expect(session.invite().url).toBe(second);
    await session.leave();
  });
  it('collects messages written before anyone joins into the opening message', async () => {
    const creatorIdentity = await createIdentity();
    const guestIdentity = await createIdentity();
    const hub = new FakeSignalingHub();
    const peers = new FakePeerNetwork();
    hub.bindIdentity('creator-socket', creatorIdentity);
    const creator = createRoomSession({
      ...dependencies(creatorIdentity, hub, peers, () => 1000), openingMessage: undefined,
    });
    await creator.enter(null);
    expect(creator.view()).toMatchObject({ state: 'waiting', composerAvailable: true, selfId: creatorIdentity.keyId });
    await creator.send('first');
    await creator.send('second');
    expect(creator.view().transcript).toMatchObject([{ kind: 'opening', text: 'first\nsecond' }]);
    await expect(creator.send('x'.repeat(8190))).rejects.toThrow('invalid-text');
    const invite = await decodeInvite(new URL(creator.invite().url).hash);
    const guest = createRoomSession(dependencies(guestIdentity, hub, peers, () => 1000));
    hub.bindIdentity('guest-socket', guestIdentity);
    await guest.enter(invite);
    await vi.waitFor(() => expect(guest.view().transcript).toMatchObject([{ text: 'first\nsecond' }]));
    await creator.send('third');
    expect(creator.view().transcript.map((entry) => entry.text)).toEqual(['first\nsecond', 'third']);
    expect(guest.view().people.find((person) => person.memberId === guest.view().selfId)?.alias).toMatch(/^[A-Z][a-z]+$/);
    guest.abandon();
    expect(hub.commands.some((command) => command.type === 'leave')).toBe(true);
    await guest.leave();
    await creator.leave();
  });
  it('keeps the room open when signaling refuses someone else', async () => {
    const { creator, guest, hub } = await connectedRoom();
    for (const type of ['room-full', 'connection-limit', 'invite-used', 'guest-key-used', 'seat-expired']) {
      hub.emit('creator-socket', { type, roomId: 'room-1' });
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(creator.view().state).toBe('connected');
    await creator.leave();
    await guest.leave();
  });
  it('rejects invalid opener before connecting, and clears it on leave', async () => {
    const identity = await createIdentity();
    const hub = new FakeSignalingHub();
    hub.bindIdentity('creator-socket', identity);
    const connect = vi.spyOn(hub, 'connect');
    const session = createRoomSession({
      ...dependencies(identity, hub, new FakePeerNetwork(), () => 1000),
      createIdentity: async () => identity,
      openingMessage: 'invalid\r',
    });
    await expect(session.enter(null)).rejects.toThrow(/opening message/i);
    expect(connect).not.toHaveBeenCalled();
    expect(session.view().state).toBe('idle');
    await session.leave();
    await session.enter(null);
    expect(session.view().transcript).toEqual([]);
    await session.leave();
  });
  it('keeps an initial TURN failure visible when room-opened follows it', async () => {
    const identity = await createIdentity();
    const hub = new FakeSignalingHub();
    hub.failCreatorTurn = true;
    hub.bindIdentity('creator-socket', identity);
    const session = createRoomSession({ ...dependencies(identity, hub, new FakePeerNetwork(), () => 1000), iceServers: [] });
    await session.enter(null);
    expect(session.view()).toMatchObject({ state: 'error', error: 'turn-unavailable' });
    await session.leave();
  });

  it('invalidates an overflowing socket queue and refuses a late grant', async () => {
    const identity = await createIdentity();
    const hub = new FakeSignalingHub();
    const peers = new FakePeerNetwork();
    hub.bindIdentity('creator-socket', identity);
    const session = createRoomSession({ ...dependencies(identity, hub, peers, () => 1000), iceServers: [] });
    await session.enter(null);
    for (let i = 0; i < 33; i++) hub.emit('creator-socket', { type: 'signal', roomId: 'room-1' });
    expect(session.view()).toMatchObject({ state: 'error', error: 'turn-unavailable' });
    hub.emit('creator-socket', { type: 'turn', roomId: 'room-1', servers: [{ urls: 'turn:relay.example.test' }] });
    expect(peers.creatorPeers()).toHaveLength(0);
    expect(session.view().state).toBe('error');
    await session.leave();
  });

  it('rejects an invalid initial grant without falling back to direct ICE', async () => {
    const identity = await createIdentity();
    const hub = new FakeSignalingHub();
    const peers = new FakePeerNetwork();
    hub.bindIdentity('creator-socket', identity);
    const session = createRoomSession({ ...dependencies(identity, hub, peers, () => 1000), iceServers: [] });
    await session.enter(null);
    hub.emit('creator-socket', { type: 'turn', roomId: 'room-1', servers: [{ urls: 'stun:example.test' }] });
    expect(session.view()).toMatchObject({ state: 'error', error: 'turn-unavailable' });
    expect(peers.creatorPeers()).toHaveLength(0);
    await session.leave();
  });

  it('rejects an initial TURN grant with an invalid validity duration', async () => {
    const identity = await createIdentity();
    const hub = new FakeSignalingHub();
    const peers = new FakePeerNetwork();
    hub.bindIdentity('creator-socket', identity);
    const session = createRoomSession({ ...dependencies(identity, hub, peers, () => 1000), iceServers: [] });
    await session.enter(null);
    hub.emit('creator-socket', {
      type: 'turn', roomId: 'room-1',
      servers: [{ urls: 'turn:relay.example.test' }],
      validForMs: 600_001,
    });
    expect(session.view()).toMatchObject({ state: 'error', error: 'turn-unavailable' });
    expect(peers.creatorPeers()).toHaveLength(0);
    await session.leave();
  });

  it('keeps established channels live on a TURN failure', async () => {
    const { creator, guest, hub, peers } = await connectedRoom();
    hub.emit('creator-socket', { type: 'turn-unavailable', roomId: 'room-1' });
    expect(creator.view().state).toBe('connected');
    expect(guest.view().state).toBe('connected');
    expect(peers.creatorPeers()[0].ready).toBe(true);
    await creator.leave();
    await guest.leave();
  });

  it('requests a replacement TURN grant before expiry and keeps chat on refresh failure', async () => {
    vi.useFakeTimers();
    try {
      const { creator, hub } = await connectedRoom();
      const socket = hub.connection('creator-socket');
      socket.emit({ type: 'turn', roomId: 'room-1', servers: [{ urls: 'turn:relay.example.test' }], validForMs: 100_000 });
      await vi.advanceTimersByTimeAsync(54_999);
      expect(socket.sent.some((command) => command.type === 'refresh')).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(socket.sent.some((command) => command.type === 'refresh')).toBe(true);
      socket.emit({ type: 'turn-unavailable', roomId: 'room-1' });
      expect(creator.view().state).toBe('connected');
      expect(creator.view().composerAvailable).toBe(true);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(socket.sent.filter((command) => command.type === 'refresh')).toHaveLength(2);
      await creator.leave();
    } finally {
      vi.useRealTimers();
    }
  });

  it('rotates signaling once for changed relay credentials without losing room data', async () => {
    vi.useFakeTimers();
    try {
      const { creator, guest, hub, peers } = await connectedRoom();
      const socket = hub.connection('creator-socket');
      const grant = (credential: string) => ({
        type: 'turn', roomId: 'room-1',
        servers: [{ urls: 'turn:relay.example.test', username: 'test', credential }],
        validForMs: 100_000,
      });
      socket.emit(grant('old'));
      socket.emit(grant('old'));
      expect(hub.commands.filter((command) => command.type === 'resume')).toHaveLength(0);
      const transcript = creator.view().transcript;
      socket.emit(grant('new'));
      await vi.waitFor(() => expect(hub.commands.filter((command) => command.type === 'resume')).toHaveLength(1));
      hub.emit('socket-3', grant('new'));
      await vi.advanceTimersByTimeAsync(1);
      expect(hub.commands.filter((command) => command.type === 'resume')).toHaveLength(1);
      expect(creator.view().transcript).toEqual(transcript);
      expect(peers.creatorPeers()[0].ready).toBe(true);
      await creator.leave();
      await guest.leave();
    } finally {
      vi.useRealTimers();
    }
  });

  it('rotates again for a later changed grant on the replacement signaling socket', async () => {
    vi.useFakeTimers();
    try {
      const { creator, guest, hub } = await connectedRoom();
      const grant = (credential: string) => ({
        type: 'turn', roomId: 'room-1',
        servers: [{ urls: 'turn:relay.example.test', username: 'test', credential }],
        validForMs: 100_000,
      });
      hub.emit('creator-socket', grant('first'));
      hub.emit('creator-socket', grant('second'));
      await vi.waitFor(() => expect(hub.commands.filter((command) => command.type === 'resume')).toHaveLength(1));
      hub.emit('socket-3', grant('second'));
      await vi.advanceTimersByTimeAsync(1);
      expect(hub.commands.filter((command) => command.type === 'resume')).toHaveLength(1);
      hub.emit('socket-3', grant('third'));
      await vi.waitFor(() => expect(hub.commands.filter((command) => command.type === 'resume')).toHaveLength(2));
      hub.emit('socket-4', grant('third'));
      await vi.advanceTimersByTimeAsync(1);
      expect(hub.commands.filter((command) => command.type === 'resume')).toHaveLength(2);
      await creator.leave();
      await guest.leave();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([0, -1, 1.5, 600_001, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid TURN grant validity %s without replacing a healthy grant',
    async (validForMs) => {
      const { creator, guest, hub, peers } = await connectedRoom();
      const socket = hub.connection('creator-socket');
      const resumeCount = hub.commands.filter((command) => command.type === 'resume').length;
      socket.emit({
        type: 'turn', roomId: 'room-1',
        servers: [{ urls: 'turn:relay.example.test', username: 'test', credential: 'replacement' }],
        validForMs,
      });
      expect(creator.view().state).toBe('connected');
      expect(peers.creatorPeers()[0].ready).toBe(true);
      expect(hub.commands.filter((command) => command.type === 'resume')).toHaveLength(resumeCount);
      await creator.leave();
      await guest.leave();
    },
  );
  it('waits for each delayed TURN grant before creating peers and admits once', async () => {
    const creatorIdentity = await createIdentity();
    const guestIdentity = await createIdentity();
    const hub = new FakeSignalingHub();
    const peers = new FakePeerNetwork();
    hub.bindIdentity('creator-socket', creatorIdentity);
    hub.bindIdentity('guest-socket', guestIdentity);
    const creator = createRoomSession({ ...dependencies(creatorIdentity, hub, peers, () => 1000), iceServers: [] });
    await creator.enter(null);
    const invite = await decodeInvite(new URL(creator.invite().url).hash);
    if (!invite) throw new Error('invite did not decode');
    const guest = createRoomSession({ ...dependencies(guestIdentity, hub, peers, () => 1000), iceServers: [] });
    const entering = guest.enter(invite);
    await vi.waitFor(() => expect(hub.commands.filter((command) => command.type === 'authenticate')).toHaveLength(2));
    expect(peers.creatorPeers()).toHaveLength(0);
    expect(peers.guestPeers()).toHaveLength(0);
    const grant = { type: 'turn', roomId: 'room-1', servers: [{ urls: 'turn:relay.example.test', username: 'test', credential: 'test' }] };
    hub.emit('guest-socket', grant);
    await vi.waitFor(() => expect(peers.guestPeers()).toHaveLength(1));
    expect(peers.creatorPeers()).toHaveLength(0);
    hub.emit('creator-socket', grant);
    await entering;
    await vi.waitFor(() => {
      expect(creator.view().state).toBe('connected');
      expect(guest.view().state).toBe('connected');
    });
    expect(peers.creatorPeers()).toHaveLength(1);
    expect(peers.guestPeers()).toHaveLength(1);
    await creator.leave();
    await guest.leave();
  });

  it('does not negotiate a deferred guest authentication after that connection leaves', async () => {
    const owner = await createIdentity();
    const visitor = await createIdentity();
    const hub = new FakeSignalingHub();
    const peers = new FakePeerNetwork();
    hub.bindIdentity('creator-socket', owner);
    hub.bindIdentity('guest-socket', visitor);
    const creator = createRoomSession({ ...dependencies(owner, hub, peers, () => 1000), iceServers: [] });
    await creator.enter(null);
    const invite = await decodeInvite(new URL(creator.invite().url).hash);
    if (!invite) throw new Error('invite did not decode');
    const guest = createRoomSession({ ...dependencies(visitor, hub, peers, () => 1000), iceServers: [] });
    const entering = guest.enter(invite);
    await vi.waitFor(() => expect(hub.commands.filter((command) => command.type === 'authenticate')).toHaveLength(2));
    hub.emit('creator-socket', { type: 'guest-left', roomId: 'room-1', guestKeyId: visitor.keyId, connectionId: 'guest-socket' });
    hub.emit('creator-socket', { type: 'turn', roomId: 'room-1', servers: [{ urls: 'turn:relay.example.test' }] });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(peers.creatorPeers()).toHaveLength(0);
    await creator.leave();
    await guest.leave();
    await entering;
  });
  it('publishes the entry state to existing subscribers before asynchronous work', async () => {
    const identity = await createIdentity();
    const invite = createInvite('room-1', identity.publicKey);
    for (const [credential, expected] of [[null, 'creating'], [invite, 'joining']] as const) {
      const session = createRoomSession({ createIdentity: () => new Promise(() => {}), signaling: new FakeSignalingHub() });
      const states: string[] = [];
      session.subscribe((view) => states.push(view.state));
      const entering = session.enter(credential);
      expect(states).toEqual(['idle', expected]);
      await session.leave();
      await entering;
    }
  });

  it('does not end an admitted room on an unsigned signaling notice', async () => {
    const { creator, guest, hub } = await connectedRoom();
    hub.emit('guest-socket', { type: 'room-ended' });
    expect(guest.view().state).toBe('connected');
    expect(creator.view().state).toBe('connected');
    await creator.leave();
    await guest.leave();
  });

  it('broadcasts throttled typing only over authenticated data peers and expires remote indicators', async () => {
    vi.useFakeTimers();
    try {
      const { creator, guest, hub, peers } = await connectedRoom();
      const guestPeer = peers.optionsFor(guest.view().people.find((p) => p.role === 'creator')!.keyId);
      expect(guest.view().typingMembers).toEqual([]);
      guest.setTyping(true);
      guest.setTyping(true);
      expect(guestPeer).toBeDefined();
      expect(peers.sentFrames.filter((frame) => frame.type === 'typing')).toHaveLength(1);
      expect(hub.commands.some((command) => JSON.stringify(command).includes('typing'))).toBe(false);
      expect(creator.view().typingMembers).toHaveLength(1);
      expect(creator.view().people.find((person) => person.role === 'guest')?.typing).toBe(true);
      guest.setTyping(false);
      guest.setTyping(false);
      expect(peers.sentFrames.filter((frame) => frame.type === 'typing' && !frame.typing)).toHaveLength(1);
      vi.advanceTimersByTime(3_000);
      expect(creator.view().typingMembers).toEqual([]);
      expect(creator.view().people.find((person) => person.role === 'guest')?.typing).toBe(false);
      await creator.leave();
      await guest.leave();
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears local typing after an accepted send', async () => {
    vi.useFakeTimers();
    try {
      const { creator, guest } = await connectedRoom();
      guest.setTyping(true);
      await guest.send('Sent');
      expect(guest.view().people.find((person) => person.role === 'guest')?.typing).toBe(false);
      expect(creator.view().typingMembers).toEqual([]);
      await creator.leave();
      await guest.leave();
    } finally {
      vi.useRealTimers();
    }
  });

  it('marks a definitively departed recipient not-delivered', async () => {
    const { creator, guest, peers } = await connectedRoom();
    vi.useFakeTimers();
    try {
      peers.suppressReceipts = true;
      await creator.send('Recipient leaves');
      await guest.leave();
      expect(creator.view().transcript.find((entry) => entry.text === 'Recipient leaves')
        ?.receipts?.recipients[0].status).toBe('not-delivered');
    } finally {
      vi.useRealTimers();
      await creator.leave();
      await guest.leave();
    }
  });

  it('releases outgoing queue capacity immediately when its recipient leaves', async () => {
    const { creator, guest, peers } = await connectedRoom();
    vi.useFakeTimers();
    try {
      peers.suppressReceipts = true;
      for (let i = 0; i < 100; i++) await creator.send(`Queued ${i}`);
      await expect(creator.send('Overflow')).rejects.toThrow('send-queue-full');
      await guest.leave();
      await expect(creator.send('After departure')).rejects.toThrow('inactive-room');
    } finally {
      vi.useRealTimers();
      await creator.leave();
      await guest.leave();
    }
  });

  it('retries an unacknowledged message without duplicate transcript entries', async () => {
    const { creator, guest, peers } = await connectedRoom();
    vi.useFakeTimers();
    try {
      peers.suppressReceipts = true;
      await guest.send('Retry me');
      expect(creator.view().transcript.filter((entry) => entry.text === 'Retry me')).toHaveLength(1);
      peers.suppressReceipts = false;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(creator.view().transcript.filter((entry) => entry.text === 'Retry me')).toHaveLength(1);
      expect(guest.view().transcript.at(-1)?.receipts?.delivered).toBe(1);
    } finally {
      vi.useRealTimers();
      await creator.leave();
      await guest.leave();
    }
  });

  it('expires an outgoing retry at recipient reconnect lease expiry', async () => {
    vi.useFakeTimers();
    try {
      const { creator, guest, peers, now } = await connectedRoom(2_000);
      peers.suppressReceipts = true;
      await creator.send('Lease-bound retry');
      peers.dropPair();
      now.value += 2_000;
      await vi.advanceTimersByTimeAsync(2_000);
      expect(creator.view().transcript.find((entry) => entry.text === 'Lease-bound retry')
        ?.receipts?.recipients[0].status).toBe('not-delivered');
      const atExpiry = peers.sentFrames.filter((frame) =>
        frame.type === 'chat-message' && frame.text === 'Lease-bound retry').length;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(peers.sentFrames.filter((frame) =>
        frame.type === 'chat-message' && frame.text === 'Lease-bound retry').length).toBe(atExpiry);
      await expect(creator.send('Queue released')).rejects.toThrow('inactive-room');
      await creator.leave();
      await guest.leave();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps trying to deliver until the recipient confirms', async () => {
    const { creator, guest, peers } = await connectedRoom();
    vi.useFakeTimers();
    try {
      const status = () => guest.view().transcript.find((entry) => entry.text === 'Eventually')
        ?.receipts?.recipients[0].status;
      peers.blockChat = true;
      await guest.send('Eventually');
      await vi.advanceTimersByTimeAsync(120_000);
      expect(status()).toBe('pending');
      expect(guest.diagnostics().waitingMessages).toBe(1);
      peers.blockChat = false;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(status()).toBe('delivered');
      expect(creator.view().transcript.filter((entry) => entry.text === 'Eventually')).toHaveLength(1);
      expect(guest.diagnostics().waitingMessages).toBe(0);
    } finally {
      vi.useRealTimers();
      await creator.leave();
      await guest.leave();
    }
  });

  it('respects backpressure and caps unresolved sends before transcript insertion', async () => {
    const { creator, guest, peers } = await connectedRoom();
    vi.useFakeTimers();
    try {
      peers.blockChat = true;
      for (let i = 0; i < 100; i++) await guest.send(`Message ${i}`);
      const count = guest.view().transcript.length;
      await expect(guest.send('Overflow')).rejects.toThrow('send-queue-full');
      expect(guest.view().transcript).toHaveLength(count);
      expect(creator.view().transcript.some((entry) => entry.text === 'Message 0')).toBe(false);
      peers.blockChat = false;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(creator.view().transcript.filter((entry) => entry.text === 'Message 0')).toHaveLength(1);
      expect(guest.view().transcript.find((entry) => entry.text === 'Message 0')?.receipts?.delivered).toBe(1);
    } finally {
      vi.useRealTimers();
      await creator.leave();
      await guest.leave();
    }
  });
  it('tracks delivered separately from viewed and acknowledges a viewed message', async () => {
    const { creator, guest } = await connectedRoom();
    await guest.send('Receipt check');
    const sent = guest.view().transcript.at(-1)!;
    expect(sent.receipts).toMatchObject({ total: 1, delivered: 1, viewed: 0 });
    const received = creator.view().transcript.at(-1)!;
    expect(guest.view().transcript.at(-1)?.receipts).toMatchObject({
      delivered: 1, viewed: 0,
    });
    creator.markViewed(received.id, received.authorId);
    expect(guest.view().transcript.at(-1)?.receipts).toMatchObject({
      delivered: 1, viewed: 1,
    });
    await creator.leave();
    await guest.leave();
  });

  it('rejects foreign receipts and re-acknowledges duplicate messages without inserting them', async () => {
    const { creator, guest, peers } = await connectedRoom();
    await guest.send('Once');
    const chat = peers.sentFrames.find((frame) => frame.type === 'chat-message')!;
    if (chat.type !== 'chat-message') throw new Error('missing chat');
    const creatorPeer = peers.creatorPeers().find((peer) => peer.ready)!;
    const count = creator.view().transcript.length;
    creatorPeer.receive({ v: 1, type: 'receipt', roomId: chat.roomId,
      messageId: chat.messageId, authorMemberId: 'foreign', status: 'viewed' });
    expect(guest.view().transcript.at(-1)?.receipts?.viewed).toBe(0);
    creator.markViewed(chat.messageId, creator.view().transcript.at(-1)!.authorId);
    const receiptsBeforeDuplicate = peers.sentFrames.filter((frame) =>
      frame.type === 'receipt' && frame.messageId === chat.messageId).length;
    creatorPeer.receive(chat);
    expect(creator.view().transcript).toHaveLength(count);
    expect(peers.sentFrames.filter((frame) => frame.type === 'receipt' &&
      frame.messageId === chat.messageId)).toHaveLength(receiptsBeforeDuplicate + 1);
    expect(peers.sentFrames.filter((frame) => frame.type === 'receipt' &&
      frame.messageId === chat.messageId).at(-1)).toMatchObject({
      authorMemberId: guest.view().people.find((person) => person.role === 'guest')?.memberId,
      status: 'viewed',
    });
    expect(guest.view().transcript.at(-1)?.receipts?.viewed).toBe(1);
    await creator.leave();
    await guest.leave();
  });

  it('puts a late message where it belongs in the conversation', async () => {
    const { creator, guest, peers } = await connectedRoom();
    const creatorPeer = peers.creatorPeers().find((peer) => peer.ready)!;
    const toMemberId = creator.view().people.find((person) => person.role === 'creator')!.memberId;
    const before = creator.view().transcript.length;
    for (const order of [1, 4, 2, 3, 5]) {
      creatorPeer.receive({ v: 1, type: 'chat-message', roomId: creatorPeer.options.roomId,
        messageId: `message-${order}`, toMemberId, order, text: `${order}` });
    }
    const received = creator.view().transcript.slice(before);
    expect(received.map((entry) => entry.text)).toEqual(['1', '2', '3', '4', '5']);
    expect(received.filter((entry) => entry.late).map((entry) => entry.text)).toEqual(['2', '3']);
    await creator.leave();
    await guest.leave();
  });

  it('ends a guest’s room at once after sleeping past the reconnect window', async () => {
    vi.useFakeTimers();
    try {
      const { creator, guest, now } = await connectedRoom(180_000);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(guest.view().state).toBe('connected');
      now.value += 180_000;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(guest.view()).toMatchObject({ state: 'ended', error: 'connection-lost' });
      await creator.leave();
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects invalid chat controls before sending or transcript insertion', async () => {
    const { guest, peers } = await connectedRoom();
    const sent = peers.sentFrames.length;
    const transcript = guest.view().transcript.length;
    await expect(guest.send('bad\u0001text')).rejects.toThrow('invalid-text');
    expect(peers.sentFrames).toHaveLength(sent);
    expect(guest.view().transcript).toHaveLength(transcript);
    await guest.leave();
  });

  it('does not acknowledge distinct messages after the bounded dedup set fills', async () => {
    const { creator, guest, peers } = await connectedRoom();
    const creatorPeer = peers.creatorPeers().find((peer) => peer.ready)!;
    const ownMemberId = creator.view().people.find((person) => person.role === 'creator')!.memberId;
    for (let i = 0; i < 4095; i += 1) {
      creatorPeer.receive({ v: 1, type: 'chat-message', roomId: creatorPeer.options.roomId,
        messageId: `bounded-${i}`, toMemberId: ownMemberId, order: 1, text: 'x' });
    }
    const receiptCount = peers.sentFrames.filter((frame) => frame.type === 'receipt').length;
    creatorPeer.receive({ v: 1, type: 'chat-message', roomId: creatorPeer.options.roomId,
      messageId: 'bounded-overflow', toMemberId: ownMemberId, order: 1, text: 'overflow' });
    expect(creator.view().transcript.some((entry) => entry.id === 'bounded-overflow')).toBe(false);
    expect(peers.sentFrames.filter((frame) => frame.type === 'receipt')).toHaveLength(receiptCount);
    creatorPeer.receive({ v: 1, type: 'chat-message', roomId: creatorPeer.options.roomId,
      messageId: 'bounded-0', toMemberId: ownMemberId, order: 1, text: 'x' });
    expect(peers.sentFrames.filter((frame) => frame.type === 'receipt').length)
      .toBeGreaterThan(receiptCount);
    await creator.leave();
    await guest.leave();
  });

  it('sends an assigned guest message to its creator once and rejects creator-only replies', async () => {
    const { creator, guest, peers } = await connectedRoom();
    await expect(guest.send('Hello')).resolves.toBeUndefined();
    expect(guest.view().transcript.at(-1)).toMatchObject({
      text: 'Hello',
      authorId: guest.view().people.find((person) => person.role === 'guest')?.memberId,
    });
    expect(creator.view().transcript.at(-1)).toMatchObject({ text: 'Hello' });
    const chat = peers.sentFrames.find((frame) => frame.type === 'chat-message');
    expect(chat).toMatchObject({ type: 'chat-message', text: 'Hello' });
    if (!chat || chat.type !== 'chat-message') throw new Error('missing chat');
    const creatorPeer = peers.creatorPeers().find((peer) => peer.ready)!;
    creatorPeer.receive(chat);
    expect(creator.view().transcript.filter((entry) => entry.text === 'Hello')).toHaveLength(1);
    await guest.leave();
    await expect(creator.send('No audience')).rejects.toThrow('inactive-room');
    await creator.leave();
  });

  it('retries a dropped audience assignment with the same message ID', async () => {
    const { creator, guest, peers } = await connectedRoom();
    vi.useFakeTimers();
    try {
      peers.suppressAudienceAssignments = true;
      const sending = guest.send('Retry audience');
      await Promise.resolve();
      const first = peers.sentFrames.find((frame) => frame.type === 'audience-request');
      expect(first?.type).toBe('audience-request');
      peers.suppressAudienceAssignments = false;
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(sending).resolves.toBeUndefined();
      const requests = peers.sentFrames.filter((frame) => frame.type === 'audience-request');
      expect(requests.length).toBeGreaterThanOrEqual(2);
      expect(new Set(requests.map((frame) => frame.messageId))).toEqual(new Set([first!.messageId]));
    } finally {
      vi.useRealTimers();
      await creator.leave();
      await guest.leave();
    }
  });

  it('excludes an offline member after its reconnect lease despite another live guest', async () => {
    const { creator, guest, hub, peers, now } = await connectedRoom();
    const thirdIdentity = await createIdentity();
    const invite = await decodeInvite(new URL(creator.invite().url).hash);
    if (!invite) throw new Error('invite did not decode');
    const thirdGuest = createRoomSession(dependencies(
      thirdIdentity, hub, peers, () => now.value,
    ));
    hub.bindIdentity('socket-3', thirdIdentity);
    await thirdGuest.enter(invite);
    await vi.waitFor(() => expect(thirdGuest.view().state).toBe('connected'));
    const oldGuest = creator.view().people.find((person) => person.role === 'guest')!;
    peers.creatorPeers().find((peer) => peer.options.remoteKeyId === oldGuest.keyId)!.close();
    now.value += 3_001;
    await creator.send('Only the live guest');
    const receipt = creator.view().transcript.find((entry) => entry.text === 'Only the live guest')?.receipts;
    expect(receipt?.total).toBe(1);
    await creator.leave();
    await guest.leave();
    await thirdGuest.leave();
  });

  it('answers an authenticated guest audience request with fixed member IDs', async () => {
    const { creator, guest, peers, creatorIdentity } = await connectedRoom();
    const guestPeer = peers.guestPeers().find((peer) => peer.ready)!;
    guestPeer.send({ v: 1, type: 'audience-request', roomId: guestPeer.options.roomId, messageId: 'message-1' });
    expect(peers.sentFrames).toContainEqual({
      v: 1, type: 'audience-assignment', roomId: guestPeer.options.roomId,
      messageId: 'message-1', recipients: [creatorIdentity.keyId], order: 1,
    });
    await creator.leave();
    await guest.leave();
  });

  it('rejects new guest requests at capacity but replays an earlier assignment', async () => {
    const { creator, guest, peers, creatorIdentity } = await connectedRoom();
    const guestPeer = peers.guestPeers().find((peer) => peer.ready)!;
    const roomId = guestPeer.options.roomId;
    for (let i = 0; i < 4096; i++) {
      guestPeer.send({ v: 1, type: 'audience-request', roomId, messageId: `m-${i}` });
    }
    guestPeer.send({ v: 1, type: 'audience-request', roomId, messageId: 'overflow' });
    expect(peers.sentFrames.at(-1)).toEqual({
      v: 1, type: 'audience-rejected', roomId, messageId: 'overflow', reason: 'audience-capacity',
    });
    guestPeer.send({ v: 1, type: 'audience-request', roomId, messageId: 'm-0' });
    expect(peers.sentFrames.at(-1)).toEqual({
      v: 1, type: 'audience-assignment', roomId, messageId: 'm-0', recipients: [creatorIdentity.keyId], order: 1,
    });
    await creator.leave();
    await guest.leave();
  });

  it('authorizes a new guest only after its provisional relay peer is ready', async () => {
    const creatorIdentity = await createIdentity();
    const guestIdentity = await createIdentity();
    const hub = new FakeSignalingHub();
    const peers = new FakePeerNetwork();
    peers.suppressPairing = true;
    const now = { value: 1_000 };
    hub.bindIdentity('creator-socket', creatorIdentity);
    const creator = createRoomSession(dependencies(
      creatorIdentity, hub, peers, () => now.value,
    ));
    await creator.enter(null);
    const invite = await decodeInvite(new URL(creator.invite().url).hash);
    if (!invite) throw new Error('invite did not decode');
    const guest = createRoomSession(dependencies(
      guestIdentity, hub, peers, () => now.value,
    ));
    hub.bindIdentity('guest-socket', guestIdentity);
    await guest.enter(invite);
    await vi.waitFor(() => {
      expect(peers.provisionalPeers()).toHaveLength(1);
    });
    expect(hub.commands.some((command) => command.type === 'authorize')).toBe(false);
    const promotion = vi.spyOn(peers.provisionalPeers()[0]!, 'promoteGuest');
    peers.provisionalPeers()[0]!.activate();
    await vi.waitFor(() => {
      expect(hub.commands.some((command) => command.type === 'authorize')).toBe(true);
    });
    expect(promotion).toHaveBeenCalledOnce();
    await creator.leave();
    await guest.leave();
  });

  it('does not authorize or publish a guest when provisional promotion rejects', async () => {
    const creatorIdentity = await createIdentity();
    const guestIdentity = await createIdentity();
    const hub = new FakeSignalingHub();
    const peers = new FakePeerNetwork();
    peers.suppressPairing = true;
    hub.bindIdentity('creator-socket', creatorIdentity);
    const creator = createRoomSession(dependencies(creatorIdentity, hub, peers, () => 1000));
    await creator.enter(null);
    const invite = await decodeInvite(new URL(creator.invite().url).hash);
    if (!invite) throw new Error('invite did not decode');
    const guest = createRoomSession(dependencies(guestIdentity, hub, peers, () => 1000));
    hub.bindIdentity('guest-socket', guestIdentity);
    await guest.enter(invite);
    await vi.waitFor(() => expect(peers.provisionalPeers()).toHaveLength(1));
    const peer = peers.provisionalPeers()[0]!;
    const promotion = vi.spyOn(peer, 'promoteGuest').mockRejectedValue(new Error('promotion rejected'));
    peer.activate();
    await vi.waitFor(() => expect(promotion).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(peer.ready).toBe(false));
    expect(hub.commands.some((command) => command.type === 'authorize')).toBe(false);
    expect(creator.view().people.filter((person) => person.role === 'guest')).toHaveLength(0);
    await creator.leave();
    await guest.leave();
  });

  it('does not let a throwing close escape failed provisional promotion', async () => {
    const creatorIdentity = await createIdentity();
    const guestIdentity = await createIdentity();
    const hub = new FakeSignalingHub();
    const peers = new FakePeerNetwork();
    peers.suppressPairing = true;
    hub.bindIdentity('creator-socket', creatorIdentity);
    const creator = createRoomSession(dependencies(creatorIdentity, hub, peers, () => 1000));
    await creator.enter(null);
    const invite = await decodeInvite(new URL(creator.invite().url).hash);
    if (!invite) throw new Error('invite did not decode');
    const guest = createRoomSession(dependencies(guestIdentity, hub, peers, () => 1000));
    hub.bindIdentity('guest-socket', guestIdentity);
    await guest.enter(invite);
    await vi.waitFor(() => expect(peers.provisionalPeers()).toHaveLength(1));
    const peer = peers.provisionalPeers()[0]!;
    vi.spyOn(peer, 'promoteGuest').mockRejectedValue(new Error('promotion rejected'));
    vi.spyOn(peer, 'close').mockImplementation(() => { throw new Error('close failed'); });
    peer.activate();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(hub.commands.some((command) => command.type === 'authorize')).toBe(false);
    await creator.leave();
    await guest.leave();
  });

  it('clears pending liveness nonce timers when the room terminates', async () => {
    vi.useFakeTimers();
    try {
      const { creator, now } = await connectedRoom();
      const clearTimer = vi.spyOn(globalThis, 'clearTimeout');
      now.value += 1_000;
      await vi.advanceTimersByTimeAsync(1_000);
      await creator.leave();
      expect(clearTimer).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('expires an unadmitted provisional peer and permits retry', async () => {
    const creatorIdentity = await createIdentity();
    const guestIdentity = await createIdentity();
    const hub = new FakeSignalingHub();
    const peers = new FakePeerNetwork();
    peers.suppressPairing = true;
    hub.bindIdentity('creator-socket', creatorIdentity);
    const creator = createRoomSession(dependencies(creatorIdentity, hub, peers, () => 1000, 20));
    await creator.enter(null);
    const invite = await decodeInvite(new URL(creator.invite().url).hash);
    if (!invite) throw new Error('invite did not decode');
    const guest = createRoomSession(dependencies(guestIdentity, hub, peers, () => 1000, 20));
    hub.bindIdentity('guest-socket', guestIdentity);
    await guest.enter(invite);
    await vi.waitFor(() => expect(peers.provisionalPeers()).toHaveLength(1));
    const peer = peers.provisionalPeers()[0]!;
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(peer.ready).toBe(false);
    hub.notifyGuestAuthenticated('guest-socket');
    await vi.waitFor(() => expect(peers.provisionalPeers()).toHaveLength(2));
    expect(peers.provisionalPeers()[1]!.ready).toBe(false);
    await creator.leave();
    await guest.leave();
  });

  it('does not promote or authorize a peer replaced during credential signing', async () => {
    const creatorIdentity = await createIdentity();
    const guestIdentity = await createIdentity();
    const hub = new FakeSignalingHub();
    const peers = new FakePeerNetwork();
    peers.suppressPairing = true;
    hub.bindIdentity('creator-socket', creatorIdentity);
    const creator = createRoomSession(dependencies(creatorIdentity, hub, peers, () => 1000));
    await creator.enter(null);
    const invite = await decodeInvite(new URL(creator.invite().url).hash);
    if (!invite) throw new Error('invite did not decode');
    const guest = createRoomSession(dependencies(guestIdentity, hub, peers, () => 1000));
    hub.bindIdentity('guest-socket', guestIdentity);
    await guest.enter(invite);
    await vi.waitFor(() => expect(peers.provisionalPeers()).toHaveLength(1));
    const peer = peers.provisionalPeers()[0]!;
    const promotion = vi.spyOn(peer, 'promoteGuest');
    const originalSign = crypto.subtle.sign.bind(crypto.subtle);
    let release!: () => void;
    let started!: () => void;
    const signing = new Promise<void>((resolve) => { started = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const spy = vi.spyOn(crypto.subtle, 'sign').mockImplementation(async (...args) => {
      started();
      await gate;
      return originalSign(...args);
    });
    peer.activate();
    await signing;
    peer.close();
    hub.notifyGuestAuthenticated('guest-socket');
    await vi.waitFor(() => expect(peers.provisionalPeers()).toHaveLength(2));
    peers.provisionalPeers()[1]!.activate();
    release();
    spy.mockRestore();
    await vi.waitFor(() => expect(promotion).not.toHaveBeenCalled());
    await vi.waitFor(() => expect(hub.commands.some((command) => command.type === 'authorize')).toBe(true));
    await creator.leave();
    await guest.leave();
  });

  it('clears room state and permits re-entry when terminal cleanup throws', async () => {
    const { creator, hub, peers } = await connectedRoom();
    const connection = hub.connection('creator-socket');
    vi.spyOn(connection, 'close').mockImplementation(() => {
      throw new Error('socket close failed');
    });
    vi.spyOn(peers.creatorPeers()[0]!, 'close').mockImplementation(() => {
      throw new Error('peer close failed');
    });

    await expect(creator.leave()).resolves.toBeUndefined();
    expect(creator.view()).toMatchObject({
      state: 'ended',
      role: null,
      people: [],
      transcript: [],
      composerAvailable: false,
    });
    const reentry = creator.enter(null);
    expect(creator.view().state).toBe('creating');
    await reentry.catch(() => undefined);
  });

  it('does not send a signed liveness reply after its room is left', async () => {
    const { guest, peers } = await connectedRoom();
    const creatorPeer = peers.guestPeers()[0]!;
    const send = vi.spyOn(creatorPeer, 'send');
    const originalSign = crypto.subtle.sign.bind(crypto.subtle);
    let release!: () => void;
    let started!: () => void;
    let delayFirstSign = true;
    const startedPromise = new Promise<void>((resolve) => { started = resolve; });
    const delayed = new Promise<void>((resolve) => { release = resolve; });
    const sign = vi.spyOn(crypto.subtle, 'sign').mockImplementation(
      async (...args: Parameters<SubtleCrypto['sign']>) => {
        if (delayFirstSign) {
          delayFirstSign = false;
          started();
          await delayed;
        }
        return originalSign(...args);
      },
    );
    try {
      const before = peers.sentFrames.filter(
        (frame) => frame.type === 'liveness-response',
      ).length;
      const handling = creatorPeer.options.onFrame!({
        v: 1,
        type: 'liveness-challenge',
        roomId: 'room-1',
        fromKeyId: creatorPeer.options.remoteKeyId,
        toKeyId: creatorPeer.options.localKeyId,
        nonce: 'delayed-challenge',
        credential: 'test',
      });
      await startedPromise;
      await guest.leave();
      release();
      await handling;
      expect(peers.sentFrames.filter(
        (frame) => frame.type === 'liveness-response',
      )).toHaveLength(before);
      expect(send.mock.calls.some(([frame]) =>
        frame.type === 'liveness-response',
      )).toBe(false);
    } finally {
      release();
      sign.mockRestore();
      send.mockRestore();
    }
  });

  it('settles an abandoned identity entry without affecting the next room', async () => {
    const oldIdentity = await createIdentity();
    const newIdentity = await createIdentity();
    let release!: (identity: Identity) => void;
    const delayed = new Promise<Identity>((resolve) => { release = resolve; });
    const hub = new FakeSignalingHub();
    hub.bindIdentity('creator-socket', newIdentity);
    const session = createRoomSession({
      signaling: hub,
      createIdentity: vi.fn().mockReturnValueOnce(delayed).mockResolvedValue(newIdentity),
    });
    const first = session.enter(null);
    await session.leave();
    let settled = false;
    void first.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(true);
    const second = session.enter(null);
    release(oldIdentity);
    await second;
    expect(hub.commands.filter((command) => command.type === 'open')).toEqual([
      expect.objectContaining({ publicKey: newIdentity.publicKey }),
    ]);
    await session.leave();
  });

  it('closes a delayed old socket without replacing the next room socket', async () => {
    const identity = await createIdentity();
    const hub = new FakeSignalingHub();
    let release!: (connection: SignalingConnection) => void;
    const delayed = new Promise<SignalingConnection>((resolve) => { release = resolve; });
    const old = await hub.connect();
    hub.bindIdentity('guest-socket', identity);
    const close = vi.spyOn(old, 'close');
    let calls = 0;
    const session = createRoomSession({
      identity,
      createIdentity: async () => identity,
      signaling: { connect: () => ++calls === 1 ? delayed : hub.connect() },
    });
    const first = session.enter(null);
    await session.leave();
    let settled = false;
    void first.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(true);
    const second = session.enter(null);
    await second;
    release(old);
    await Promise.resolve();
    await Promise.resolve();
    expect(close).toHaveBeenCalledOnce();
    expect(session.view().state).toBe('waiting');
    await session.leave();
  });

  it('does not send an old socket challenge through a replacement connection', async () => {
    const identity = await createIdentity();
    const hub = new FakeSignalingHub();
    hub.bindIdentity('creator-socket', identity);
    const peers = new FakePeerNetwork();
    const session = createRoomSession(dependencies(
      identity,
      hub,
      peers,
      () => 1_000,
    ));
    await session.enter(null);
    await vi.waitFor(() => {
      expect(hub.commands.filter((command) => command.type === 'authenticate')).toHaveLength(1);
    });
    const oldConnection = hub.connection('creator-socket');
    const oldAuthenticationCount =
      oldConnection.sent.filter((command) => command.type === 'authenticate').length;
    const initialAuthentications =
      hub.commands.filter((command) => command.type === 'authenticate').length;
    const originalSign = crypto.subtle.sign.bind(crypto.subtle);
    let release!: () => void;
    let signStarted!: () => void;
    let signFinished!: () => void;
    const started = new Promise<void>((resolve) => { signStarted = resolve; });
    const finished = new Promise<void>((resolve) => { signFinished = resolve; });
    const delayedSign = new Promise<void>((resolve) => { release = resolve; });
    let delayFirstSign = true;
    const sign = vi.spyOn(crypto.subtle, 'sign').mockImplementation(
      async (...args: Parameters<SubtleCrypto['sign']>) => {
        const delayed = delayFirstSign;
        if (delayFirstSign) {
          delayFirstSign = false;
          signStarted();
          await delayedSign;
        }
        const result = await originalSign(...args);
        if (delayed) signFinished();
        return result;
      },
    );
    try {
      hub.emit('creator-socket', {
        type: 'socket-challenge',
        roomId: 'room-1',
        connectionId: 'old-connection',
        challengeId: 'old-challenge',
        keyId: identity.keyId,
        role: 'creator',
      });
      await started;
      hub.drop('creator-socket');
      await vi.waitFor(() => {
        expect(hub.commands.filter((command) => command.type === 'authenticate'))
          .toHaveLength(initialAuthentications + 1);
      });
      release();
      await finished;
      await Promise.resolve();
      await Promise.resolve();
      expect(oldConnection.sent.filter((command) => command.type === 'authenticate'))
        .toHaveLength(oldAuthenticationCount);
      await vi.waitFor(() => {
        expect(hub.commands.filter((command) => command.type === 'authenticate'))
          .toHaveLength(initialAuthentications + 1);
      });
    } finally {
      release();
      sign.mockRestore();
      await session.leave();
    }
  });
  it('wires the verified remote roster reservation separately from the local reservation', async () => {
    const { creator, guest, peers, creatorIdentity } = await connectedRoom();
    const welcome = peers.sentFrames.find((frame) => frame.type === 'welcome');
    if (!welcome || welcome.type !== 'welcome') throw new Error('missing Welcome');
    const localMember = await verifyFrame(welcome.credential, creatorIdentity.publicKey);
    if (localMember.type !== 'member') throw new Error('invalid Welcome');
    const remote = await createIdentity();
    const member = {
      v: 1 as const, type: 'member' as const, roomId: 'room-1',
      inviteId: 'invite-remote', guestKeyId: remote.keyId,
      memberId: 'remote-member', alias: 'remote', reservationId: 'remote-reservation',
    };
    const credential = await signFrame(creatorIdentity, member);
    const roster = {
      v: 1 as const, type: 'roster' as const, roomId: 'room-1',
      creatorKeyId: creatorIdentity.keyId, revision: 100,
      members: [{
        memberId: member.memberId, keyId: remote.keyId, role: 'guest' as const, alias: member.alias,
        publicKey: remote.publicKey, connectionId: 'remote-socket', credential,
      }],
    };
    peers.deliverToGuest({
      v: 1, type: 'roster', roomId: 'room-1',
      creatorKeyId: creatorIdentity.keyId, revision: roster.revision,
      credential: await signFrame(creatorIdentity, roster),
    });
    await vi.waitFor(() => {
      expect(peers.optionsFor(remote.keyId)).toMatchObject({
        reservationId: localMember.reservationId,
        remoteReservationId: 'remote-reservation',
        rosterMember: { credential },
      });
    });
    await guest.leave();
    await creator.leave();
  });

  it('buffers the first Welcome until guest admission', async () => {
    const creatorIdentity = await createIdentity();
    const guestIdentity = await createIdentity();
    const hub = new FakeSignalingHub();
    hub.delayAdmission = true;
    const peers = new FakePeerNetwork();
    hub.bindIdentity('creator-socket', creatorIdentity);
    hub.bindIdentity('guest-socket', guestIdentity);
    const creator = createRoomSession(dependencies(creatorIdentity, hub, peers, Date.now));
    await creator.enter(null);
    const invite = await decodeInvite(new URL(creator.invite().url).hash);
    if (!invite) throw new Error('invite did not decode');
    const guest = createRoomSession(dependencies(guestIdentity, hub, peers, Date.now));
    await guest.enter(invite);
    await vi.waitFor(() => expect(peers.sentFrames.some((frame) => frame.type === 'welcome')).toBe(true));
    expect(guest.view().transcript).toEqual([]);
    expect(guest.view().composer.available).toBe(false);
    hub.releaseAdmission();
    await vi.waitFor(() => expect(guest.view().transcript).toMatchObject([{ text: 'Opening' }]));
    expect(guest.view().composer.available).toBe(true);
    await creator.leave();
  });

  it('rejects a buffered Welcome whose signed member ID differs from admission', async () => {
    const creatorIdentity = await createIdentity();
    const guestIdentity = await createIdentity();
    const hub = new FakeSignalingHub();
    hub.delayAdmission = true;
    const peers = new FakePeerNetwork();
    hub.bindIdentity('creator-socket', creatorIdentity);
    hub.bindIdentity('guest-socket', guestIdentity);
    const creator = createRoomSession(dependencies(creatorIdentity, hub, peers, Date.now));
    await creator.enter(null);
    const invite = await decodeInvite(new URL(creator.invite().url).hash);
    if (!invite) throw new Error('invite did not decode');
    peers.overrideWelcome = {
      v: 1,
      type: 'welcome',
      roomId: invite.roomId,
      credential: await signFrame(creatorIdentity, {
        v: 1, type: 'member', roomId: invite.roomId, inviteId: invite.inviteId,
        guestKeyId: guestIdentity.keyId, memberId: 'other-member',
        alias: 'guest', reservationId: 'reservation-1',
      }),
      openingMessage: 'wrong member',
    };
    const guest = createRoomSession(dependencies(guestIdentity, hub, peers, Date.now));
    await guest.enter(invite);
    await vi.waitFor(() => expect(peers.sentFrames.some((frame) => frame.type === 'welcome')).toBe(true));
    hub.releaseAdmission();
    await vi.waitFor(() => expect(guest.view().people.some((person) => person.role === 'guest')).toBe(true));
    expect(guest.view().transcript).toEqual([]);
    expect(guest.view().composer.available).toBe(false);
    const welcome = peers.sentFrames.find((frame) => frame.type === 'welcome');
    if (!welcome) throw new Error('missing Welcome');
    peers.deliverToGuest(welcome);
    await vi.waitFor(() => expect(guest.view().transcript).toMatchObject([{ text: 'Opening' }]));
    await creator.leave();
  });

  it('creates guest admission before a synchronous join challenge can arrive', async () => {
    const creator = await createIdentity();
    const guest = await createIdentity();
    const invite = createInvite('room-1', creator.publicKey);
    const sent: SignalingCommand[] = [];
    const listeners = new Set<(message: SignalingMessage) => void>();
    const closeListeners = new Set<() => void>();
    const connection: SignalingConnection = {
      async send(command): Promise<void> {
        sent.push(command);
        if (command.type !== 'join') return;
        const challenge = {
          v: 1 as const,
          type: 'join-challenge' as const,
          roomId: invite.roomId,
          inviteId: String(command.inviteId),
          challengeId: 'immediate-challenge',
          guestKeyId: guest.keyId,
        };
        const token = await signFrame(creator, challenge);
        for (const listener of [...listeners]) {
          listener({
            type: 'join-challenge',
            roomId: invite.roomId,
            token,
          });
        }
      },
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      onClose(listener) {
        closeListeners.add(listener);
        return () => closeListeners.delete(listener);
      },
      close() {
        for (const listener of [...closeListeners]) listener();
      },
    };
    const session = createRoomSession({
      signaling: {
        connect: async () => connection,
      },
      identity: guest,
    });

    await session.enter(invite);

    await vi.waitFor(() =>
      expect(sent.some((command) => command.type === 'proof')).toBe(true),
    );
  });

  it('creator_ends_room_with_guests_connected', async () => {
    const { creator, guest } = await connectedRoom();

    await creator.leave();

    await vi.waitFor(() => {
      expect(creator.view().state).toBe('ended');
      expect(guest.view().state).toBe('ended');
    });
    expect(guest.view().people).toEqual([]);
    expect(guest.view().transcript).toEqual([]);
    expect(guest.view().composer.available).toBe(false);
  });

  it('creator_drop_pauses_and_expires', async () => {
    vi.useFakeTimers();
    try {
      const { guest, peers, now } = await connectedRoom();
      peers.dropPair();
      expect(guest.view().state).toBe('reconnecting');
      now.value += 3_001;
      vi.advanceTimersByTime(3_001);
      expect(guest.view().state).toBe('ended');
      expect(guest.view().people).toEqual([]);
      expect(guest.view().transcript).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('creator_liveness_timeout_starts_one_reconnect_window', async () => {
    vi.useFakeTimers();
    try {
      const { guest, peers, now } = await connectedRoom();
      peers.suppressLivenessResponses = true;
      peers.suppressPairing = true;
      for (let elapsed = 0; elapsed < 4_000; elapsed += 1_000) {
        now.value += 1_000;
        await vi.advanceTimersByTimeAsync(1_000);
      }
      expect(guest.view().state).toBe('reconnecting');
      now.value += 3_001;
      await vi.advanceTimersByTimeAsync(3_001);
      expect(guest.view().state).toBe('ended');
    } finally {
      vi.useRealTimers();
    }
  });

  it('expires a never-ready replacement creator without extending its deadline', async () => {
    vi.useFakeTimers();
    try {
      const { guest, hub, peers, now } = await connectedRoom();
      peers.suppressPairing = true;
      const old = peers.guestPeers().at(-1)!;
      hub.notifyCreatorReconnected('creator-new');
      expect(guest.view().state).toBe('reconnecting');
      expect(guest.view().composer.available).toBe(false);
      old.options.onReadyChange?.(true);
      expect(guest.view().composer.available).toBe(false);
      now.value += 2_000;
      await vi.advanceTimersByTimeAsync(2_000);
      hub.notifyCreatorReconnected('creator-newer');
      now.value += 1_001;
      await vi.advanceTimersByTimeAsync(1_001);
      expect(guest.view().state).toBe('ended');
      expect(guest.view().people).toEqual([]);
      expect(guest.view().transcript).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('recovers when the replacement creator authenticates before the deadline', async () => {
    vi.useFakeTimers();
    try {
      const { guest, hub, peers } = await connectedRoom();
      peers.suppressPairing = true;
      hub.notifyCreatorReconnected('creator-new');
      expect(guest.view().composer.available).toBe(false);
      const replacement = peers.guestPeers().at(-1)!;
      replacement.activate();
      await vi.runAllTicks();
      expect(guest.view().state).toBe('connected');
      expect(guest.view().composer.available).toBe(true);
      await vi.advanceTimersByTimeAsync(3_001);
      expect(guest.view().state).toBe('connected');
    } finally {
      vi.useRealTimers();
    }
  });

  it('expires a never-ready creator peer after guest signaling rebind', async () => {
    vi.useFakeTimers();
    try {
      const { guest, hub, peers, now } = await connectedRoom();
      peers.suppressPairing = true;
      hub.drop('guest-socket');
      await vi.waitFor(() => expect(peers.guestPeers().length).toBeGreaterThan(1));
      expect(guest.view().state).toBe('reconnecting');
      expect(guest.view().composer.available).toBe(false);
      now.value += 3_001;
      await vi.advanceTimersByTimeAsync(3_001);
      expect(guest.view().state).toBe('ended');
      expect(guest.view().people).toEqual([]);
      expect(guest.view().transcript).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('signaling_drop_does_not_close_authenticated_room', async () => {
    vi.useFakeTimers();
    try {
      const { creator, guest, hub, now } = await connectedRoom();
      hub.drop('creator-socket');
      await vi.waitFor(() =>
        expect(hub.commands.some((command) => command.type === 'resume')).toBe(
          true,
        ),
      );
      for (let elapsed = 0; elapsed < 10_000; elapsed += 1_000) {
        now.value += 1_000;
        await vi.advanceTimersByTimeAsync(1_000);
      }
      expect(creator.view().state).not.toBe('ended');
      expect(guest.view().state).toBe('connected');
      const before = guest.view().people.map((person) => person.presence);
      const documentLike = { visibilityState: 'visible' };
      documentLike.visibilityState = 'hidden';
      expect(guest.view().people.map((person) => person.presence)).toEqual(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it('same_guest_tab_reconnects_signaling_with_its_existing_membership', async () => {
    vi.useFakeTimers();
    try {
      const { creator, guest, hub } = await connectedRoom();
      hub.drop('guest-socket');

      await vi.waitFor(() =>
        expect(
          hub.commands.filter((command) => command.type === 'join'),
        ).toHaveLength(2),
      );
      await vi.waitFor(() => {
        expect(creator.view().state).toBe('connected');
        expect(guest.view().state).toBe('connected');
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries an unacknowledged message after stable-member reconnect without duplicating it', async () => {
    vi.useFakeTimers();
    try {
      const { creator, guest, hub, peers } = await connectedRoom();
      peers.suppressReceipts = true;
      await guest.send('Reconnect retry');
      expect(creator.view().transcript.filter((entry) => entry.text === 'Reconnect retry')).toHaveLength(1);
      hub.drop('guest-socket');
      await vi.waitFor(() => expect(hub.commands.filter((command) => command.type === 'join')).toHaveLength(2));
      await vi.waitFor(() => expect(guest.view().state).toBe('connected'));
      peers.suppressReceipts = false;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(creator.view().transcript.filter((entry) => entry.text === 'Reconnect retry')).toHaveLength(1);
      expect(guest.view().transcript.find((entry) => entry.text === 'Reconnect retry')?.receipts?.delivered).toBe(1);
      await creator.leave();
      await guest.leave();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not deliver an earlier fixed audience message to a later guest', async () => {
    const { creator, guest, hub, peers, now } = await connectedRoom();
    await creator.send('Fixed audience');
    const laterIdentity = await createIdentity();
    const invite = await decodeInvite(new URL(creator.invite().url).hash);
    if (!invite) throw new Error('invite did not decode');
    const laterGuest = createRoomSession(dependencies(laterIdentity, hub, peers, () => now.value));
    hub.bindIdentity('socket-3', laterIdentity);
    await laterGuest.enter(invite);
    await vi.waitFor(() => expect(laterGuest.view().state).toBe('connected'));
    expect(laterGuest.view().transcript.some((entry) => entry.text === 'Fixed audience')).toBe(false);
    const laterPeer = peers.guestPeers().find((peer) => peer.options.localKeyId === laterIdentity.keyId && peer.ready);
    expect(laterPeer).toBeDefined();
    const chat = peers.sentFrames.find((frame) => frame.type === 'chat-message' && frame.text === 'Fixed audience');
    if (!chat || chat.type !== 'chat-message') throw new Error('missing fixed-audience message');
    laterPeer!.receive(chat);
    expect(peers.sentFrames.filter((frame) => frame.type === 'receipt' && frame.messageId === chat.messageId)).toHaveLength(1);
    expect(creator.view().transcript.find((entry) => entry.id === chat.messageId)?.receipts).toMatchObject({
      total: 1, delivered: 1,
    });
    await creator.leave();
    await guest.leave();
    await laterGuest.leave();
  });

  it('bumps the signed roster revision when a guest connection is replaced', async () => {
    const { hub, peers } = await connectedRoom();
    const initialRevision = peers.sentFrames
      .filter((frame) => frame.type === 'roster')
      .at(-1)?.revision;
    expect(initialRevision).toBe(1);

    hub.notifyGuestReconnected();

    await vi.waitFor(() => {
      expect(
        peers.sentFrames.filter((frame) => frame.type === 'roster').at(-1)
          ?.revision,
      ).toBe(2);
    });
  });

  it('lets the latest overlapping guest authentication own participant and peer', async () => {
    const { creator, hub, peers, guest } = await connectedRoom();
    const guestKeyId = guest.view().people.find((person) => person.role === 'guest')?.keyId;
    if (!guestKeyId) throw new Error('missing guest participant');

    hub.notifyGuestAuthenticated('older-connection');
    hub.notifyGuestAuthenticated('latest-connection');

    await vi.waitFor(() => {
      expect(peers.creatorPeers().at(-1)?.options.remoteConnectionId).toBe('latest-connection');
    });
    expect(creator.view().people.some((person) => person.keyId === guestKeyId)).toBe(true);
    expect(peers.guestPeers().length).toBeGreaterThan(0);
  });

  it('resets roster revisions when a terminal session is reused', async () => {
    const creatorIdentity = await createIdentity();
    const firstGuestIdentity = await createIdentity();
    const hub = new FakeSignalingHub();
    const peers = new FakePeerNetwork();
    const now = { value: 1_000 };
    hub.bindIdentity('creator-socket', creatorIdentity);
    const creator = createRoomSession({
      ...dependencies(creatorIdentity, hub, peers, () => now.value),
      createIdentity: async () => creatorIdentity,
    });
    await creator.enter(null);
    const firstInvite = await decodeInvite(
      new URL(creator.invite().url).hash,
    );
    if (!firstInvite) throw new Error('first invite did not decode');
    const firstGuest = createRoomSession(
      dependencies(firstGuestIdentity, hub, peers, () => now.value),
    );
    hub.bindIdentity('guest-socket', firstGuestIdentity);
    await firstGuest.enter(firstInvite);
    await vi.waitFor(() => {
      expect(creator.view().state).toBe('connected');
      expect(firstGuest.view().state).toBe('connected');
    });
    await creator.send('prior-room-message');

    await creator.leave();
    await vi.waitFor(() => expect(firstGuest.view().state).toBe('ended'));
    peers.sentFrames.length = 0;
    hub.bindIdentity('socket-3', creatorIdentity);

    await creator.enter(null);
    const secondInvite = await decodeInvite(
      new URL(creator.invite().url).hash,
    );
    if (!secondInvite) throw new Error('second invite did not decode');
    const secondGuestIdentity = await createIdentity();
    const secondGuest = createRoomSession(
      dependencies(secondGuestIdentity, hub, peers, () => now.value),
    );
    await secondGuest.enter(secondInvite);

    await vi.waitFor(() => {
      expect(creator.view().state).toBe('connected');
      expect(secondGuest.view().state).toBe('connected');
    });
    expect(creator.view().transcript.some((entry) => entry.text === 'prior-room-message')).toBe(false);
    expect(
      peers.sentFrames.filter((frame) => frame.type === 'roster').at(-1)
        ?.revision,
    ).toBe(1);
  });
  it('guest_departure_does_not_end_room', async () => {
    const { creator, guest } = await connectedRoom();

    await guest.leave();

    expect(guest.view().state).toBe('ended');
    expect(creator.view().state).not.toBe('ended');
    expect(creator.view().people.some((person) => person.presence === 'offline')).toBe(true);
  });
});
