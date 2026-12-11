import { describe, expect, it } from 'vitest';

import { createIdentity, signFrame, type Identity } from '@msginq/protocol';

import { createRoomService, type RoomService } from '../src/rooms';
import {
  answerChallenge,
  connection,
  count,
  delayedVerifier,
  join,
  last,
  memberToken,
  messagesOf,
  openRoom,
  reservationToken,
  type TestConnection,
} from './helpers';

// Races and edge cases in admitting guests, found while hardening the room service.

const firstInvite = 'invite-0';

async function authenticate(
  service: RoomService,
  socket: TestConnection,
  identity: Identity,
  action: 'open' | 'join',
  roomId = '',
): Promise<string> {
  if (action === 'open') return openRoom(service, socket, identity);
  await join(service, socket, identity, roomId, firstInvite);
  await answerChallenge(service, socket, identity, 'guest');
  return String(last(socket, 'guest-connected').roomId);
}

async function reserve(
  service: RoomService,
  creatorSocket: TestConnection,
  creator: Identity,
  roomId: string,
  guest: Identity,
  connectionId?: string,
): Promise<string> {
  const token = await reservationToken(creator, roomId, guest, firstInvite);
  await service.handle(creatorSocket, connectionId ? { type: 'reserve', token, connectionId } : { type: 'reserve', token });
  return token;
}

async function authorize(
  service: RoomService,
  creatorSocket: TestConnection,
  creator: Identity,
  roomId: string,
  guest: Identity,
): Promise<string> {
  const token = await memberToken(creator, roomId, guest, firstInvite);
  await service.handle(creatorSocket, { type: 'authorize', token });
  return token;
}

function offerToken(
  creator: Identity,
  roomId: string,
  guest: Identity,
  guestConnectionId: string,
): Promise<string> {
  return signFrame(creator, {
    v: 1,
    type: 'offer',
    roomId,
    attemptId: 'attempt-0',
    fromKeyId: creator.keyId,
    toKeyId: guest.keyId,
    fromConnectionId: 'creator',
    toConnectionId: guestConnectionId,
    sdp: 'v=0\r\n',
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

describe('signaling state machine', () => {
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

  it('counts rooms and seated members for the usage log', async () => {
    const service = createRoomService({ now: () => 1_500 });
    expect(service.usage()).toEqual({ rooms: 0, members: 0 });
    const creator = await createIdentity();
    const creatorSocket = connection('creator');
    const roomId = await authenticate(service, creatorSocket, creator, 'open');
    expect(service.usage()).toEqual({ rooms: 1, members: 1 });
    const guest = await createIdentity();
    await reserve(service, creatorSocket, creator, roomId, guest);
    // A reserved seat is not a member until the creator admits the guest.
    expect(service.usage()).toEqual({ rooms: 1, members: 1 });
    await authenticate(service, connection('guest'), guest, 'join', roomId);
    await authorize(service, creatorSocket, creator, roomId, guest);
    expect(service.usage()).toEqual({ rooms: 1, members: 2 });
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
      inviteId: firstInvite,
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
    const member = await memberToken(creator, roomId, guest, firstInvite);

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
    const now = 5_000;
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
    const member = await memberToken(creator, roomId, guest, firstInvite);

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
      inviteId: firstInvite,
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
      inviteId: firstInvite,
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
      guestSocket.id,
    );
    await authenticate(service, guestSocket, guest, 'join', roomId);
    await authorize(service, creatorSocket, creator, roomId, guest);
    expect(count(guestSocket, 'guest-admitted')).toBe(1);
  });
});

describe('seat accounting and negotiation routing', () => {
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
    const token = await reservationToken(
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
    const reservationOne = await reservationToken(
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
    await answerChallenge(service, guestSocket, guest, 'guest');
    expect(count(guestSocket, 'guest-connected')).toBe(1);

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
    const reservationTwo = await reservationToken(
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
    await answerChallenge(service, guestTwoSocket, guestTwo, 'guest');
    expect(count(guestTwoSocket, 'guest-connected')).toBe(1);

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
      token: await memberToken(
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
      token: await memberToken(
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

describe('introductions and pending resumes', () => {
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

    const reservation = await reservationToken(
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
      token: await reservationToken(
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

    await answerChallenge(service, first, creator, 'creator', firstChallenge);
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

describe('overlapping prospects and claims', () => {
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
      token: await reservationToken(creator, roomId, guest, inviteId),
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

    await answerChallenge(service, selected, guest, 'guest', undefined, roomId);

    await service.handle(second, {
      type: 'join',
      roomId,
      inviteId,
      publicKey: guest.publicKey,
    });
    expect(messagesOf(second, 'socket-challenge')).toHaveLength(1);
    await answerChallenge(service, second, guest, 'guest', undefined, roomId);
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
    const token = await reservationToken(creator, roomId, guest, inviteId);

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

describe('resuming at capacity', () => {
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
