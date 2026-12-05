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
  type: string,
): Record<string, unknown> {
  const message = messagesOf(socket, type).at(-1);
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

describe('Task 2 round 5 signaling state', () => {
  it('authenticates an overlapping resume at full distinct-ID capacity', async () => {
    const service = createRoomService({
      now: () => 1_000,
      maxConnectionsPerRoom: 2,
    });
    const creator = await createIdentity();
    const creatorSocket = connection('creator');
    const roomId = await openRoom(service, creatorSocket, creator);
    const guest = await createIdentity();
    const overlapping = connection('guest-prospect');

    await service.handle(overlapping, {
      type: 'join',
      roomId,
      inviteId: 'overlapping-resume',
      publicKey: guest.publicKey,
    });
    service.disconnect(creatorSocket.id);

    await service.handle(overlapping, {
      type: 'resume',
      roomId,
      publicKey: creator.publicKey,
    });
    const overlappingChallenge = last(overlapping, 'socket-challenge');

    const otherResume = connection('other-resume');
    await service.handle(otherResume, {
      type: 'resume',
      roomId,
      publicKey: creator.publicKey,
    });
    expect(messagesOf(otherResume, 'socket-challenge')).toHaveLength(1);

    await service.handle(overlapping, {
      type: 'authenticate',
      token: await signFrame(creator, {
        v: 1,
        type: 'socket-auth',
        roomId,
        connectionId: overlapping.id,
        challengeId: String(overlappingChallenge.challengeId),
        keyId: creator.keyId,
        role: 'creator',
      }),
    });

    expect(messagesOf(overlapping, 'room-resumed')).toHaveLength(1);
    expect(messagesOf(overlapping, 'connection-limit')).toHaveLength(0);
    expect(otherResume.closed).toContainEqual({
      code: 4001,
      reason: 'connection replaced',
    });
  });
});
