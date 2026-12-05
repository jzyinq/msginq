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
  const token = await signFrame(creator, {
    v: 1,
    type: 'socket-auth',
    roomId: String(challenge.roomId),
    connectionId: socket.id,
    challengeId: String(challenge.challengeId),
    keyId: creator.keyId,
    role: 'creator',
  });
  await service.handle(socket, { type: 'authenticate', token });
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

async function authenticateGuest(
  service: RoomService,
  socket: TestConnection,
  guest: Identity,
): Promise<void> {
  const challenge = last(socket, 'socket-challenge');
  const token = await signFrame(guest, {
    v: 1,
    type: 'socket-auth',
    roomId: String(challenge.roomId),
    connectionId: socket.id,
    challengeId: String(challenge.challengeId),
    keyId: guest.keyId,
    role: 'guest',
  });
  await service.handle(socket, { type: 'authenticate', token });
  expect(messagesOf(socket, 'guest-connected')).toHaveLength(1);
}

async function reservation(
  creator: Identity,
  roomId: string,
  guest: Identity,
  inviteId: string,
  reservationId: string,
): Promise<string> {
  return signFrame(creator, {
    v: 1,
    type: 'seat-reservation',
    roomId,
    inviteId,
    guestKeyId: guest.keyId,
    reservationId,
  });
}

async function member(
  creator: Identity,
  roomId: string,
  guest: Identity,
  inviteId: string,
  reservationId: string,
): Promise<string> {
  return signFrame(creator, {
    v: 1,
    type: 'member',
    roomId,
    inviteId,
    guestKeyId: guest.keyId,
    memberId: `member-${inviteId}`,
    alias: `guest-${inviteId}`,
    reservationId,
  });
}

async function introduceAndProve(
  service: RoomService,
  creatorSocket: TestConnection,
  guestSocket: TestConnection,
  creator: Identity,
  guest: Identity,
  roomId: string,
  inviteId: string,
): Promise<void> {
  await join(service, guestSocket, guest, roomId, inviteId);
  const challenge = await signFrame(creator, {
    v: 1,
    type: 'join-challenge',
    roomId,
    inviteId,
    challengeId: `challenge-${inviteId}`,
    guestKeyId: guest.keyId,
  });
  await service.handle(creatorSocket, {
    type: 'challenge',
    connectionId: guestSocket.id,
    token: challenge,
  });
  await service.handle(guestSocket, {
    type: 'proof',
    token: `opaque-proof-${inviteId}`,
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

describe('Task 2 round 2 room state', () => {
  it('counts pending creator resumes and cleans expired candidates', async () => {
    let now = 1_000;
    const service = createRoomService({
      now: () => now,
      maxConnectionsPerRoom: 1,
    });
    const creator = await createIdentity();
    const creatorSocket = connection('creator');
    const roomId = await openRoom(service, creatorSocket, creator);
    service.disconnect(creatorSocket.id);

    const first = connection('resume-first');
    await service.handle(first, {
      type: 'resume',
      roomId,
      publicKey: creator.publicKey,
    });
    expect(last(first, 'socket-challenge')).toMatchObject({
      roomId,
      role: 'creator',
    });

    const second = connection('resume-second');
    await service.handle(second, {
      type: 'resume',
      roomId,
      publicKey: creator.publicKey,
    });
    expect(last(second)).toMatchObject({
      type: 'connection-limit',
      roomId,
    });

    now += 15_001;
    service.sweep(now);

    const afterExpiry = connection('resume-after-expiry');
    await service.handle(afterExpiry, {
      type: 'resume',
      roomId,
      publicKey: creator.publicKey,
    });
    const challenge = last(afterExpiry, 'socket-challenge');
    expect(challenge).toMatchObject({
      roomId,
      role: 'creator',
    });
    await service.handle(afterExpiry, {
      type: 'authenticate',
      token: await signFrame(creator, {
        v: 1,
        type: 'socket-auth',
        roomId,
        connectionId: afterExpiry.id,
        challengeId: String(challenge.challengeId),
        keyId: creator.keyId,
        role: 'creator',
      }),
    });
    expect(service.snapshot(roomId)).toMatchObject({
      creatorReachable: true,
    });
    const guest = await createIdentity();
    const guestSocket = connection('guest-at-capacity');
    await join(service, guestSocket, guest, roomId, 'capacity-invite');
    expect(last(guestSocket)).toMatchObject({
      type: 'connection-limit',
      roomId,
    });
  });

  it('bounds queued commands without dropping disconnect cleanup', async () => {
    let now = 2_000;
    const delayed = delayedVerifier();
    const service = createRoomService({
      now: () => now,
      ...delayed.options,
      maxOutstandingCommands: 1,
    });
    const creator = await createIdentity();
    const creatorSocket = connection('creator');
    const roomId = await openRoom(service, creatorSocket, creator);
    const guest = await createIdentity();
    const token = await reservation(
      creator,
      roomId,
      guest,
      'overload-invite',
      'overload-reservation',
    );

    const first = service.handle(creatorSocket, { type: 'reserve', token });
    await delayed.pause();
    const second = service.handle(creatorSocket, { type: 'heartbeat' });
    await Promise.resolve();
    expect(last(creatorSocket)).toMatchObject({
      type: 'service-busy',
    });

    service.disconnect(creatorSocket.id);
    now += 1;
    delayed.release();
    await Promise.all([first, second]);
    expect(service.snapshot(roomId)).toMatchObject({
      guestSlots: 0,
      accepting: false,
    });
  });

  it('keeps invite IDs opaque and routes a challenge to its introduced connection', async () => {
    const service = createRoomService({ now: () => 3_000 });
    const creator = await createIdentity();
    const creatorSocket = connection('creator');
    const roomId = await openRoom(service, creatorSocket, creator);
    const guest = await createIdentity();
    const first = connection('guest-first');
    const second = connection('guest-second');

    await join(service, first, guest, roomId, 'invite-first');
    await join(service, second, guest, roomId, 'invite-second');
    expect(messagesOf(creatorSocket, 'guest-introduction')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          inviteId: 'invite-first',
          connectionId: first.id,
          guestKeyId: guest.keyId,
        }),
        expect.objectContaining({
          inviteId: 'invite-second',
          connectionId: second.id,
          guestKeyId: guest.keyId,
        }),
      ]),
    );

    const secondChallenge = await signFrame(creator, {
      v: 1,
      type: 'join-challenge',
      roomId,
      inviteId: 'invite-second',
      challengeId: 'second-challenge',
      guestKeyId: guest.keyId,
    });
    await service.handle(creatorSocket, {
      type: 'challenge',
      connectionId: second.id,
      token: secondChallenge,
    });
    expect(messagesOf(second, 'join-challenge')).toHaveLength(1);
    expect(messagesOf(first, 'join-challenge')).toHaveLength(0);

    const wrongChallenge = await signFrame(creator, {
      v: 1,
      type: 'join-challenge',
      roomId,
      inviteId: 'invite-first',
      challengeId: 'wrong-target',
      guestKeyId: guest.keyId,
    });
    await service.handle(creatorSocket, {
      type: 'challenge',
      connectionId: second.id,
      token: wrongChallenge,
    });
    expect(messagesOf(second, 'join-challenge')).toHaveLength(1);

    await service.handle(second, {
      type: 'proof',
      token: 'opaque-second-proof',
    });
    expect(last(creatorSocket, 'join-proof')).toMatchObject({
      inviteId: 'invite-second',
      connectionId: second.id,
      token: 'opaque-second-proof',
    });
  });

  it('routes signed creator-guest negotiation for pending seats but not guest-to-guest', async () => {
    const service = createRoomService({ now: () => 4_000 });
    const creator = await createIdentity();
    const creatorSocket = connection('creator');
    const roomId = await openRoom(service, creatorSocket, creator);
    const guest = await createIdentity();
    const guestSocket = connection('guest');
    await introduceAndProve(
      service,
      creatorSocket,
      guestSocket,
      creator,
      guest,
      roomId,
      'invite-one',
    );
    const reservationOne = await reservation(
      creator,
      roomId,
      guest,
      'invite-one',
      'reservation-one',
    );
    await service.handle(creatorSocket, {
      type: 'reserve',
      connectionId: guestSocket.id,
      token: reservationOne,
    });
    await authenticateGuest(service, guestSocket, guest);

    const guestTwo = await createIdentity();
    const guestTwoSocket = connection('guest-two');
    await introduceAndProve(
      service,
      creatorSocket,
      guestTwoSocket,
      creator,
      guestTwo,
      roomId,
      'invite-two',
    );
    const reservationTwo = await reservation(
      creator,
      roomId,
      guestTwo,
      'invite-two',
      'reservation-two',
    );
    await service.handle(creatorSocket, {
      type: 'reserve',
      connectionId: guestTwoSocket.id,
      token: reservationTwo,
    });
    await authenticateGuest(service, guestTwoSocket, guestTwo);

    const creatorOffer = await signFrame(creator, {
      v: 1,
      type: 'offer',
      roomId,
      attemptId: 'pending-attempt',
      fromKeyId: creator.keyId,
      toKeyId: guest.keyId,
      fromConnectionId: creatorSocket.id,
      toConnectionId: guestSocket.id,
      sdp: 'v=0\r\n',
    });
    const guestAnswer = await signFrame(guest, {
      v: 1,
      type: 'answer',
      roomId,
      attemptId: 'pending-attempt',
      fromKeyId: guest.keyId,
      toKeyId: creator.keyId,
      fromConnectionId: guestSocket.id,
      toConnectionId: creatorSocket.id,
      offerHash: 'A'.repeat(43),
      sdp: 'v=0\r\n',
    });
    await service.handle(creatorSocket, {
      type: 'signal',
      connectionId: guestTwoSocket.id,
      token: creatorOffer,
    });
    expect(messagesOf(guestSocket, 'signal')).toHaveLength(0);
    expect(messagesOf(guestTwoSocket, 'signal')).toHaveLength(0);
    await service.handle(creatorSocket, {
      type: 'signal',
      connectionId: guestSocket.id,
      token: creatorOffer,
    });
    await service.handle(guestSocket, {
      type: 'signal',
      connectionId: creatorSocket.id,
      token: guestAnswer,
    });
    expect(last(guestSocket, 'signal')).toMatchObject({
      token: creatorOffer,
    });
    expect(last(creatorSocket, 'signal')).toMatchObject({
      token: guestAnswer,
    });

    const guestToGuestOffer = await signFrame(guest, {
      v: 1,
      type: 'offer',
      roomId,
      attemptId: 'guest-to-guest-pending',
      fromKeyId: guest.keyId,
      toKeyId: guestTwo.keyId,
      fromConnectionId: guestSocket.id,
      toConnectionId: guestTwoSocket.id,
      sdp: 'v=0\r\n',
    });
    await service.handle(guestSocket, {
      type: 'signal',
      token: guestToGuestOffer,
    });
    expect(messagesOf(guestTwoSocket, 'signal')).toHaveLength(0);

    await service.handle(creatorSocket, {
      type: 'authorize',
      token: await member(
        creator,
        roomId,
        guest,
        'invite-one',
        'reservation-one',
      ),
    });
    expect(messagesOf(guestSocket, 'guest-admitted')).toHaveLength(1);
    await service.handle(creatorSocket, {
      type: 'authorize',
      token: await member(
        creator,
        roomId,
        guestTwo,
        'invite-two',
        'reservation-two',
      ),
    });
    expect(messagesOf(guestTwoSocket, 'guest-admitted')).toHaveLength(1);
  });
});
