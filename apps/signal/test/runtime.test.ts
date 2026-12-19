import { describe, expect, it } from 'vitest';

import { signalOptionsFromEnv } from '../src/runtime';

describe('hosted signal runtime configuration', () => {
  it('uses localhost and explicit coturn credentials when local settings are supplied', () => {
    expect(
      signalOptionsFromEnv({
        TURN_LOCAL_URLS: 'turn:127.0.0.1:3478?transport=udp',
        TURN_LOCAL_SHARED_SECRET: 'local-secret',
      }),
    ).toMatchObject({
      host: '127.0.0.1',
      options: {
        origin: 'http://localhost:5173',
        turn: {
          urls: ['turn:127.0.0.1:3478?transport=udp'],
          sharedSecret: 'local-secret',
        },
      },
    });
  });

  it('requires an exact HTTPS origin and both Cloudflare credentials in production', () => {
    expect(
      signalOptionsFromEnv({
        SIGNAL_ENV: 'production',
        SIGNAL_ORIGIN: 'https://chat.example.test',
        TURN_KEY_ID: 'key-id',
        TURN_KEY_API_TOKEN: 'api-token',
      }),
    ).toMatchObject({
      host: '127.0.0.1',
      options: { origin: 'https://chat.example.test' },
    });
  });

  it.each([
    { TURN_KEY_ID: 'key-id' },
    { TURN_KEY_API_TOKEN: 'api-token' },
    {
      TURN_LOCAL_URLS: 'turn:localhost:3478',
      TURN_LOCAL_SHARED_SECRET: 'secret',
      TURN_KEY_ID: 'id',
      TURN_KEY_API_TOKEN: 'token',
    },
    { SIGNAL_ENV: 'production', TURN_KEY_ID: 'id', TURN_KEY_API_TOKEN: 'token' },
    {
      SIGNAL_ENV: 'production',
      SIGNAL_ORIGIN: 'http://chat.example.test',
      TURN_KEY_ID: 'id',
      TURN_KEY_API_TOKEN: 'token',
    },
    {
      SIGNAL_ENV: 'production',
      SIGNAL_ORIGIN: 'https://chat.example.test/path',
      TURN_KEY_ID: 'id',
      TURN_KEY_API_TOKEN: 'token',
    },
    { TURN_LOCAL_URLS: 'turn:localhost:3478' },
    { TURN_LOCAL_SHARED_SECRET: 'secret' },
  ])('rejects incomplete or mixed configuration without exposing values', (env) => {
    try {
      signalOptionsFromEnv(env);
      throw new Error('expected invalid configuration to be rejected');
    } catch (error) {
      expect((error as Error).message).toBe('Invalid signal configuration');
      expect((error as Error).message).not.toMatch(/secret|token|key-id/iu);
    }
  });
});
