import { createHmac } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { issueTurnConfig } from '../src/turn';

describe('coturn credentials', () => {
  it('issues ten-minute shared-secret credentials from a fixed clock', () => {
    const nowMs = 1_700_000_000_123;
    const config = {
      urls: ['turn:turn.example.test:3478?transport=udp', 'turns:turn.example.test:443?transport=tcp'],
      sharedSecret: 'server-shared-secret',
    };

    const result = issueTurnConfig(config, 'guest-key', nowMs);
    const expiry = Math.floor(nowMs / 1000) + 600;
    const username = `${expiry}:guest-key`;
    const credential = createHmac('sha1', config.sharedSecret)
      .update(username)
      .digest('base64');

    expect(result).toEqual([
      {
        urls: config.urls,
        username,
        credential,
      },
    ]);
  });

  it('rejects unbounded TURN subjects and missing shared secrets', () => {
    expect(() =>
      issueTurnConfig(
        { urls: ['turn:turn.example.test'], sharedSecret: 'secret' },
        'x'.repeat(257),
        0,
      ),
    ).toThrow();
    expect(() =>
      issueTurnConfig({ urls: ['turn:turn.example.test'], sharedSecret: '' }, 'guest', 0),
    ).toThrow();
  });
});
