import { describe, expect, it } from 'vitest';

import {
  createIdentity,
  isReactionEmoji,
  maxRoomSize,
  openingSeparator,
  reactionEmoji,
  parseData,
  parseSignal,
  proveInvite,
  signFrame,
  validateNickname,
  verifyFrame,
  verifyInviteProof,
  type JoinChallengeFrame,
} from '../src/index';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
}

function decodeSegment(segment: string): unknown {
  const binary = atob(segment.replaceAll('-', '+').replaceAll('_', '/') + '==='.slice((segment.length + 3) % 4));
  return JSON.parse(decoder.decode(Uint8Array.from(binary, (character) => character.charCodeAt(0)))) as unknown;
}

function encodeSegment(value: unknown): string {
  return base64Url(encoder.encode(JSON.stringify(value)));
}

function replacePayload(token: string, update: (payload: Record<string, unknown>) => void): string {
  const [header, payload, signature] = token.split('.');
  const parsed = decodeSegment(payload) as Record<string, unknown>;
  update(parsed);
  return `${header}.${encodeSegment(parsed)}.${signature}`;
}

describe('wire protocol', () => {
  it('authenticates the challenge before proving and checks the stored challenge token', async () => {
    const creator = await createIdentity();
    const other = await createIdentity();
    const guestKeyId = (await createIdentity()).keyId;
    const challenge: JoinChallengeFrame = {
      v: 1,
      type: 'join-challenge',
      roomId: 'room-1',
      inviteId: 'invite-1',
      challengeId: 'challenge-1',
      guestKeyId,
    };
    const challengeToken = await signFrame(creator, challenge);

    await expect(verifyFrame(challengeToken, other.publicKey)).rejects.toThrow();
    expect(await verifyFrame(challengeToken, creator.publicKey)).toEqual(challenge);

    const secret = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
    const proof = await proveInvite(secret, challengeToken, guestKeyId);
    expect(await verifyInviteProof(secret, proof, challengeToken, guestKeyId)).toBe(true);

    const freshChallengeToken = await signFrame(creator, {
      ...challenge,
      challengeId: 'challenge-2',
    });
    expect(await verifyInviteProof(secret, proof, freshChallengeToken, guestKeyId)).toBe(false);
  });

  it('round trips at the compact-token boundary before rejecting oversized output', async () => {
    const creator = await createIdentity();
    const guest = await createIdentity();
    const frame = {
      v: 1 as const,
      type: 'offer' as const,
      roomId: 'room-1',
      attemptId: 'attempt-1',
      fromKeyId: creator.keyId,
      toKeyId: guest.keyId,
      fromConnectionId: 'creator-socket-1',
      toConnectionId: 'guest-socket-1',
      sdp: `v=0\r\n${'\r\n'.repeat(49_048)}`,
    };

    const token = await signFrame(creator, frame);
    expect(new TextEncoder().encode(token).byteLength).toBeLessThan(256 * 1024);
    expect(await verifyFrame(token, creator.publicKey)).toEqual(frame);
    await expect(
      signFrame(creator, {
        ...frame,
        sdp: `${frame.sdp}${'\r\n'.repeat(100)}`,
      }),
    ).rejects.toThrow();
  });

  it('requires signed negotiation to bind both connection generations', async () => {
    const creator = await createIdentity();
    const guest = await createIdentity();
    const frame = {
      v: 1 as const,
      type: 'offer' as const,
      roomId: 'room-1',
      attemptId: 'attempt-1',
      fromKeyId: creator.keyId,
      toKeyId: guest.keyId,
      fromConnectionId: 'creator-socket-1',
      toConnectionId: 'guest-socket-1',
      sdp: 'v=0\r\n',
    };

    expect(parseSignal(frame as never)).toEqual(frame);
    const token = await signFrame(creator, frame as never);
    expect(await verifyFrame(token, creator.publicKey)).toEqual(frame);
    expect(() =>
      parseSignal({
        ...frame,
        fromConnectionId: undefined,
      } as never),
    ).toThrow();
    expect(() =>
      parseSignal({
        ...frame,
        toConnectionId: undefined,
      } as never),
    ).toThrow();
  });

  it('rejects SDP over the independent 128 KiB UTF-8 limit', async () => {
    const creator = await createIdentity();
    const guest = await createIdentity();
    expect(() =>
      parseSignal({
        v: 1,
        type: 'offer',
        roomId: 'room-1',
        attemptId: 'attempt-1',
        fromKeyId: creator.keyId,
        toKeyId: guest.keyId,
        fromConnectionId: 'creator-socket-1',
        toConnectionId: 'guest-socket-1',
        sdp: 'x'.repeat(128 * 1024 + 1),
      }),
    ).toThrow();
  });

  it('frame_and_proof_bind_context', async () => {
    const creator = await createIdentity();
    const other = await createIdentity();
    const guestKeyId = (await createIdentity()).keyId;
    const challenge: JoinChallengeFrame = {
      v: 1,
      type: 'join-challenge',
      roomId: 'room-1',
      inviteId: 'invite-1',
      challengeId: 'challenge-1',
      guestKeyId,
    };

    const token = await signFrame(creator, challenge);

    expect(await verifyFrame(token, creator.publicKey)).toEqual(challenge);
    await expect(verifyFrame(token, other.publicKey)).rejects.toThrow();
    await expect(
      verifyFrame(
        replacePayload(token, (payload) => {
          payload.type = 'offer';
        }),
        creator.publicKey,
      ),
    ).rejects.toThrow();
    await expect(
      verifyFrame(
        replacePayload(token, (payload) => {
          payload.roomId = 'other-room';
        }),
        creator.publicKey,
      ),
    ).rejects.toThrow();

    const secret = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
    const proof = await proveInvite(secret, token, guestKeyId);

    expect(await verifyInviteProof(secret, proof, token, guestKeyId)).toBe(true);
    const changedChallenge = token.slice(0, -1) + (token.endsWith('A') ? 'Q' : 'A');
    expect(await verifyInviteProof(secret, proof, changedChallenge, guestKeyId)).toBe(false);
    expect(await verifyInviteProof(secret, proof, token, `${guestKeyId}-other`)).toBe(false);
    expect(await verifyInviteProof(new Uint8Array(32), proof, token, guestKeyId)).toBe(false);
  });

  it('keeps signaling and data schemas strict and distinct', async () => {
    const creator = await createIdentity();
    const roomEnd = {
      v: 1 as const,
      type: 'room-end' as const,
      roomId: 'room-1',
      creatorKeyId: creator.keyId,
    };

    expect(parseSignal(roomEnd)).toEqual(roomEnd);
    expect(parseData(roomEnd)).toEqual(roomEnd);
    expect(() => parseSignal({ ...roomEnd, creatorKeyId: 'creator-key' })).toThrow();
    const member = {
      v: 1 as const,
      type: 'member' as const,
      roomId: 'room-1',
      inviteId: 'invite-1',
      guestKeyId: creator.keyId,
      memberId: 'member-1',
      alias: 'guest',
      reservationId: 'reservation-1',
    };
    expect(parseData(member)).toEqual(member);
    expect(() => parseSignal(member)).toThrow();
    expect(() => parseData({ ...member, guestKeyId: 'guest-key' })).toThrow();

    expect(() =>
      parseSignal({
        v: 1,
        type: 'chat',
        roomId: 'room-1',
        messageId: 'message-1',
        text: 'not a signaling frame',
      }),
    ).toThrow();
    expect(() =>
      parseSignal({
        v: 1,
        type: 'typing',
        roomId: 'room-1',
        typing: true,
      }),
    ).toThrow();
    expect(() => parseSignal({ ...roomEnd, secret: 'invite-secret' })).toThrow();
    expect(() => parseData({ ...roomEnd, secret: 'invite-secret' })).toThrow();
  });

  it('accepts only a bounded welcome data frame', async () => {
    const creator = await createIdentity();
    const guest = await createIdentity();
    const member = {
      v: 1 as const,
      type: 'member' as const,
      roomId: 'room-1',
      inviteId: 'invite-1',
      guestKeyId: guest.keyId,
      memberId: 'member-1',
      alias: 'guest',
      reservationId: 'reservation-1',
    };
    const welcome = {
      v: 1 as const,
      type: 'welcome' as const,
      roomId: 'room-1',
      credential: await signFrame(creator, member),
      openingMessage: '',
    };

    expect(parseData(welcome)).toEqual(welcome);
    expect(parseData({ ...welcome, openingMessage: 'first\nsecond' })).toMatchObject({
      openingMessage: 'first\nsecond',
    });
    expect(parseData({ ...welcome, openingMessage: 'é'.repeat(4096) })).toBeDefined();
    const chat = {
      v: 1 as const,
      type: 'chat' as const,
      roomId: 'room-1',
      messageId: 'message-1',
      authorMemberId: 'member-1',
      recipients: ['member-2'],
      order: 1,
    };
    const signed = await signFrame(creator, { ...chat, text: 'first\n\tsecond' });
    expect(await verifyFrame(signed, creator.publicKey)).toMatchObject({ text: 'first\n\tsecond' });
    for (const text of ['', '\r', '\0', '\x7f', 'x'.repeat(8193)]) {
      await expect(signFrame(creator, { ...chat, text })).rejects.toThrow();
    }
    for (const order of [-1, 1.5, 1_000_001]) {
      await expect(signFrame(creator, { ...chat, order, text: 'x' })).rejects.toThrow();
    }
    const longest = await signFrame(creator, { ...chat, text: '"'.repeat(8192) });
    const message = { v: 1, type: 'chat-message', roomId: 'room-1', token: longest };
    expect(parseData(message)).toEqual(message);
    const relayed = { ...message, author: { credential: welcome.credential, publicKey: guest.publicKey } };
    expect(parseData(relayed)).toEqual(relayed);
    expect(() => parseData({ ...relayed, author: { credential: 'x', publicKey: guest.publicKey } })).toThrow();
    expect(() => parseSignal(message)).toThrow();
    expect(() => parseData({ ...welcome, openingMessage: 'é'.repeat(4096) + 'x' })).toThrow();
    for (const control of ['\r', '\0', '\x7f']) {
      expect(() => parseData({ ...welcome, openingMessage: control })).toThrow();
    }
    expect(() =>
      parseData({
        ...welcome,
        openingMessage: 'x'.repeat(8 * 1024 + 1),
      }),
    ).toThrow();
    expect(() =>
      parseData({
        ...welcome,
        credential: `${welcome.credential}${'x'.repeat(16 * 1024)}`,
      }),
    ).toThrow();
    expect(() => parseData({ ...welcome, extra: true })).toThrow();
  });

  it('accepts bounded signed roster, departure, liveness, and closure data frames', async () => {
    const creator = await createIdentity();
    const guest = await createIdentity();
    const guestMember = {
      v: 1 as const,
      type: 'member' as const,
      roomId: 'room-1',
      inviteId: 'invite-1',
      guestKeyId: guest.keyId,
      memberId: 'member-1',
      alias: 'guest',
      reservationId: 'reservation-1',
    };
    const roster = {
      v: 1 as const,
      type: 'roster' as const,
      roomId: 'room-1',
      creatorKeyId: creator.keyId,
      revision: 1,
      members: [
        {
          memberId: guestMember.memberId,
          keyId: guest.keyId,
          role: 'guest' as const,
          alias: guestMember.alias,
          connectionId: 'guest-socket',
          credential: await signFrame(creator, guestMember),
          publicKey: guest.publicKey,
        },
      ],
    };
    const rosterCredential = await signFrame(creator, roster);
    expect(
      parseData({
        v: 1,
        type: 'roster',
        roomId: 'room-1',
        creatorKeyId: creator.keyId,
        revision: 1,
        credential: rosterCredential,
      }),
    ).toMatchObject({
      type: 'roster',
      revision: 1,
    });

    const departure = {
      v: 1 as const,
      type: 'guest-leave' as const,
      roomId: 'room-1',
      guestKeyId: guest.keyId,
      memberId: guestMember.memberId,
    };
    const departureCredential = await signFrame(guest, departure);
    expect(
      parseData({
        ...departure,
        credential: departureCredential,
      }),
    ).toMatchObject({
      type: 'guest-leave',
      guestKeyId: guest.keyId,
    });

    const challenge = {
      v: 1 as const,
      type: 'liveness-challenge' as const,
      roomId: 'room-1',
      fromKeyId: guest.keyId,
      toKeyId: creator.keyId,
      nonce: 'nonce-1',
    };
    const response = {
      v: 1 as const,
      type: 'liveness-response' as const,
      roomId: 'room-1',
      fromKeyId: creator.keyId,
      toKeyId: guest.keyId,
      nonce: 'nonce-1',
    };
    expect(
      parseData({
        ...challenge,
        credential: await signFrame(guest, challenge),
      }),
    ).toMatchObject({ type: 'liveness-challenge' });
    expect(
      parseData({
        ...response,
        credential: await signFrame(creator, response),
      }),
    ).toMatchObject({ type: 'liveness-response' });

    const end = {
      v: 1 as const,
      type: 'room-end' as const,
      roomId: 'room-1',
      creatorKeyId: creator.keyId,
    };
    expect(
      parseData({
        ...end,
        credential: await signFrame(creator, end),
      }),
    ).toMatchObject({ type: 'room-end' });

    expect(() =>
      parseData({
        v: 1,
        type: 'liveness-response',
        roomId: 'room-1',
        fromKeyId: creator.keyId,
        toKeyId: guest.keyId,
        nonce: 'nonce-1',
        credential: 'x'.repeat(16 * 1024),
      }),
    ).toThrow();
    expect(() =>
      parseData({
        ...roster,
        members: Array.from({ length: maxRoomSize }, (_, index) => ({
          ...roster.members[0],
          memberId: `member-${index}`,
        })),
      }),
    ).toThrow();
  });

  it('binds authenticated socket proofs to the room, socket, challenge, key and role', async () => {
    const identity = await createIdentity();
    const frame = {
      v: 1 as const,
      type: 'socket-auth' as const,
      roomId: 'room-1',
      connectionId: 'socket-1',
      challengeId: 'challenge-1',
      keyId: identity.keyId,
      role: 'creator' as const,
    };

    expect(parseSignal(frame)).toEqual(frame);
    expect(() => parseSignal({ ...frame, role: 'guest' })).not.toThrow();
    expect(() => parseSignal({ ...frame, extra: true })).toThrow();
    expect(() => parseSignal({ ...frame, keyId: 'not-a-key-id' })).toThrow();
    expect(() => parseSignal({ ...frame, connectionId: '' })).toThrow();
  });

  it('parses bounded data-channel conversation frames and rejects them as signaling', () => {
    const frames = [
      { v: 1, type: 'audience-request', roomId: 'room-1', messageId: 'm1' },
      { v: 1, type: 'audience-assignment', roomId: 'room-1', messageId: 'm1', recipients: ['a', 'b'], order: 1 },
      { v: 1, type: 'audience-rejected', roomId: 'room-1', messageId: 'm1', reason: 'audience-capacity' },
      { v: 1, type: 'sync-request', roomId: 'room-1', known: ['m1'] },
      { v: 1, type: 'receipt', roomId: 'room-1', messageId: 'm1', authorMemberId: 'a', status: 'viewed' },
      { v: 1, type: 'typing', roomId: 'room-1', typing: true },
      { v: 1, type: 'nickname', roomId: 'room-1', nickname: 'Ana B.' },
    ];
    for (const frame of frames) {
      expect(parseData(frame)).toEqual(frame);
      expect(() => parseSignal(frame)).toThrow();
    }
    expect(() => parseData({ ...frames[1], recipients: ['a', 'a'] })).toThrow();
    expect(() =>
      parseData({ ...frames[1], recipients: Array.from({ length: maxRoomSize }, (_, index) => `member-${index}`) }),
    ).toThrow();
    expect(() => parseData({ ...frames[2], reason: 'other' })).toThrow();
    expect(() => parseData({ ...frames[2], extra: true })).toThrow();
    for (const nickname of ['', '   ', ' Ana', 'Ana  B', 'a'.repeat(25), 'Ana\u0000', 'An\u202ea', 7]) {
      expect(() => parseData({ ...frames[6], nickname })).toThrow();
    }
    expect(validateNickname('  Ana \t B  ')).toBe('Ana B');
    expect(validateNickname('😀'.repeat(24))).toBe('😀'.repeat(24));
    expect(() => parseData({ ...frames[3], authorMemberId: 'spoofed' })).toThrow();
    for (const order of [-1, 1.5, '1', undefined]) expect(() => parseData({ ...frames[1], order })).toThrow();
    expect(() => parseData({ ...frames[3], known: Array(1001).fill('m') })).toThrow();
    expect(() => parseData({ ...frames[5], authorMemberId: 'spoofed' })).toThrow();
  });

  it('signs reactions with an emoji from the shared set and keeps them off signaling', async () => {
    const identity = await createIdentity();
    const reaction = {
      v: 1,
      type: 'reaction',
      roomId: 'room-1',
      messageId: 'm1',
      reactorMemberId: 'a',
      emoji: '👍',
      on: true,
      at: 1_700_000_000_000,
    } as const;
    const token = await signFrame(identity, reaction);
    expect(await verifyFrame(token, identity.publicKey)).toEqual(reaction);
    expect(() => parseSignal(reaction)).toThrow();
    for (const changes of [
      { emoji: 'A' },
      { emoji: '👍👍' },
      { emoji: '🫠' },
      { on: 'yes' },
      { at: -1 },
      { at: 1.5 },
      { extra: 1 },
    ]) {
      await expect(signFrame(identity, { ...reaction, ...changes } as never)).rejects.toThrow();
    }
    const message = { v: 1, type: 'reaction-message', roomId: 'room-1', token };
    expect(parseData(message)).toEqual(message);
    expect(() => parseSignal(message)).toThrow();
    expect(() => parseData({ ...message, author: { credential: token } })).toThrow();
    expect(() => parseData({ ...message, token: 'not-a-token' })).toThrow();
  });

  it('lets only the opening hold the separator between its messages', async () => {
    const identity = await createIdentity();
    const chat = {
      v: 1,
      type: 'chat',
      roomId: 'room-1',
      messageId: 'opening:k',
      authorMemberId: 'k',
      recipients: [],
      order: 0,
      text: `first${openingSeparator}second\nline`,
    } as const;
    expect(await verifyFrame(await signFrame(identity, chat), identity.publicKey)).toEqual(chat);
    await expect(signFrame(identity, { ...chat, messageId: 'm1', recipients: ['a'], order: 1 })).rejects.toThrow();
    await expect(signFrame(identity, { ...chat, text: '' })).rejects.toThrow();
  });

  it('lists each reaction emoji once, each a single emoji', () => {
    const emoji = reactionEmoji.map(([glyph]) => glyph);
    expect(new Set(emoji).size).toBe(emoji.length);
    // Built at run time: the v flag is newer than the TypeScript target.
    const single = new RegExp('^\\p{RGI_Emoji}$', 'v');
    for (const glyph of emoji) {
      expect(glyph).toMatch(single);
      expect(isReactionEmoji(glyph)).toBe(true);
    }
    expect(isReactionEmoji('x')).toBe(false);
  });
});
