import { expect } from 'vitest';

import {
  signFrame,
  verifyFrame,
  type Identity,
  type SignedFrame,
} from '@msginq/protocol';

import type { Connection, RoomService, RoomServiceOptions } from '../src/rooms';

export interface TestConnection extends Connection {
  readonly sent: Record<string, unknown>[];
  readonly closed: { code?: number; reason?: string }[];
}

/** A connection that records what the room service sends it. */
export function connection(id: string): TestConnection {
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

export function messagesOf(socket: TestConnection, type: string): Record<string, unknown>[] {
  return socket.sent.filter((message) => message.type === type);
}

export function count(socket: TestConnection, type: string): number {
  return messagesOf(socket, type).length;
}

/** The last message sent to the socket, optionally only of one type. */
export function last(socket: TestConnection, type?: string): Record<string, unknown> {
  const message = (type ? messagesOf(socket, type) : socket.sent).at(-1);
  expect(message).toBeTruthy();
  return message as Record<string, unknown>;
}

/** Answers the socket's latest challenge, or the one given. */
export async function answerChallenge(
  service: RoomService,
  socket: TestConnection,
  identity: Identity,
  role: 'creator' | 'guest',
  challenge = last(socket, 'socket-challenge'),
  roomId = String(challenge.roomId),
): Promise<void> {
  const token = await signFrame(identity, {
    v: 1,
    type: 'socket-auth',
    roomId,
    connectionId: socket.id,
    challengeId: String(challenge.challengeId),
    keyId: identity.keyId,
    role,
  });
  await service.handle(socket, { type: 'authenticate', token });
}

export async function openRoom(
  service: RoomService,
  socket: TestConnection,
  creator: Identity,
): Promise<string> {
  await service.handle(socket, { type: 'open', publicKey: creator.publicKey });
  await answerChallenge(service, socket, creator, 'creator');
  return String(last(socket, 'room-opened').roomId);
}

export async function join(
  service: RoomService,
  socket: TestConnection,
  guest: Identity,
  roomId: string,
  inviteId: string,
): Promise<void> {
  await service.handle(socket, { type: 'join', roomId, inviteId, publicKey: guest.publicKey });
}

export function reservationToken(
  creator: Identity,
  roomId: string,
  guest: Identity,
  inviteId: string,
  reservationId = `reservation-${inviteId}`,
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

export function memberToken(
  creator: Identity,
  roomId: string,
  guest: Identity,
  inviteId: string,
  reservationId = `reservation-${inviteId}`,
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

/** A frame verifier that can be held mid-verification to test races. */
export function delayedVerifier(): {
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
  return {
    options: {
      verifyFrame: async (token: string, key: JsonWebKey): Promise<SignedFrame> => {
        if (paused) {
          startedResolve?.();
          await gate;
        }
        return verifyFrame(token, key);
      },
    },
    pause: async () => {
      paused = true;
      await started;
    },
    release: () => {
      releaseGate?.();
    },
  };
}
