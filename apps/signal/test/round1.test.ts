import { WebSocket } from 'ws';
import { afterEach, describe, expect, it } from 'vitest';

import {
  createIdentity,
  signFrame,
  type Identity,
  type SignedFrame,
} from '@msginq/protocol';

import {
  createRoomService,
  type Connection,
  type RoomService,
  type RoomServiceOptions,
} from '../src/rooms';
import { createSignalServer, type SignalServer } from '../src/index';

interface TestConnection extends Connection {
  readonly sent: Record<string, unknown>[];
  readonly closed: { code?: number; reason?: string }[];
}

function connection(id: string): TestConnection {
  const sent: Record<string, unknown>[] = [];
  const closed: { code?: number; reason?: string }[] = [];
  return {
    id,
    sent,
    closed,
    send(message) {
      sent.push(message);
    },
    close(code, reason) {
      closed.push({ code, reason });
    },
  };
}

function last(
  socket: TestConnection,
  type?: string,
): Record<string, unknown> {
  const messages = type
    ? socket.sent.filter((message) => message.type === type)
    : socket.sent;
  const message = messages.at(-1);
  expect(message).toBeTruthy();
  return message as Record<string, unknown>;
}

function count(socket: TestConnection, type: string): number {
  return socket.sent.filter((message) => message.type === type).length;
}

async function authenticate(
  service: RoomService,
  socket: TestConnection,
  identity: Identity,
  action: 'open' | 'join',
  roomId?: string,
): Promise<string> {
  await service.handle(
    socket,
    action === 'open'
      ? { type: 'open', publicKey: identity.publicKey }
      : {
          type: 'join',
          roomId: roomId ?? '',
          inviteId: 'round1-invite-0',
          publicKey: identity.publicKey,
        },
  );
  const challenge = last(socket, 'socket-challenge');
  const token = await signFrame(identity, {
    v: 1,
    type: 'socket-auth',
    roomId: String(challenge.roomId),
    connectionId: socket.id,
    challengeId: String(challenge.challengeId),
    keyId: identity.keyId,
    role: action === 'open' ? 'creator' : 'guest',
  } as never);
  await service.handle(socket, { type: 'authenticate', token });
  const opened = last(socket, action === 'open' ? 'room-opened' : 'guest-connected');
  return String(opened.roomId);
}

async function reserve(
  service: RoomService,
  creatorSocket: TestConnection,
  creator: Identity,
  roomId: string,
  guest: Identity,
  index = 0,
  connectionId?: string,
): Promise<string> {
  return signFrame(creator, {
    v: 1,
    type: 'seat-reservation',
    roomId,
    inviteId: `round1-invite-${index}`,
    guestKeyId: guest.keyId,
    reservationId: `round1-reservation-${index}`,
  }).then(async (token) => {
    await service.handle(
      creatorSocket,
      connectionId
        ? { type: 'reserve', token, connectionId }
        : { type: 'reserve', token },
    );
    return token;
  });
}

async function authorize(
  service: RoomService,
  creatorSocket: TestConnection,
  creator: Identity,
  roomId: string,
  guest: Identity,
  index = 0,
): Promise<string> {
  const token = await signFrame(creator, {
    v: 1,
    type: 'member',
    roomId,
    inviteId: `round1-invite-${index}`,
    guestKeyId: guest.keyId,
    memberId: `round1-member-${index}`,
    alias: `round1-guest-${index}`,
    reservationId: `round1-reservation-${index}`,
  });
  await service.handle(creatorSocket, { type: 'authorize', token });
  return token;
}

async function offerToken(
  creator: Identity,
  roomId: string,
  guest: Identity,
  guestConnectionId: string,
): Promise<string> {
  return signFrame(creator, {
    v: 1,
    type: 'offer',
    roomId,
    attemptId: 'round1-attempt',
    fromKeyId: creator.keyId,
    toKeyId: guest.keyId,
    fromConnectionId: 'creator',
    toConnectionId: guestConnectionId,
    sdp: 'v=0\r\n',
  });
}

function delayedVerifier(): {
  options: Pick<RoomServiceOptions, 'verifyFrame'>;
  pause(): Promise<void>;
  release(): void;
} {
  let paused = false;
  let releaseGate: (() => void) | undefined;
  let startedResolve: (() => void) | undefined;
  const started = new Promise<void>((resolve) => {
    startedResolve = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  const options = {
    verifyFrame: async (
      token: string,
      key: JsonWebKey,
    ): Promise<SignedFrame> => {
      if (paused) {
        startedResolve?.();
        await gate;
      }
      const { verifyFrame } = await import('@msginq/protocol');
      return verifyFrame(token, key);
    },
  };
  return {
    options,
    pause: async () => {
      paused = true;
      await started;
    },
    release: () => {
      releaseGate?.();
    },
  };
}

const servers: SignalServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

describe('Task 2 round 1 state-machine regressions', () => {
  it('revalidates a creator socket after asynchronous reservation verification', async () => {
    let now = 1_000;
    const delayed = delayedVerifier();
    const service = createRoomService({
      now: () => now,
      ...delayed.options,
    });
    const creator = await createIdentity();
    const creatorSocket = connection('creator');
    const roomId = await authenticate(service, creatorSocket, creator, 'open');
    const guest = await createIdentity();
    const token = await signFrame(creator, {
      v: 1,
      type: 'seat-reservation',
      roomId,
      inviteId: 'interrupted-invite',
      guestKeyId: guest.keyId,
      reservationId: 'interrupted-reservation',
    });

    const operation = service.handle(creatorSocket, { type: 'reserve', token });
    await delayed.pause();
    service.disconnect(creatorSocket.id);
    now += 1;
    delayed.release();
    await operation;

    expect(service.snapshot(roomId)).toMatchObject({
      guestSlots: 0,
      accepting: false,
    });
    expect(count(creatorSocket, 'seat-pending')).toBe(0);
  });

  it('keeps the existing guest routed when a replacement fails key proof', async () => {
    const service = createRoomService({ now: () => 2_000 });
    const creator = await createIdentity();
    const creatorSocket = connection('creator');
    const roomId = await authenticate(service, creatorSocket, creator, 'open');
    const guest = await createIdentity();
    await reserve(service, creatorSocket, creator, roomId, guest);
    const first = connection('guest-first');
    await authenticate(service, first, guest, 'join', roomId);
    await authorize(service, creatorSocket, creator, roomId, guest);

    const replacement = connection('guest-replacement');
    await service.handle(replacement, {
      type: 'join',
      roomId,
      inviteId: 'round1-invite-0',
      publicKey: guest.publicKey,
    });
    const challenge = last(replacement, 'socket-challenge');
    const wrongIdentity = await createIdentity();
    const wrongProof = await signFrame(wrongIdentity, {
      v: 1,
      type: 'socket-auth',
      roomId,
      connectionId: replacement.id,
      challengeId: String(challenge.challengeId),
      keyId: guest.keyId,
      role: 'guest',
    } as never);
    await service.handle(replacement, {
      type: 'authenticate',
      token: wrongProof,
    });

    await service.handle(creatorSocket, {
      type: 'signal',
      token: await offerToken(creator, roomId, guest, first.id),
    });
    expect(count(first, 'signal')).toBe(1);
    expect(count(replacement, 'signal')).toBe(0);
  });

  it('replaces a guest only after successful authenticated reconnect', async () => {
    const service = createRoomService({ now: () => 3_000 });
    const creator = await createIdentity();
    const creatorSocket = connection('creator');
    const roomId = await authenticate(service, creatorSocket, creator, 'open');
    const guest = await createIdentity();
    await reserve(service, creatorSocket, creator, roomId, guest);
    const first = connection('guest-first');
    await authenticate(service, first, guest, 'join', roomId);
    await authorize(service, creatorSocket, creator, roomId, guest);

    const replacement = connection('guest-replacement');
    await authenticate(service, replacement, guest, 'join', roomId);
    await service.handle(creatorSocket, {
      type: 'signal',
      token: await offerToken(creator, roomId, guest, replacement.id),
    });
    expect(count(first, 'signal')).toBe(0);
    expect(count(replacement, 'signal')).toBe(1);
    expect(first.closed).toContainEqual({
      code: 4001,
      reason: 'connection replaced',
    });
  });

  it('rejects late heartbeat and late member activation', async () => {
    let now = 4_000;
    const delayed = delayedVerifier();
    const service = createRoomService({
      now: () => now,
      ...delayed.options,
    });
    const creator = await createIdentity();
    const creatorSocket = connection('creator');
    const roomId = await authenticate(service, creatorSocket, creator, 'open');
    const guest = await createIdentity();
    await reserve(service, creatorSocket, creator, roomId, guest);
    const guestSocket = connection('guest');
    await authenticate(service, guestSocket, guest, 'join', roomId);
    const member = await signFrame(creator, {
      v: 1,
      type: 'member',
      roomId,
      inviteId: 'round1-invite-0',
      guestKeyId: guest.keyId,
      memberId: 'round1-member-0',
      alias: 'round1-guest-0',
      reservationId: 'round1-reservation-0',
    });

    const activation = service.handle(creatorSocket, {
      type: 'authorize',
      token: member,
    });
    await delayed.pause();
    now += 15_001;
    delayed.release();
    await activation;
    expect(service.snapshot(roomId)).toMatchObject({
      guestSlots: 0,
      activeClaims: 0,
    });
    expect(count(guestSocket, 'guest-admitted')).toBe(0);

    now += 1_800_001;
    await service.handle(creatorSocket, { type: 'heartbeat' });
    expect(service.snapshot(roomId)).toMatchObject({
      status: 'ended',
      guestSlots: 0,
      activeClaims: 0,
      pendingClaims: 0,
    });
    expect(count(creatorSocket, 'heartbeat-ack')).toBe(0);
  });

  it('does not activate a pending claim after its owner disconnects', async () => {
    let now = 5_000;
    const delayed = delayedVerifier();
    const service = createRoomService({
      now: () => now,
      ...delayed.options,
    });
    const creator = await createIdentity();
    const creatorSocket = connection('creator');
    const roomId = await authenticate(service, creatorSocket, creator, 'open');
    const guest = await createIdentity();
    await reserve(service, creatorSocket, creator, roomId, guest);
    const guestSocket = connection('guest');
    await authenticate(service, guestSocket, guest, 'join', roomId);
    const member = await authorizeTokenOnly(creator, roomId, guest);

    const activation = service.handle(creatorSocket, {
      type: 'authorize',
      token: member,
    });
    await delayed.pause();
    service.disconnect(guestSocket.id);
    delayed.release();
    await activation;

    expect(service.snapshot(roomId)).toMatchObject({
      activeClaims: 0,
      pendingClaims: 1,
    });
  });

  it('rejects unsigned room-end, offer and answer inputs', async () => {
    const service = createRoomService({ now: () => 6_000 });
    const creator = await createIdentity();
    const creatorSocket = connection('creator');
    const roomId = await authenticate(service, creatorSocket, creator, 'open');
    const guest = await createIdentity();
    await reserve(service, creatorSocket, creator, roomId, guest);
    const guestSocket = connection('guest');
    await authenticate(service, guestSocket, guest, 'join', roomId);
    await authorize(service, creatorSocket, creator, roomId, guest);
    const base = {
      v: 1 as const,
      roomId,
      attemptId: 'unsigned-attempt',
      fromKeyId: creator.keyId,
      toKeyId: guest.keyId,
      sdp: 'v=0\r\n',
    };

    await service.handle(creatorSocket, {
      v: 1,
      type: 'room-end',
      roomId,
      creatorKeyId: creator.keyId,
    } as never);
    await service.handle(creatorSocket, { ...base, type: 'offer' } as never);
    await service.handle(creatorSocket, {
      ...base,
      type: 'answer',
      offerHash: 'A'.repeat(43),
    } as never);

    expect(service.snapshot(roomId)).toMatchObject({ status: 'open' });
    expect(count(guestSocket, 'signal')).toBe(0);
  });

  it('routes introduction, challenge and opaque proof before reservation without refresh access', async () => {
    const service = createRoomService({ now: () => 7_000 });
    const creator = await createIdentity();
    const creatorSocket = connection('creator');
    const roomId = await authenticate(service, creatorSocket, creator, 'open');
    const guest = await createIdentity();
    const guestSocket = connection('guest');

    await service.handle(guestSocket, {
      type: 'join',
      roomId,
      inviteId: 'round1-invite-0',
      publicKey: guest.publicKey,
    });
    const introduction = last(creatorSocket, 'guest-introduction');
    expect(introduction).toMatchObject({
      roomId,
      guestKeyId: guest.keyId,
      connectionId: guestSocket.id,
    });
    expect(count(guestSocket, 'turn')).toBe(0);

    const challenge = await signFrame(creator, {
      v: 1,
      type: 'join-challenge',
      roomId,
      inviteId: 'round1-invite-0',
      challengeId: 'intro-challenge',
      guestKeyId: guest.keyId,
    });
    await service.handle(creatorSocket, {
      type: 'challenge',
      connectionId: guestSocket.id,
      token: challenge,
    });
    expect(last(guestSocket, 'join-challenge').token).toBe(challenge);

    await service.handle(guestSocket, {
      type: 'proof',
      token: 'opaque-proof-token',
    } as never);
    expect(last(creatorSocket, 'join-proof')).toMatchObject({
      roomId,
      guestKeyId: guest.keyId,
      connectionId: guestSocket.id,
      token: 'opaque-proof-token',
    });
    expect(JSON.stringify(creatorSocket.sent)).not.toContain('invite-secret');

    await reserve(
      service,
      creatorSocket,
      creator,
      roomId,
      guest,
      0,
      guestSocket.id,
    );
    await authenticate(service, guestSocket, guest, 'join', roomId);
    await authorize(service, creatorSocket, creator, roomId, guest);
    expect(count(guestSocket, 'guest-admitted')).toBe(1);
  });
});

async function authorizeTokenOnly(
  creator: Identity,
  roomId: string,
  guest: Identity,
): Promise<string> {
  return signFrame(creator, {
    v: 1,
    type: 'member',
    roomId,
    inviteId: 'round1-invite-0',
    guestKeyId: guest.keyId,
    memberId: 'round1-member-0',
    alias: 'round1-guest-0',
    reservationId: 'round1-reservation-0',
  });
}

describe('Task 2 round 1 network budgets', () => {
  it('bounds total sockets, pre-authentication lifetime and invalid-json work', async () => {
    const signal = createSignalServer({
      origin: 'http://chat.example.test',
      maxConnections: 1,
      preAuthLifetimeMs: 25,
      maxInboundMessagesPerWindow: 2,
    });
    servers.push(signal);
    const address = await signal.listen(0, '127.0.0.1');
    const first = new WebSocket(`ws://127.0.0.1:${address.port}/signal`, {
      origin: 'http://chat.example.test',
    });
    const firstClosed = new Promise<void>((resolve) => { first.once('close', () => resolve()); });
    await new Promise<void>((resolve, reject) => {
      first.once('open', () => resolve());
      first.once('error', reject);
    });
    const second = new WebSocket(`ws://127.0.0.1:${address.port}/signal`, {
      origin: 'http://chat.example.test',
    });
    await new Promise<void>((resolve) => {
      second.once('close', () => resolve());
      second.once('error', () => resolve());
    });
    first.send('{');
    first.send('{');
    first.send('{');
    await firstClosed;
    expect(first.readyState).toBe(WebSocket.CLOSED);

    // The server may release the first socket a moment after the client sees it close.
    const connectAndWait = () => new Promise<boolean>((resolve) => {
      let opened = false;
      const third = new WebSocket(`ws://127.0.0.1:${address.port}/signal`, {
        origin: 'http://chat.example.test',
      });
      third.once('open', () => { opened = true; });
      third.on('error', () => resolve(false));
      third.once('close', () => resolve(opened));
    });
    await expect.poll(connectAndWait, { timeout: 3_000 }).toBe(true);
  });

  it('bounds outbound queues and reclaims a closed socket for churn', async () => {
    const signal = createSignalServer({
      origin: 'http://chat.example.test',
      maxConnections: 1,
      maxOutboundBytes: 1,
      preAuthLifetimeMs: 1_000,
    });
    servers.push(signal);
    const address = await signal.listen(0, '127.0.0.1');
    const first = new WebSocket(`ws://127.0.0.1:${address.port}/signal`, {
      origin: 'http://chat.example.test',
    });
    await new Promise<void>((resolve, reject) => {
      first.once('open', () => resolve());
      first.once('error', reject);
    });
    const firstClosed = new Promise<void>((resolve) => {
      first.once('close', () => resolve());
      first.once('error', () => resolve());
    });
    first.send('{');
    await firstClosed;

    const connect = () => new Promise<WebSocket | undefined>((resolve) => {
      const socket = new WebSocket(`ws://127.0.0.1:${address.port}/signal`, {
        origin: 'http://chat.example.test',
      });
      socket.once('open', () => resolve(socket));
      socket.on('error', () => resolve(undefined));
    });
    let second: WebSocket | undefined;
    await expect.poll(async () => (second = await connect()) !== undefined, { timeout: 3_000 }).toBe(true);
    if (!second) return;
    second.close();
    await new Promise<void>((resolve) => second!.once('close', () => resolve()));
  });
});
