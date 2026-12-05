import { describe, expect, it } from 'vitest';

import {
  createIdentity,
  signFrame,
  type Identity,
} from '@msginq/protocol';

import {
  createRoomService,
  type Connection,
  type RoomService,
} from '../src/rooms';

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

function messagesOf(
  socket: TestConnection,
  type: string,
): Record<string, unknown>[] {
  return socket.sent.filter((message) => message.type === type);
}

function last(
  socket: TestConnection,
  type?: string,
): Record<string, unknown> {
  const messages = type ? messagesOf(socket, type) : socket.sent;
  const message = messages.at(-1);
  expect(message).toBeTruthy();
  return message as Record<string, unknown>;
}

async function openRoom(
  service: RoomService,
  socket: TestConnection,
  creator: Identity,
): Promise<string> {
  await service.handle(socket, {
    type: 'open',
    publicKey: creator.publicKey,
  });
  const challenge = last(socket, 'socket-challenge');
  await service.handle(socket, {
    type: 'authenticate',
    token: await signFrame(creator, {
      v: 1,
      type: 'socket-auth',
      roomId: String(challenge.roomId),
      connectionId: socket.id,
      challengeId: String(challenge.challengeId),
      keyId: creator.keyId,
      role: 'creator',
    }),
  });
  return String(last(socket, 'room-opened').roomId);
}

async function join(
  service: RoomService,
  socket: TestConnection,
  guest: Identity,
  roomId: string,
  inviteId: string,
): Promise<void> {
  await service.handle(socket, {
    type: 'join',
    roomId,
    inviteId,
    publicKey: guest.publicKey,
  });
}

async function reservation(
  creator: Identity,
  roomId: string,
  guest: Identity,
  inviteId: string,
): Promise<string> {
  return signFrame(creator, {
    v: 1,
    type: 'seat-reservation',
    roomId,
    inviteId,
    guestKeyId: guest.keyId,
    reservationId: `reservation-${inviteId}`,
  });
}

async function authenticateGuest(
  service: RoomService,
  socket: TestConnection,
  guest: Identity,
  roomId: string,
): Promise<void> {
  const challenge = last(socket, 'socket-challenge');
  await service.handle(socket, {
    type: 'authenticate',
    token: await signFrame(guest, {
      v: 1,
      type: 'socket-auth',
      roomId,
      connectionId: socket.id,
      challengeId: String(challenge.challengeId),
      keyId: guest.keyId,
      role: 'guest',
    }),
  });
}

describe('Task 2 round 4 signaling state', () => {
  it('counts an overlapping guest prospect and creator resume once', async () => {
    const service = createRoomService({
      now: () => 1_000,
      maxConnectionsPerRoom: 2,
    });
    const creator = await createIdentity();
    const creatorSocket = connection('creator');
    const roomId = await openRoom(service, creatorSocket, creator);
    const guest = await createIdentity();
    const prospect = connection('guest-prospect');

    await join(service, prospect, guest, roomId, 'resume-invite');
    service.disconnect(creatorSocket.id);

    await service.handle(prospect, {
      type: 'resume',
      roomId,
      publicKey: creator.publicKey,
    });
    expect(messagesOf(prospect, 'socket-challenge')).toHaveLength(1);

    const secondResume = connection('creator-resume');
    await service.handle(secondResume, {
      type: 'resume',
      roomId,
      publicKey: creator.publicKey,
    });
    expect(messagesOf(secondResume, 'socket-challenge')).toHaveLength(1);
  });

  it('keeps a pending claim pinned until its selected prospect authenticates', async () => {
    const service = createRoomService({ now: () => 2_000 });
    const creator = await createIdentity();
    const creatorSocket = connection('creator');
    const roomId = await openRoom(service, creatorSocket, creator);
    const guest = await createIdentity();
    const selected = connection('guest-selected');
    const second = connection('guest-second');
    const inviteId = 'pending-invite';

    await join(service, selected, guest, roomId, inviteId);
    await join(service, second, guest, roomId, inviteId);
    await service.handle(creatorSocket, {
      type: 'reserve',
      connectionId: selected.id,
      token: await reservation(creator, roomId, guest, inviteId),
    });

    expect(messagesOf(selected, 'socket-challenge')).toHaveLength(1);
    expect(messagesOf(second, 'socket-challenge')).toHaveLength(0);

    await service.handle(second, {
      type: 'join',
      roomId,
      inviteId,
      publicKey: guest.publicKey,
    });
    expect(last(second)).toMatchObject({
      type: 'guest-key-used',
      roomId,
    });
    expect(messagesOf(second, 'socket-challenge')).toHaveLength(0);

    await authenticateGuest(service, selected, guest, roomId);

    await service.handle(second, {
      type: 'join',
      roomId,
      inviteId,
      publicKey: guest.publicKey,
    });
    expect(messagesOf(second, 'socket-challenge')).toHaveLength(1);
    await authenticateGuest(service, second, guest, roomId);
    expect(messagesOf(second, 'guest-connected')).toHaveLength(1);
    expect(selected.closed).toContainEqual({
      code: 4001,
      reason: 'connection replaced',
    });
  });

  it('clears a failed room-open proof so the socket can retry opening', async () => {
    const service = createRoomService({ now: () => 3_000 });
    const creator = await createIdentity();
    const socket = connection('creator');

    await service.handle(socket, {
      type: 'open',
      publicKey: creator.publicKey,
    });
    expect(messagesOf(socket, 'socket-challenge')).toHaveLength(1);
    await service.handle(socket, {
      type: 'authenticate',
      token: 'not-a-valid-proof',
    });
    expect(last(socket)).toMatchObject({ type: 'invalid-auth' });

    await service.handle(socket, {
      type: 'open',
      publicKey: creator.publicKey,
    });
    expect(messagesOf(socket, 'socket-challenge')).toHaveLength(2);
  });

  it('binds an untargeted claim on targeted retry without retargeting it', async () => {
    const service = createRoomService({ now: () => 4_000 });
    const creator = await createIdentity();
    const creatorSocket = connection('creator');
    const roomId = await openRoom(service, creatorSocket, creator);
    const guest = await createIdentity();
    const selected = connection('guest-selected');
    const second = connection('guest-second');
    const inviteId = 'retry-invite';
    const token = await reservation(creator, roomId, guest, inviteId);

    await join(service, selected, guest, roomId, inviteId);
    await join(service, second, guest, roomId, inviteId);
    await service.handle(creatorSocket, { type: 'reserve', token });
    expect(messagesOf(selected, 'socket-challenge')).toHaveLength(0);
    expect(messagesOf(second, 'socket-challenge')).toHaveLength(0);

    await service.handle(creatorSocket, {
      type: 'reserve',
      connectionId: selected.id,
      token,
    });
    expect(messagesOf(selected, 'socket-challenge')).toHaveLength(1);

    await service.handle(creatorSocket, {
      type: 'reserve',
      connectionId: selected.id,
      token,
    });
    expect(messagesOf(selected, 'socket-challenge')).toHaveLength(1);

    await service.handle(creatorSocket, {
      type: 'reserve',
      connectionId: second.id,
      token,
    });
    expect(messagesOf(second, 'socket-challenge')).toHaveLength(0);
  });
});
