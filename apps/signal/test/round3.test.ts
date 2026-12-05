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

async function seatReservation(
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

async function authenticateCreator(
  service: RoomService,
  socket: TestConnection,
  creator: Identity,
  challenge: Record<string, unknown>,
): Promise<void> {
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
}

describe('Task 2 round 3 signaling state', () => {
  it('routes challenge, proof, and reservation authentication to one exact introduction', async () => {
    const service = createRoomService({ now: () => 1_000 });
    const creator = await createIdentity();
    const creatorSocket = connection('creator');
    const roomId = await openRoom(service, creatorSocket, creator);
    const guest = await createIdentity();
    const first = connection('guest-first');
    const second = connection('guest-second');
    const inviteId = 'same-invite';

    await join(service, first, guest, roomId, inviteId);
    await join(service, second, guest, roomId, inviteId);
    expect(messagesOf(creatorSocket, 'guest-introduction')).toHaveLength(2);

    const challenge = await signFrame(creator, {
      v: 1,
      type: 'join-challenge',
      roomId,
      inviteId,
      challengeId: 'challenge-second',
      guestKeyId: guest.keyId,
    });
    await service.handle(creatorSocket, {
      type: 'challenge',
      connectionId: second.id,
      token: challenge,
    });
    expect(messagesOf(second, 'join-challenge')).toHaveLength(1);
    expect(messagesOf(first, 'join-challenge')).toHaveLength(0);

    await service.handle(first, {
      type: 'proof',
      token: 'proof-for-first-without-challenge',
    });
    expect(last(first)).toMatchObject({
      type: 'introduction-required',
      roomId,
    });
    await service.handle(second, {
      type: 'proof',
      token: 'proof-for-second',
    });
    expect(last(creatorSocket, 'join-proof')).toMatchObject({
      roomId,
      inviteId,
      guestKeyId: guest.keyId,
      connectionId: second.id,
      token: 'proof-for-second',
    });

    const reservation = await seatReservation(
      creator,
      roomId,
      guest,
      inviteId,
    );
    await service.handle(creatorSocket, {
      type: 'reserve',
      connectionId: second.id,
      token: reservation,
    });
    expect(messagesOf(second, 'socket-challenge')).toHaveLength(1);
    expect(messagesOf(first, 'socket-challenge')).toHaveLength(0);

    const socketChallenge = last(second, 'socket-challenge');
    await service.handle(second, {
      type: 'authenticate',
      token: await signFrame(guest, {
        v: 1,
        type: 'socket-auth',
        roomId,
        connectionId: second.id,
        challengeId: String(socketChallenge.challengeId),
        keyId: guest.keyId,
        role: 'guest',
      }),
    });
    expect(messagesOf(second, 'guest-connected')).toHaveLength(1);
  });

  it('counts pending resumes at guest admission and revokes invalid or superseded candidates', async () => {
    const service = createRoomService({
      now: () => 2_000,
      maxConnectionsPerRoom: 3,
    });
    const creator = await createIdentity();
    const creatorSocket = connection('creator');
    const roomId = await openRoom(service, creatorSocket, creator);
    const existingGuest = await createIdentity();
    const existingGuestSocket = connection('guest-existing');
    await service.handle(creatorSocket, {
      type: 'reserve',
      token: await seatReservation(
        creator,
        roomId,
        existingGuest,
        'existing-invite',
      ),
    });
    await join(
      service,
      existingGuestSocket,
      existingGuest,
      roomId,
      'existing-invite',
    );
    const existingGuestChallenge = last(
      existingGuestSocket,
      'socket-challenge',
    );
    await service.handle(existingGuestSocket, {
      type: 'authenticate',
      token: await signFrame(existingGuest, {
        v: 1,
        type: 'socket-auth',
        roomId,
        connectionId: existingGuestSocket.id,
        challengeId: String(existingGuestChallenge.challengeId),
        keyId: existingGuest.keyId,
        role: 'guest',
      }),
    });
    service.disconnect(creatorSocket.id);

    const first = connection('resume-first');
    await service.handle(first, {
      type: 'resume',
      roomId,
      publicKey: creator.publicKey,
    });
    const firstChallenge = last(first, 'socket-challenge');

    const invalid = await createIdentity();
    const second = connection('resume-invalid');
    await service.handle(second, {
      type: 'resume',
      roomId,
      publicKey: creator.publicKey,
    });
    const secondChallenge = last(second, 'socket-challenge');
    await service.handle(second, {
      type: 'authenticate',
      token: await signFrame(invalid, {
        v: 1,
        type: 'socket-auth',
        roomId,
        connectionId: second.id,
        challengeId: String(secondChallenge.challengeId),
        keyId: creator.keyId,
        role: 'creator',
      }),
    });

    const third = connection('resume-third');
    await service.handle(third, {
      type: 'resume',
      roomId,
      publicKey: creator.publicKey,
    });
    const thirdChallenge = last(third, 'socket-challenge');
    expect(thirdChallenge).toMatchObject({ roomId, role: 'creator' });

    await authenticateCreator(service, first, creator, firstChallenge);
    expect(third.closed).toContainEqual({
      code: 4001,
      reason: 'connection replaced',
    });

    const guest = await createIdentity();
    const guestSocket = connection('guest-at-capacity');
    await join(service, guestSocket, guest, roomId, 'capacity-invite');
    expect(last(guestSocket)).toMatchObject({
      type: 'reservation-required',
      roomId,
    });
  });
});
