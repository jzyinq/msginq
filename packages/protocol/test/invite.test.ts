import { describe, expect, it } from 'vitest';

import {
  createInvite,
  createIdentity,
  decodeInvite,
  encodeInvite,
  type Invite,
} from '../src/index';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '');
}

function wireFrom(fragment: string): Record<string, unknown> {
  const encoded = fragment.slice('#v1.'.length);
  const binary = atob(encoded.replaceAll('-', '+').replaceAll('_', '/') + '==='.slice((encoded.length + 3) % 4));
  return JSON.parse(
    decoder.decode(Uint8Array.from(binary, (character) => character.charCodeAt(0))),
  ) as Record<string, unknown>;
}

function fragmentFor(wire: Record<string, unknown>): string {
  return `#v1.${base64Url(encoder.encode(JSON.stringify(wire)))}`;
}

function fragmentForJson(json: string): string {
  return `#v1.${base64Url(encoder.encode(json))}`;
}

describe('invite format', () => {
  it('generates invite material without encoding or issuing a link', async () => {
    const identity = await createIdentity();
    const invite = createInvite('room-1', identity.publicKey);

    expect(invite.roomId).toBe('room-1');
    expect(invite.creatorKey).toEqual(identity.publicKey);
    expect(decodeBase64UrlForTest(invite.inviteId)).toHaveLength(16);
    expect(invite.secret).toBeInstanceOf(Uint8Array);
    expect(invite.secret).toHaveLength(32);
  });

  it('invite_round_trip_and_strict_parsing', async () => {
    const identity = await createIdentity();
    const invite: Invite = {
      roomId: 'room-1',
      creatorKey: identity.publicKey,
      inviteId: 'invite-1',
      secret: Uint8Array.from({ length: 32 }, (_, index) => index),
    };

    const fragment = encodeInvite(invite);

    expect(fragment.startsWith('#v1.')).toBe(true);
    expect(await decodeInvite(fragment)).toEqual(invite);

    const wire = wireFrom(fragment);
    expect(await decodeInvite(fragmentFor({ ...wire, extra: true }))).toBeNull();
    expect(
      await decodeInvite(
        fragmentFor({
          ...wire,
          creatorKey: { ...identity.publicKey, d: 'private-material' },
        }),
      ),
    ).toBeNull();
    expect(await decodeInvite(`#v1.${'a'.repeat(8192)}`)).toBeNull();
    expect(
      await decodeInvite(fragmentFor({ ...wire, secret: base64Url(new Uint8Array(31)) })),
    ).toBeNull();
    expect(
      await decodeInvite(
        fragmentFor({
          ...wire,
          creatorKey: {
            ...identity.publicKey,
            x: base64Url(new Uint8Array(32)),
          },
        }),
      ),
    ).toBeNull();
    expect(
      await decodeInvite(
        fragmentForJson(
          `{"roomId":"room-1","roomId":"room-1","creatorKey":${JSON.stringify(
            identity.publicKey,
          )},"inviteId":"invite-1","secret":"${wire.secret}"}`,
        ),
      ),
    ).toBeNull();
  });
});

function decodeBase64UrlForTest(value: string): Uint8Array {
  const padded = value + '='.repeat((4 - (value.length % 4)) % 4);
  const binary = atob(padded.replaceAll('-', '+').replaceAll('_', '/'));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
