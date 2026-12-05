import { request } from 'node:http';
import { WebSocket } from 'ws';

import { afterEach, describe, expect, it } from 'vitest';

import {
  createSignalServer,
  isAllowedSignalOrigin,
  type SignalServer,
} from '../src/index';

const servers: SignalServer[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => server.close()),
  );
});

function get(
  port: number,
  path: string,
  headers: Record<string, string> = {},
): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const requestHandle = request(
      { host: '127.0.0.1', port, path, headers },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          resolve({
            statusCode: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    requestHandle.on('error', reject);
    requestHandle.end();
  });
}

describe('signaling HTTP entry point', () => {
  it('serves healthz without exposing room state and rejects non-same-origin signaling', async () => {
    const signal = createSignalServer({
      origin: 'https://chat.example.test',
    });
    servers.push(signal);
    const address = await signal.listen(0, '127.0.0.1');
    const health = await get(address.port, '/healthz');

    expect(health.statusCode).toBe(200);
    expect(health.body).toBe('{"status":"ok"}');
    expect(isAllowedSignalOrigin('https://chat.example.test', 'https://chat.example.test')).toBe(true);
    expect(isAllowedSignalOrigin('https://evil.example.test', 'https://chat.example.test')).toBe(false);

    const signalResponse = await get(address.port, '/signal', {
      origin: 'https://evil.example.test',
    });
    expect(signalResponse.statusCode).toBe(403);
  });

  it('guards malformed request targets and performs real origin-checked upgrades', async () => {
    const signal = createSignalServer({
      origin: 'http://chat.example.test',
    });
    servers.push(signal);
    const address = await signal.listen(0, '127.0.0.1');

    const malformed = await get(address.port, '/%');
    expect(malformed.statusCode).toBe(400);

    const allowed = await get(address.port, '/signal', {
      origin: 'http://chat.example.test',
    });
    expect(allowed.statusCode).toBe(426);

    const accepted = new WebSocket(
      `ws://127.0.0.1:${address.port}/signal`,
      { origin: 'http://chat.example.test' },
    );
    await new Promise<void>((resolve, reject) => {
      accepted.once('open', () => resolve());
      accepted.once('error', reject);
    });
    accepted.close();
    await new Promise<void>((resolve) => accepted.once('close', () => resolve()));

    const rejected = new WebSocket(
      `ws://127.0.0.1:${address.port}/signal`,
      { origin: 'http://evil.example.test' },
    );
    await new Promise<void>((resolve) => {
      rejected.once('error', () => resolve());
      rejected.once('close', () => resolve());
    });
  });
});
