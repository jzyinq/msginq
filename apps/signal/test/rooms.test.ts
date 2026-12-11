import { describe, expect, it, vi } from 'vitest';

import {
  createIdentity,
  maxRoomSize,
  signFrame,
  type Identity,
} from '@msginq/protocol';

import { createRoomService, type SignalCommand } from '../src/rooms';
import { connection, messagesOf, type TestConnection } from './helpers';

function lastMessage(connection: TestConnection): Record<string, unknown> {
  // Presence lists follow other replies and have tests of their own.
  const message = connection.sent.filter((item) => item.type !== 'presence').at(-1);
  expect(message).toBeTruthy();
  expect(typeof message).toBe('object');
  return message as Record<string, unknown>;
}

async function authenticate(
  service: ReturnType<typeof createRoomService>,
  socket: TestConnection,
  identity: Identity,
  action: 'open' | 'resume' | 'join',
  roomId?: string,
  inviteId = 'invite-0',
): Promise<string> {
  const command: SignalCommand =
    action === 'open'
      ? { type: 'open', publicKey: identity.publicKey }
      : action === 'resume'
        ? {
            type: 'resume',
            roomId: roomId ?? '',
            publicKey: identity.publicKey,
          }
      : {
          type: 'join',
          roomId: roomId ?? '',
          inviteId,
          publicKey: identity.publicKey,
        };
  await service.handle(socket, command);

  const challenge = lastMessage(socket);
  expect(challenge.type).toBe('socket-challenge');
  const token = await signFrame(identity, {
    v: 1,
    type: 'socket-auth',
    roomId: String(challenge.roomId),
    connectionId: socket.id,
    challengeId: String(challenge.challengeId),
    keyId: identity.keyId,
    role: action === 'join' ? 'guest' : 'creator',
  } as never);
  await service.handle(socket, { type: 'authenticate', token });

  const result =
    action === 'open'
      ? messagesOf(socket, 'room-opened').at(-1)
      : action === 'resume'
        ? messagesOf(socket, 'room-resumed').at(-1)
        : messagesOf(socket, 'guest-connected').at(-1);
  expect(result).toBeTruthy();
  expect(result?.type).toBe(
    action === 'open'
      ? 'room-opened'
      : action === 'resume'
        ? 'room-resumed'
        : 'guest-connected',
  );
  return String(result?.roomId);
}

async function reservationToken(
  creator: Identity,
  roomId: string,
  guest: Identity,
  index: number,
): Promise<string> {
  return signFrame(creator, {
    v: 1,
    type: 'seat-reservation',
    roomId,
    inviteId: `invite-${index}`,
    guestKeyId: guest.keyId,
    reservationId: `reservation-${index}`,
  });
}

async function memberToken(
  creator: Identity,
  roomId: string,
  guest: Identity,
  index: number,
): Promise<string> {
  return signFrame(creator, {
    v: 1,
    type: 'member',
    roomId,
    inviteId: `invite-${index}`,
    guestKeyId: guest.keyId,
    memberId: `member-${index}`,
    alias: `guest-${index}`,
    reservationId: `reservation-${index}`,
  });
}

describe('in-memory signaling rooms', () => {
  it('issues hosted TURN asynchronously without blocking other rooms', async () => {
    let resolve!: (servers: RTCIceServer[]) => void;
    const pending = new Promise<RTCIceServer[]>((r) => { resolve = r; });
    const issuer = () => pending;
    const service = createRoomService({ now: () => 2_000, turnIssuer: issuer });
    const creator = await createIdentity();
    const socket = connection('hosted-creator');
    const roomId = await authenticate(service, socket, creator, 'open');
    await service.handle(socket, { type: 'heartbeat' });
    expect(messagesOf(socket, 'heartbeat-ack')).toHaveLength(1);
    const other = connection('other-creator');
    await authenticate(service, other, await createIdentity(), 'open');
    expect(messagesOf(socket, 'turn')).toHaveLength(0);
    resolve([{ urls: 'turn:example.test', username: 'u', credential: 'p' }]);
    await vi.waitFor(() => expect(messagesOf(socket, 'turn')).toHaveLength(1));
    expect(messagesOf(socket, 'turn')[0].roomId).toBe(roomId);
  });

  it('caches hosted credentials and bounds failures without exposing provider errors', async () => {
    let now = 2_000;
    const servers = [{ urls: 'turn:example.test', username: 'u', credential: 'p' }];
    const issuer = vi.fn().mockResolvedValueOnce(servers).mockRejectedValue(new Error('secret'));
    const service = createRoomService({ now: () => now, turnIssuer: issuer, creatorLeaseLifetimeMs: 600_000 });
    const socket = connection('cached-creator');
    await authenticate(service, socket, await createIdentity(), 'open');
    await vi.waitFor(() => expect(messagesOf(socket, 'turn')).toHaveLength(1));
    expect(messagesOf(socket, 'turn')[0].validForMs).toBe(600_000);
    now += 1_234;
    await service.handle(socket, { type: 'refresh' });
    expect(messagesOf(socket, 'turn')).toHaveLength(2);
    expect(messagesOf(socket, 'turn')[1].validForMs).toBe(598_766);
    expect(issuer).toHaveBeenCalledTimes(1);
    now += 540_000;
    await service.handle(socket, { type: 'refresh' });
    await vi.waitFor(() => expect(messagesOf(socket, 'turn-unavailable')).toHaveLength(1));
    await service.handle(socket, { type: 'refresh' });
    expect(issuer).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(socket.sent)).not.toContain('secret');
    now += 5_000;
    await service.handle(socket, { type: 'refresh' });
    await vi.waitFor(() => expect(issuer).toHaveBeenCalledTimes(3));
  });

  it('never sends a pending issuance to a replaced authenticated guest', async () => {
    let resolve!: (servers: RTCIceServer[]) => void;
    const deferred = new Promise<RTCIceServer[]>((r) => { resolve = r; });
    const servers = [{ urls: 'turn:example.test', username: 'u', credential: 'p' }];
    const issuer = vi.fn().mockResolvedValueOnce(servers).mockReturnValueOnce(deferred).mockResolvedValue(servers);
    const service = createRoomService({ now: () => 1_000, turnIssuer: issuer });
    const creator = await createIdentity();
    const guest = await createIdentity();
    const owner = connection('owner');
    const roomId = await authenticate(service, owner, creator, 'open');
    const prospect = connection('prospect');
    await service.handle(prospect, { type: 'join', roomId, inviteId: 'invite-0', publicKey: guest.publicKey });
    expect(issuer).toHaveBeenCalledTimes(1);
    await service.handle(owner, { type: 'reserve', token: await reservationToken(creator, roomId, guest, 0) });
    const first = connection('guest-first');
    await authenticate(service, first, guest, 'join', roomId);
    await service.handle(owner, { type: 'authorize', token: await memberToken(creator, roomId, guest, 0) });
    const replacement = connection('guest-replacement');
    await authenticate(service, replacement, guest, 'join', roomId);
    expect(messagesOf(replacement, 'turn-unavailable')).toHaveLength(1);
    resolve(servers);
    await vi.waitFor(() => expect(issuer).toHaveBeenCalledTimes(2));
    await new Promise((r) => setTimeout(r, 10));
    expect(messagesOf(first, 'turn')).toHaveLength(0);
    expect(messagesOf(replacement, 'turn')).toHaveLength(0);
    await service.handle(replacement, { type: 'refresh' });
    await vi.waitFor(() => expect(messagesOf(replacement, 'turn')).toHaveLength(1));
  });

  it('rejects simultaneous local and hosted TURN configuration', () => {
    expect(() => createRoomService({
      turn: { urls: 'turn:example.test', sharedSecret: 'x' },
      turnIssuer: async () => [],
    })).toThrow();
  });

  it('caps provider calls globally and drops results after disconnect', async () => {
    let resolve!: (servers: RTCIceServer[]) => void;
    const pending = new Promise<RTCIceServer[]>((r) => { resolve = r; });
    const issuer = vi.fn(() => pending);
    const service = createRoomService({ now: () => 1_000, turnIssuer: issuer });
    const sockets: TestConnection[] = [];
    for (let i = 0; i < 33; i++) {
      const socket = connection(`creator-${i}`);
      sockets.push(socket);
      await authenticate(service, socket, await createIdentity(), 'open');
    }
    expect(issuer).toHaveBeenCalledTimes(32);
    expect(messagesOf(sockets[32], 'turn-unavailable')).toHaveLength(1);
    service.disconnect(sockets[0].id);
    resolve([{ urls: 'turn:example.test', username: 'u', credential: 'p' }]);
    await vi.waitFor(() => expect(messagesOf(sockets[1], 'turn')).toHaveLength(1));
    expect(messagesOf(sockets[0], 'turn')).toHaveLength(0);
    await service.handle(sockets[32], { type: 'refresh' });
    await vi.waitFor(() => expect(messagesOf(sockets[32], 'turn')).toHaveLength(1));
  });
  it('server_allocates_room_id', async () => {
    const service = createRoomService({ now: () => 1_000 });
    const creator = await createIdentity();
    const socket = connection('creator-1');

    const roomId = await authenticate(service, socket, creator, 'open');

    expect(roomId).toEqual(expect.any(String));
    expect(roomId).not.toBe('client-selected-room');
    expect(messagesOf(socket, 'room-opened').at(-1)?.creatorKeyId).toBe(
      creator.keyId,
    );
    expect(service.snapshot(roomId)).toMatchObject({
      roomId,
      creatorKeyId: creator.keyId,
      guestSlots: 0,
      status: 'open',
    });
  });

  it('binds TURN refresh credentials to the authenticated room and socket', async () => {
    const service = createRoomService({
      now: () => 2_123,
      turn: {
        urls: 'turn:turn.example.test:3478',
        sharedSecret: 'shared-secret',
      },
    });
    const creator = await createIdentity();
    const socket = connection('creator-socket');
    const roomId = await authenticate(service, socket, creator, 'open');
    const turn = messagesOf(socket, 'turn').at(-1);
    expect(turn).toBeTruthy();
    expect(turn?.roomId).toBe(roomId);
    expect(turn?.validForMs).toBe(599_877);
    expect((turn?.servers as Array<{ username: string }>)[0]?.username).toContain(
      `:${roomId}.${socket.id}.${creator.keyId}`,
    );

    await service.handle(socket, { type: 'refresh' });
    expect(messagesOf(socket, 'turn')).toHaveLength(2);
    expect(messagesOf(socket, 'turn')[1].validForMs).toBe(599_877);
  });

  it('caches local TURN credentials and reuses them across a reconnect', async () => {
    let now = 2_000;
    const service = createRoomService({
      now: () => now,
      turn: { urls: 'turn:turn.example.test:3478', sharedSecret: 'shared-secret' },
    });
    const creator = await createIdentity();
    const first = connection('creator-first');
    const roomId = await authenticate(service, first, creator, 'open');
    const firstGrant = messagesOf(first, 'turn').at(-1);
    expect(firstGrant).toBeTruthy();
    expect(firstGrant?.validForMs).toBe(600_000);

    // While the grant is fresh, a reconnecting socket of the same identity
    // receives the very same credentials. The client compares them, sees no
    // change, and does not rotate signaling a second time for a grant that did
    // not really change.
    now += 1_000;
    const replacement = connection('creator-replacement');
    await authenticate(service, replacement, creator, 'resume', roomId);
    const reusedGrant = messagesOf(replacement, 'turn').at(-1);
    expect(reusedGrant).toBeTruthy();
    expect(reusedGrant?.servers).toEqual(firstGrant?.servers);
    expect(reusedGrant?.validForMs).toBe(599_000);

    // With less than a minute of the grant left, the next socket is issued its
    // own credentials bound to its own connection.
    now += 545_000;
    const stale = connection('creator-stale');
    await authenticate(service, stale, creator, 'resume', roomId);
    const staleGrant = messagesOf(stale, 'turn').at(-1);
    expect(staleGrant).toBeTruthy();
    expect(staleGrant?.servers).not.toEqual(firstGrant?.servers);
  });

  it('issues fresh local credentials for a refresh of the socket holding the grant', async () => {
    let now = 2_000;
    const service = createRoomService({
      now: () => now,
      turn: { urls: 'turn:turn.example.test:3478', sharedSecret: 'shared-secret' },
    });
    const creator = await createIdentity();
    const socket = connection('refresh-socket');
    const roomId = await authenticate(service, socket, creator, 'open');
    const first = messagesOf(socket, 'turn').at(-1);
    expect(first).toBeTruthy();

    // A refresh asks for credentials newer than the ones the socket holds, so
    // a still-fresh cache entry must not be re-sent: the grant issued is
    // bound to the new credential second and differs from the first.
    now = 3_000;
    await service.handle(socket, { type: 'refresh' });
    const refreshed = messagesOf(socket, 'turn').at(-1);
    expect(refreshed).toBeTruthy();
    expect(refreshed?.servers).not.toEqual(first?.servers);
    expect(refreshed?.validForMs).toBe(600_000);

    // A replacement socket of the same identity reuses the grant the refresh
    // just issued instead of minting yet another per-socket one.
    const replacement = connection('refresh-replacement');
    await authenticate(service, replacement, creator, 'resume', roomId);
    const reused = messagesOf(replacement, 'turn').at(-1);
    expect(reused).toBeTruthy();
    expect(reused?.servers).toEqual(refreshed?.servers);
  });

  it('reuses the cached local TURN grant when a guest reconnects on its claim', async () => {
    let now = 2_000;
    const service = createRoomService({
      now: () => now,
      turn: { urls: 'turn:turn.example.test:3478', sharedSecret: 'shared-secret' },
    });
    const creator = await createIdentity();
    const guest = await createIdentity();
    const owner = connection('turn-owner');
    const roomId = await authenticate(service, owner, creator, 'open');
    const prospect = connection('turn-prospect');
    await service.handle(prospect, { type: 'join', roomId, inviteId: 'invite-0', publicKey: guest.publicKey });
    await service.handle(owner, { type: 'reserve', token: await reservationToken(creator, roomId, guest, 0) });
    const first = connection('turn-guest-first');
    await authenticate(service, first, guest, 'join', roomId);
    await service.handle(owner, { type: 'authorize', token: await memberToken(creator, roomId, guest, 0) });
    const firstGrant = messagesOf(first, 'turn').at(-1);
    expect(firstGrant).toBeTruthy();

    // The guest reconnects on the same claim and is handed the cached grant.
    now += 1_000;
    const replacement = connection('turn-guest-replacement');
    await authenticate(service, replacement, guest, 'join', roomId);
    const reusedGrant = messagesOf(replacement, 'turn').at(-1);
    expect(reusedGrant).toBeTruthy();
    expect(reusedGrant?.servers).toEqual(firstGrant?.servers);
  });

  it('bounds local and hosted validity to positive integer lifetimes', async () => {
    let now = 2_123.75;
    const localService = createRoomService({
      now: () => now,
      turn: { urls: 'turn:turn.example.test:3478', sharedSecret: 'shared-secret' },
    });
    const local = connection('fractional-local');
    await authenticate(localService, local, await createIdentity(), 'open');
    expect(messagesOf(local, 'turn')[0].validForMs).toBe(599_876);

    now = 2_123.75;
    const hostedService = createRoomService({
      now: () => now,
      turnIssuer: async () => [{ urls: 'turn:example.test', username: 'u', credential: 'p' }],
    });
    const hosted = connection('fractional-hosted');
    await authenticate(hostedService, hosted, await createIdentity(), 'open');
    await vi.waitFor(() => expect(messagesOf(hosted, 'turn')).toHaveLength(1));
    expect(messagesOf(hosted, 'turn')[0].validForMs).toBe(600_000);
    let resolve!: (servers: RTCIceServer[]) => void;
    const pending = new Promise<RTCIceServer[]>((r) => { resolve = r; });
    now = 3_000;
    const delayedService = createRoomService({ now: () => now, turnIssuer: () => pending });
    const delayed = connection('delayed-hosted');
    await authenticate(delayedService, delayed, await createIdentity(), 'open');
    now = 0;
    resolve([{ urls: 'turn:example.test', username: 'u', credential: 'p' }]);
    await vi.waitFor(() => expect(messagesOf(delayed, 'turn')).toHaveLength(1));
    expect(messagesOf(delayed, 'turn')[0].validForMs).toBe(600_000);
    const messages = [
      ...messagesOf(local, 'turn'),
      ...messagesOf(hosted, 'turn'),
      ...messagesOf(delayed, 'turn'),
    ];
    for (const message of messages) {
      expect(Number.isSafeInteger(message.validForMs)).toBe(true);
      expect(message.validForMs).toBeGreaterThan(0);
      expect(message.validForMs).toBeLessThanOrEqual(600_000);
    }
  });

  it('pending_claims_and_reconnect_reserve_every_guest_slot', async () => {
    let now = 10_000;
    const service = createRoomService({ now: () => now });
    const creator = await createIdentity();
    const creatorSocket = connection('creator-1');
    const roomId = await authenticate(service, creatorSocket, creator, 'open');
    const guestLimit = maxRoomSize - 1;
    const guests = await Promise.all(
      Array.from({ length: maxRoomSize }, () => createIdentity()),
    );

    for (const [index, guest] of guests.slice(0, guestLimit).entries()) {
      const token = await reservationToken(creator, roomId, guest, index);
      await service.handle(creatorSocket, { type: 'reserve', token });
      expect(lastMessage(creatorSocket).type).toBe('seat-pending');
    }

    const extra = await reservationToken(creator, roomId, guests[guestLimit], guestLimit);
    await service.handle(creatorSocket, { type: 'reserve', token: extra });
    expect(lastMessage(creatorSocket)).toMatchObject({ type: 'room-full' });

    const retry = await reservationToken(creator, roomId, guests[0], 0);
    await service.handle(creatorSocket, { type: 'reserve', token: retry });
    expect(lastMessage(creatorSocket).type).toBe('seat-pending');
    expect(service.snapshot(roomId)).toMatchObject({ guestSlots: guestLimit });

    const guestSockets: TestConnection[] = [];
    for (const [index, guest] of guests.slice(0, guestLimit).entries()) {
      const guestSocket = connection(`guest-${index}`);
      guestSockets.push(guestSocket);
      await authenticate(
        service,
        guestSocket,
        guest,
        'join',
        roomId,
        `invite-${index}`,
      );
      const admission = await memberToken(creator, roomId, guest, index);
      await service.handle(creatorSocket, { type: 'authorize', token: admission });
      expect(messagesOf(guestSocket, 'guest-admitted')).toHaveLength(1);
    }

    service.disconnect(guestSockets[0].id);
    now += 1_799_000;
    service.sweep(now);
    expect(service.snapshot(roomId)).toMatchObject({ guestSlots: guestLimit });

    const retrySocket = connection('guest-0-reconnect');
    await authenticate(service, retrySocket, guests[0], 'join', roomId);
    expect(messagesOf(retrySocket, 'guest-connected')).toHaveLength(1);
    expect(service.snapshot(roomId)).toMatchObject({ guestSlots: guestLimit });
  });

  it('unreachable_creator_and_signed_end_stop_admission', async () => {
    let now = 20_000;
    const service = createRoomService({ now: () => now });
    const creator = await createIdentity();
    const creatorSocket = connection('creator-1');
    const roomId = await authenticate(service, creatorSocket, creator, 'open');
    const guest = await createIdentity();
    const guestSocket = connection('guest-1');

    service.disconnect(creatorSocket.id);
    await service.handle(guestSocket, {
      type: 'join',
      roomId,
      inviteId: 'unavailable-invite',
      publicKey: guest.publicKey,
    });
    expect(lastMessage(guestSocket)).toMatchObject({
      type: 'creator-unavailable',
      roomId,
    });

    now += 1_800_001;
    service.sweep(now);
    expect(service.snapshot(roomId)).toMatchObject({ status: 'ended' });

    const secondCreatorSocket = connection('creator-2');
    const secondCreator = await createIdentity();
    const secondRoomId = await authenticate(
      service,
      secondCreatorSocket,
      secondCreator,
      'open',
    );
    const endToken = await signFrame(secondCreator, {
      v: 1,
      type: 'room-end',
      roomId: secondRoomId,
      creatorKeyId: secondCreator.keyId,
    });
    await service.handle(secondCreatorSocket, { type: 'signal', token: endToken });
    expect(service.snapshot(secondRoomId)).toMatchObject({ status: 'ended' });
    const heartbeatsAfterEnd = messagesOf(secondCreatorSocket, 'heartbeat').length;
    service.sweep(now + 5_000);
    expect(messagesOf(secondCreatorSocket, 'heartbeat')).toHaveLength(
      heartbeatsAfterEnd,
    );

    const afterEnd = connection('guest-after-end');
    await service.handle(afterEnd, {
      type: 'join',
      roomId: secondRoomId,
      inviteId: 'after-end-invite',
      publicKey: guest.publicKey,
    });
    expect(lastMessage(afterEnd)).toMatchObject({
      type: 'room-ended',
      roomId: secondRoomId,
    });
  });

  it('restart_does_not_restore_room', async () => {
    const creator = await createIdentity();
    const first = createRoomService({ now: () => 30_000 });
    const firstSocket = connection('creator-1');
    const oldRoomId = await authenticate(first, firstSocket, creator, 'open');

    const restarted = createRoomService({ now: () => 30_000 });
    const guest = await createIdentity();
    const guestSocket = connection('guest-1');
    await restarted.handle(guestSocket, {
      type: 'join',
      roomId: oldRoomId,
      inviteId: 'restarted-invite',
      publicKey: guest.publicKey,
    });

    expect(lastMessage(guestSocket)).toMatchObject({
      type: 'room-not-found',
      roomId: oldRoomId,
    });
    expect(restarted.snapshot(oldRoomId)).toBeNull();

    const newCreator = await createIdentity();
    const newSocket = connection('creator-2');
    const newRoomId = await authenticate(
      restarted,
      newSocket,
      newCreator,
      'open',
      oldRoomId,
    );
    expect(newRoomId).not.toBe(oldRoomId);
  });

  it('heartbeats extend only a live creator lease', async () => {
    let now = 40_000;
    const service = createRoomService({ now: () => now });
    const creator = await createIdentity();
    const creatorSocket = connection('creator-1');
    const roomId = await authenticate(service, creatorSocket, creator, 'open');

    now += 5_000;
    service.sweep(now);
    expect(messagesOf(creatorSocket, 'heartbeat')).toHaveLength(1);
    await service.handle(creatorSocket, { type: 'heartbeat' });

    now += 1_799_000;
    service.sweep(now);
    // The socket is given up after four missed heartbeats, the room is not.
    expect(service.snapshot(roomId)).toMatchObject({
      status: 'open',
      creatorReachable: false,
    });

    now += 1_801_000;
    service.sweep(now);
    expect(service.snapshot(roomId)).toMatchObject({ status: 'ended' });
  });

  it('does not refresh an expired creator lease', async () => {
    let now = 55_000;
    const service = createRoomService({ now: () => now });
    const creator = await createIdentity();
    const creatorSocket = connection('creator-1');
    const roomId = await authenticate(service, creatorSocket, creator, 'open');

    now += 1_800_001;
    await service.handle(creatorSocket, { type: 'refresh' });
    expect(lastMessage(creatorSocket)).toMatchObject({
      type: 'room-ended',
      roomId,
    });
    expect(service.snapshot(roomId)).toMatchObject({ status: 'ended' });
  });

  it('does not allocate or activate seats after the creator lease expires', async () => {
    let now = 60_000;
    const service = createRoomService({ now: () => now });
    const creator = await createIdentity();
    const creatorSocket = connection('creator-1');
    const roomId = await authenticate(service, creatorSocket, creator, 'open');
    const guest = await createIdentity();
    const reservation = await reservationToken(creator, roomId, guest, 0);

    now += 1_800_001;
    await service.handle(creatorSocket, { type: 'reserve', token: reservation });
    expect(lastMessage(creatorSocket)).toMatchObject({
      type: 'room-ended',
      roomId,
    });
    expect(service.snapshot(roomId)).toMatchObject({
      status: 'ended',
      guestSlots: 0,
    });
  });

  it('only the same creator identity can resume its live lease', async () => {
    const now = 70_000;
    const service = createRoomService({ now: () => now });
    const creator = await createIdentity();
    const creatorSocket = connection('creator-1');
    const roomId = await authenticate(service, creatorSocket, creator, 'open');
    service.disconnect(creatorSocket.id);

    const wrongSocket = connection('wrong-creator');
    const wrongCreator = await createIdentity();
    await service.handle(wrongSocket, {
      type: 'resume',
      roomId,
      publicKey: wrongCreator.publicKey,
    });
    expect(lastMessage(wrongSocket)).toMatchObject({
      type: 'creator-key-mismatch',
      roomId,
    });

    const resumedSocket = connection('creator-resume');
    await authenticate(service, resumedSocket, creator, 'resume', roomId);
    expect(service.snapshot(roomId)).toMatchObject({
      creatorReachable: true,
      accepting: true,
    });
  });

  it('updates authenticated guests with the creator connection after resume', async () => {
    const now = 80_000;
    const service = createRoomService({ now: () => now });
    const creator = await createIdentity();
    const creatorSocket = connection('creator-1');
    const roomId = await authenticate(service, creatorSocket, creator, 'open');
    const guest = await createIdentity();
    const guestSocket = connection('guest-1');

    await service.handle(guestSocket, {
      type: 'join',
      roomId,
      inviteId: 'invite-0',
      publicKey: guest.publicKey,
    });
    await service.handle(creatorSocket, {
      type: 'reserve',
      connectionId: guestSocket.id,
      token: await reservationToken(creator, roomId, guest, 0),
    });
    const challenge = lastMessage(guestSocket);
    await service.handle(guestSocket, {
      type: 'authenticate',
      token: await signFrame(guest, {
        v: 1,
        type: 'socket-auth',
        roomId,
        connectionId: guestSocket.id,
        challengeId: String(challenge.challengeId),
        keyId: guest.keyId,
        role: 'guest',
      } as never),
    });
    await service.handle(creatorSocket, {
      type: 'authorize',
      token: await memberToken(creator, roomId, guest, 0),
    });

    service.disconnect(creatorSocket.id);
    const resumedSocket = connection('creator-resume');
    await authenticate(service, resumedSocket, creator, 'resume', roomId);

    expect(messagesOf(guestSocket, 'guest-connected').at(-1)).toMatchObject({
      roomId,
      guestKeyId: guest.keyId,
      creatorConnectionId: resumedSocket.id,
    });
  });

  it('leads from the current invite to its room, and only the creator can change it', async () => {
    const service = createRoomService({ now: () => 85_000 });
    const creator = await createIdentity();
    const creatorSocket = connection('creator-1');
    const roomId = await authenticate(service, creatorSocket, creator, 'open');
    const visitor = connection('visitor');
    const [first, second] = ['a'.repeat(22), 'b'.repeat(22)];
    const lookup = async (inviteId: string) => {
      await service.handle(visitor, { type: 'lookup', inviteId });
      return lastMessage(visitor);
    };
    await service.handle(visitor, { type: 'invite', inviteId: first });
    expect(lastMessage(visitor)).toMatchObject({ type: 'creator-auth-required' });
    expect(await lookup(first)).toMatchObject({ type: 'invite-unknown' });
    await service.handle(creatorSocket, { type: 'invite', inviteId: first });
    expect(await lookup(first)).toMatchObject({ type: 'invite-found', roomId, creatorKey: creator.publicKey });
    await service.handle(creatorSocket, { type: 'invite', inviteId: second });
    expect(await lookup(first)).toMatchObject({ type: 'invite-unknown' });
    const rival = connection('rival');
    await authenticate(service, rival, await createIdentity(), 'open');
    await service.handle(rival, { type: 'invite', inviteId: second });
    expect(lastMessage(rival)).toMatchObject({ type: 'invite-conflict' });
    expect(await lookup('short')).toMatchObject({ type: 'invalid-frame' });
    await service.handle(creatorSocket, { type: 'signal', token: await signFrame(creator, {
      v: 1, type: 'room-end', roomId, creatorKeyId: creator.keyId,
    }) });
    expect(await lookup(second)).toMatchObject({ type: 'room-ended' });
  });

  it('keeps admitted guests connected and informed while the creator is away', async () => {
    const now = 90_000;
    const service = createRoomService({ now: () => now });
    const creator = await createIdentity();
    const creatorSocket = connection('creator-1');
    const roomId = await authenticate(service, creatorSocket, creator, 'open');
    const guest = await createIdentity();
    await service.handle(creatorSocket, { type: 'reserve', token: await reservationToken(creator, roomId, guest, 0) });
    const guestSocket = connection('guest-1');
    await authenticate(service, guestSocket, guest, 'join', roomId);
    expect(messagesOf(guestSocket, 'presence')).toHaveLength(0);
    await service.handle(creatorSocket, { type: 'authorize', token: await memberToken(creator, roomId, guest, 0) });
    const members = (socket: TestConnection) => messagesOf(socket, 'presence').at(-1)?.members;
    expect(members(guestSocket)).toEqual([
      { keyId: creator.keyId, connectionId: 'creator-1', admitted: true },
      { keyId: guest.keyId, connectionId: 'guest-1', admitted: true },
    ]);

    service.disconnect(creatorSocket.id);
    expect(members(guestSocket)).toMatchObject([{ connectionId: null }, { connectionId: 'guest-1' }]);
    const returning = connection('guest-2');
    await authenticate(service, returning, guest, 'join', roomId);
    expect(messagesOf(returning, 'guest-admitted')).toHaveLength(1);
    const newcomer = connection('newcomer');
    const stranger = await createIdentity();
    await service.handle(newcomer, { type: 'join', roomId, inviteId: 'other', publicKey: stranger.publicKey });
    expect(lastMessage(newcomer)).toMatchObject({ type: 'creator-unavailable' });

    const resumed = connection('creator-2');
    await authenticate(service, resumed, creator, 'resume', roomId);
    expect(members(resumed)).toMatchObject([{ connectionId: 'creator-2' }, { connectionId: 'guest-2' }]);
    // A refresh can overtake the closing of the old socket.
    const replacement = connection('creator-3');
    await authenticate(service, replacement, creator, 'resume', roomId);
    expect(members(returning)).toMatchObject([{ connectionId: 'creator-3' }, { connectionId: 'guest-2' }]);
  });

  it('gives up the place of a closed page soon, unless the page is still there', async () => {
    let now = 95_000;
    const service = createRoomService({ now: () => now });
    const creator = await createIdentity();
    const first = connection('creator-1');
    const roomId = await authenticate(service, first, creator, 'open');
    await service.handle(first, { type: 'closing' });
    await service.handle(first, { type: 'heartbeat' });
    service.disconnect(first.id);
    now += 60_000;
    service.sweep(now);
    expect(service.snapshot(roomId)).toMatchObject({ status: 'open' });
    const second = connection('creator-2');
    await authenticate(service, second, creator, 'resume', roomId);
    await service.handle(second, { type: 'closing' });
    service.disconnect(second.id);
    now += 30_000;
    service.sweep(now);
    expect(service.snapshot(roomId)).toMatchObject({ status: 'ended' });
  });

  it('expires uncommitted claims after fifteen seconds and released reconnect slots after thirty', async () => {
    let now = 110_000;
    const service = createRoomService({
      now: () => now,
      creatorLeaseLifetimeMs: 3_600_000,
    });
    const creator = await createIdentity();
    const creatorSocket = connection('creator-1');
    const roomId = await authenticate(service, creatorSocket, creator, 'open');
    const guest = await createIdentity();
    const pending = await reservationToken(creator, roomId, guest, 0);

    await service.handle(creatorSocket, { type: 'reserve', token: pending });
    expect(service.snapshot(roomId)).toMatchObject({
      guestSlots: 1,
      pendingClaims: 1,
    });
    now += 15_000;
    const expiredGuestSocket = connection('guest-expired');
    await service.handle(expiredGuestSocket, {
      type: 'join',
      roomId,
      inviteId: 'expired-invite',
      publicKey: guest.publicKey,
    });
    expect(lastMessage(expiredGuestSocket)).toMatchObject({
      type: 'reservation-required',
      roomId,
    });
    service.sweep(now);
    expect(service.snapshot(roomId)).toMatchObject({
      guestSlots: 0,
      pendingClaims: 0,
    });

    await service.handle(creatorSocket, { type: 'reserve', token: pending });
    const guestSocket = connection('guest-1');
    await authenticate(service, guestSocket, guest, 'join', roomId);
    const admission = await memberToken(creator, roomId, guest, 0);
    await service.handle(creatorSocket, { type: 'authorize', token: admission });
    service.disconnect(guestSocket.id);
    now += 1_800_000;
    await service.handle(creatorSocket, { type: 'heartbeat' });
    service.sweep(now);
    expect(service.snapshot(roomId)).toMatchObject({
      guestSlots: 0,
      reconnectingSlots: 0,
    });
    await service.handle(creatorSocket, { type: 'reserve', token: pending });
    expect(lastMessage(creatorSocket)).toMatchObject({
      type: 'seat-expired',
      roomId,
    });
  });

  it('forwards only bounded signaling frames between authenticated sockets', async () => {
    const service = createRoomService({ now: () => 180_000 });
    const creator = await createIdentity();
    const creatorSocket = connection('creator-1');
    const roomId = await authenticate(service, creatorSocket, creator, 'open');
    const guest = await createIdentity();
    const reservation = await reservationToken(creator, roomId, guest, 0);
    await service.handle(creatorSocket, { type: 'reserve', token: reservation });
    const guestSocket = connection('guest-1');
    await authenticate(service, guestSocket, guest, 'join', roomId);
    await service.handle(creatorSocket, {
      type: 'authorize',
      token: await memberToken(creator, roomId, guest, 0),
    });

    await service.handle(creatorSocket, {
      type: 'signal',
      token: await signFrame(creator, {
        v: 1,
        type: 'offer',
        roomId,
        attemptId: 'attempt-1',
        fromKeyId: creator.keyId,
        toKeyId: guest.keyId,
        fromConnectionId: creatorSocket.id,
        toConnectionId: guestSocket.id,
        sdp: 'v=0\r\n',
      }),
    });
    expect(messagesOf(guestSocket, 'signal')).toHaveLength(1);
    expect(lastMessage(guestSocket)).toMatchObject({
      type: 'signal',
      sourceConnectionId: creatorSocket.id,
      connectionId: guestSocket.id,
    });

    const wrongSource = await signFrame(creator, {
      v: 1,
      type: 'offer',
      roomId,
      attemptId: 'attempt-wrong-source',
      fromKeyId: creator.keyId,
      toKeyId: guest.keyId,
      fromConnectionId: 'creator-retired',
      toConnectionId: guestSocket.id,
      sdp: 'v=0\r\n',
    });
    await service.handle(creatorSocket, {
      type: 'signal',
      token: wrongSource,
    });
    expect(messagesOf(guestSocket, 'signal')).toHaveLength(1);

    const wrongTarget = await signFrame(creator, {
      v: 1,
      type: 'offer',
      roomId,
      attemptId: 'attempt-wrong-target',
      fromKeyId: creator.keyId,
      toKeyId: guest.keyId,
      fromConnectionId: creatorSocket.id,
      toConnectionId: 'guest-replaced',
      sdp: 'v=0\r\n',
    });
    await service.handle(creatorSocket, {
      type: 'signal',
      token: wrongTarget,
    });
    expect(messagesOf(guestSocket, 'signal')).toHaveLength(1);

    await service.handle(creatorSocket, {
      v: 1,
      type: 'chat',
      roomId,
      messageId: 'message-1',
      text: 'not signaling',
    } as never);
    expect(messagesOf(guestSocket, 'signal')).toHaveLength(1);
  });

  it('keeps an initial guest join routable but non-admitted until reservation and authorization', async () => {
    const service = createRoomService({ now: () => 210_000 });
    const creator = await createIdentity();
    const creatorSocket = connection('creator-1');
    const roomId = await authenticate(service, creatorSocket, creator, 'open');
    const guest = await createIdentity();
    const guestSocket = connection('guest-1');

    await service.handle(guestSocket, {
      type: 'join',
      roomId,
      inviteId: 'invite-0',
      publicKey: guest.publicKey,
    });
    expect(lastMessage(guestSocket)).toMatchObject({
      type: 'reservation-required',
      roomId,
    });
    expect(service.snapshot(roomId)).toMatchObject({ guestSlots: 0 });

    await service.handle(creatorSocket, {
      type: 'reserve',
      connectionId: guestSocket.id,
      token: await reservationToken(creator, roomId, guest, 0),
    });
    const challenge = lastMessage(guestSocket);
    expect(challenge.type).toBe('socket-challenge');
    const token = await signFrame(guest, {
      v: 1,
      type: 'socket-auth',
      roomId,
      connectionId: guestSocket.id,
      challengeId: String(challenge.challengeId),
      keyId: guest.keyId,
      role: 'guest',
    } as never);
    await service.handle(guestSocket, { type: 'authenticate', token });
    expect(service.snapshot(roomId)).toMatchObject({
      guestSlots: 1,
      pendingClaims: 1,
      activeClaims: 0,
    });
    expect(messagesOf(guestSocket, 'guest-admitted')).toHaveLength(0);

    await service.handle(creatorSocket, {
      type: 'authorize',
      token: await memberToken(creator, roomId, guest, 0),
    });
    expect(messagesOf(guestSocket, 'guest-admitted')).toHaveLength(1);
  });

  it('notifies the creator when a guest socket is authenticated', async () => {
    const service = createRoomService({ now: () => 230_000 });
    const creator = await createIdentity();
    const creatorSocket = connection('creator-1');
    const roomId = await authenticate(service, creatorSocket, creator, 'open');
    const guest = await createIdentity();
    const guestSocket = connection('guest-1');

    await service.handle(guestSocket, {
      type: 'join',
      roomId,
      inviteId: 'invite-0',
      publicKey: guest.publicKey,
    });
    await service.handle(creatorSocket, {
      type: 'reserve',
      connectionId: guestSocket.id,
      token: await reservationToken(creator, roomId, guest, 0),
    });
    const challenge = lastMessage(guestSocket);
    await service.handle(guestSocket, {
      type: 'authenticate',
      token: await signFrame(guest, {
        v: 1,
        type: 'socket-auth',
        roomId,
        connectionId: guestSocket.id,
        challengeId: String(challenge.challengeId),
        keyId: guest.keyId,
        role: 'guest',
      } as never),
    });

    expect(messagesOf(creatorSocket, 'guest-authenticated')).toMatchObject([{
      roomId,
      guestKeyId: guest.keyId,
      connectionId: guestSocket.id,
      publicKey: guest.publicKey,
    }]);
  });

  it('frees a guest seat on an authenticated clean departure without ending the room', async () => {
    const service = createRoomService({ now: () => 240_000 });
    const creator = await createIdentity();
    const creatorSocket = connection('creator-1');
    const roomId = await authenticate(service, creatorSocket, creator, 'open');
    const guest = await createIdentity();
    const guestSocket = connection('guest-1');

    await service.handle(guestSocket, {
      type: 'join',
      roomId,
      inviteId: 'invite-0',
      publicKey: guest.publicKey,
    });
    await service.handle(creatorSocket, {
      type: 'reserve',
      connectionId: guestSocket.id,
      token: await reservationToken(creator, roomId, guest, 0),
    });
    const challenge = lastMessage(guestSocket);
    await service.handle(guestSocket, {
      type: 'authenticate',
      token: await signFrame(guest, {
        v: 1,
        type: 'socket-auth',
        roomId,
        connectionId: guestSocket.id,
        challengeId: String(challenge.challengeId),
        keyId: guest.keyId,
        role: 'guest',
      } as never),
    });
    await service.handle(creatorSocket, {
      type: 'authorize',
      token: await memberToken(creator, roomId, guest, 0),
    });
    expect(service.snapshot(roomId)).toMatchObject({ guestSlots: 1 });

    await service.handle(guestSocket, { type: 'leave' });

    expect(messagesOf(creatorSocket, 'guest-left')).toMatchObject([{
      roomId,
      guestKeyId: guest.keyId,
      connectionId: guestSocket.id,
    }]);
    expect(service.snapshot(roomId)).toMatchObject({
      status: 'open',
      guestSlots: 0,
      accepting: true,
    });

    const anotherGuest = await createIdentity();
    await service.handle(creatorSocket, {
      type: 'reserve',
      token: await reservationToken(creator, roomId, anotherGuest, 0),
    });
    expect(lastMessage(creatorSocket)).toMatchObject({
      type: 'seat-pending',
      roomId,
    });
  });

  it('does not let one socket move between room contexts', async () => {
    const service = createRoomService({ now: () => 220_000 });
    const firstCreator = await createIdentity();
    const firstSocket = connection('creator-1');
    const firstRoomId = await authenticate(
      service,
      firstSocket,
      firstCreator,
      'open',
    );
    const secondCreator = await createIdentity();
    const secondSocket = connection('creator-2');
    const secondRoomId = await authenticate(
      service,
      secondSocket,
      secondCreator,
      'open',
    );
    const guest = await createIdentity();
    const guestSocket = connection('guest-1');

    await service.handle(guestSocket, {
      type: 'join',
      roomId: firstRoomId,
      inviteId: 'first-invite',
      publicKey: guest.publicKey,
    });
    await service.handle(guestSocket, {
      type: 'join',
      roomId: secondRoomId,
      inviteId: 'second-invite',
      publicKey: guest.publicKey,
    });
    expect(lastMessage(guestSocket)).toMatchObject({
      type: 'socket-already-bound',
      roomId: secondRoomId,
    });
  });
});
