import { createHmac } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { createCloudflareTurnIssuer, issueTurnConfig } from '../src/turn';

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

describe('Cloudflare TURN credentials', () => {
  const credentials = {
    iceServers: [
      { urls: ['stun:stun.cloudflare.com:3478'] },
      {
        urls: [
          'turn:turn.cloudflare.com:3478?transport=udp',
          'turns:turn.cloudflare.com:443?transport=tcp',
          'turn:turn.cloudflare.com:3478?transport=tcp',
          'turn:unknown.example:3478?transport=udp',
        ],
        username: 'short-lived-user',
        credential: 'short-lived-password',
      },
    ],
  };

  it('requests 600-second credentials with the TURN key secret and returns only approved relay paths', async () => {
    let request: { url: string; init?: RequestInit } | undefined;
    const issuer = createCloudflareTurnIssuer({
      keyId: 'key/id',
      keySecret: 'turn-key-secret',
      fetch: async (input, init) => {
        request = { url: String(input), init };
        return Response.json(credentials, { status: 201 });
      },
    });

    await expect(issuer()).resolves.toEqual([
      {
        urls: [
          'turn:turn.cloudflare.com:3478?transport=udp',
          'turns:turn.cloudflare.com:443?transport=tcp',
        ],
        username: 'short-lived-user',
        credential: 'short-lived-password',
      },
    ]);
    expect(request?.url).toBe(
      'https://rtc.live.cloudflare.com/v1/turn/keys/key%2Fid/credentials/generate-ice-servers',
    );
    expect(request?.init).toMatchObject({
      method: 'POST',
      headers: {
        Authorization: 'Bearer turn-key-secret',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ttl: 600 }),
    });
    expect(request?.init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('fails with a fixed error on provider failure without exposing secrets or body', async () => {
    const issuer = createCloudflareTurnIssuer({
      keyId: 'key-id',
      keySecret: 'sensitive-key',
      fetch: async () => new Response('sensitive provider response', { status: 500 }),
    });
    await expect(issuer()).rejects.toThrow('Cloudflare TURN credential issuance failed');
  });

  it('fails with a fixed error when the request times out', async () => {
    const issuer = createCloudflareTurnIssuer({
      keyId: 'key-id',
      keySecret: 'sensitive-key',
      fetch: async (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('sensitive abort')), {
            once: true,
          });
        }),
    });
    await expect(issuer()).rejects.toThrow('Cloudflare TURN credential issuance failed');
  });

  it('settles when fetch ignores abort', async () => {
    let signal: AbortSignal | undefined;
    const issuer = createCloudflareTurnIssuer({
      keyId: 'key-id',
      keySecret: 'sensitive-key',
      fetch: async (_input, init) => {
        signal = init?.signal ?? undefined;
        return new Promise(() => {});
      },
    });
    const started = Date.now();
    await expect(issuer()).rejects.toThrow('Cloudflare TURN credential issuance failed');
    expect(Date.now() - started).toBeLessThan(3_500);
    expect(signal?.aborted).toBe(true);
  });

  it('settles and attempts cancellation when body reads ignore abort', async () => {
    let signal: AbortSignal | undefined;
    let cancelAttempted = false;
    const body = new ReadableStream<Uint8Array>({
      pull: () => new Promise(() => {}),
      cancel: () => {
        cancelAttempted = true;
        return new Promise(() => {});
      },
    });
    const issuer = createCloudflareTurnIssuer({
      keyId: 'key-id',
      keySecret: 'sensitive-key',
      fetch: async (_input, init) => {
        signal = init?.signal ?? undefined;
        return new Response(body, { status: 201 });
      },
    });
    const started = Date.now();
    await expect(issuer()).rejects.toThrow('Cloudflare TURN credential issuance failed');
    expect(Date.now() - started).toBeLessThan(3_500);
    expect(signal?.aborted).toBe(true);
    expect(cancelAttempted).toBe(true);
  });

  it.each([
    { iceServers: [] },
    { iceServers: [{ urls: ['turn:turn.cloudflare.com:3478?transport=udp'], username: 'u', credential: 'p' }] },
    { iceServers: [{ urls: ['turns:turn.cloudflare.com:443?transport=tcp'], username: 'u', credential: 'p' }] },
    { iceServers: [{ urls: ['turn:turn.cloudflare.com:3478?transport=udp', 'turns:turn.cloudflare.com:443?transport=tcp'], username: '', credential: 'p' }] },
  ])('rejects malformed or incomplete provider responses', async (body) => {
    const issuer = createCloudflareTurnIssuer({
      keyId: 'key-id',
      keySecret: 'sensitive-key',
      fetch: async () => Response.json(body),
    });
    await expect(issuer()).rejects.toThrow('Cloudflare TURN credential issuance failed');
  });

  it('rejects an oversized response without exposing response content', async () => {
    const issuer = createCloudflareTurnIssuer({
      keyId: 'key-id',
      keySecret: 'sensitive-key',
      fetch: async () =>
        new Response('x'.repeat(65_537), { status: 201 }),
    });
    await expect(issuer()).rejects.toThrow('Cloudflare TURN credential issuance failed');
  });
});
