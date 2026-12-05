import { request } from 'node:http';
import { WebSocket } from 'ws';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  OutboundQueue,
  createSignalServer,
  isAllowedSignalOrigin,
  type SignalServer,
} from '../src/index';

const servers: SignalServer[] = [];

interface DeferredTransport {
  readyState: number;
  readonly sent: string[];
  readonly callbacks: Array<(error?: Error) => void>;
  readonly closed: Array<{ code?: number; reason?: string }>;
  send(data: string, callback: (error?: Error) => void): void;
  close(code?: number, reason?: string): void;
}

function deferredTransport(): DeferredTransport {
  const transport: DeferredTransport = {
    readyState: WebSocket.OPEN,
    sent: [],
    callbacks: [],
    closed: [],
    send(data, callback) {
      this.sent.push(data);
      this.callbacks.push(callback);
    },
    close(code, reason) {
      this.closed.push({ code, reason });
      this.readyState = WebSocket.CLOSED;
    },
  };
  return transport;
}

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

describe('signaling terminal transport', () => {
  it('drains a queued terminal notification before closing', () => {
    const transport = deferredTransport();
    const queue = new OutboundQueue(
      transport as unknown as WebSocket,
      1,
      1_024,
      () => undefined,
    );

    queue.enqueue({ type: 'prior-frame' });
    queue.closeAfter({ type: 'room-ended' }, 4002, 'room ended');

    expect(transport.sent.map((value) => JSON.parse(value))).toEqual([
      { type: 'prior-frame' },
    ]);
    transport.callbacks.shift()?.();
    expect(transport.sent.map((value) => JSON.parse(value))).toEqual([
      { type: 'prior-frame' },
      { type: 'room-ended' },
    ]);
    expect(transport.closed).toHaveLength(0);

    transport.callbacks.shift()?.();
    expect(transport.closed).toEqual([
      { code: 4002, reason: 'room ended' },
    ]);
  });

  it('closes a stalled terminal operation at its deadline', () => {
    vi.useFakeTimers();
    try {
      const transport = deferredTransport();
      const queue = new OutboundQueue(
        transport as unknown as WebSocket,
        1,
        1_024,
        () => undefined,
      );

      queue.enqueue({ type: 'prior-frame' });
      queue.closeAfter({ type: 'room-ended' }, 4002, 'room ended');
      vi.advanceTimersByTime(251);

      expect(transport.closed).toEqual([
        { code: 4002, reason: 'room ended' },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});
