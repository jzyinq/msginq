import { request } from 'node:http';

import { afterEach, describe, expect, it } from 'vitest';

import { createIdentity } from '@msginq/protocol';

import { createSignalServer, type SignalServer } from '../src/index';
import { ImageStore, sniffImage } from '../src/images';
import { createRoomService } from '../src/rooms';
import { connection, last, messagesOf, openRoom } from './helpers';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/eL9GtQAAAABJRU5ErkJggg==',
  'base64',
);
const origin = 'https://chat.example.test';
const servers: SignalServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

function call(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: Buffer,
): Promise<{ statusCode: number; headers: Record<string, unknown>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const handle = request({ host: '127.0.0.1', port, method, path, headers }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () =>
        resolve({ statusCode: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) }),
      );
    });
    handle.on('error', reject);
    handle.end(body);
  });
}

describe('image store', () => {
  it('recognizes images by their bytes only', () => {
    expect(sniffImage(png)).toBe('image/png');
    expect(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffImage(Buffer.from('GIF89a...'))).toBe('image/gif');
    expect(sniffImage(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(sniffImage(Buffer.from('RIFF\0\0\0\0WAVE'))).toBeNull();
  });

  it('uses each ticket once, expires tickets and enforces size limits', () => {
    let now = 1_000;
    const store = new ImageStore({
      now: () => now,
      maxImageBytes: 100,
      maxRoomBytes: 2 * png.byteLength,
      maxTotalBytes: 3 * png.byteLength,
      ticketLifetimeMs: 10,
    });
    const ticket = (roomId: string): string => {
      const issued = store.issueTicket(roomId);
      if (!issued.ok) throw new Error(issued.error);
      return issued.ticket;
    };
    const first = ticket('room-a');
    const stored = store.put(first, png);
    expect(stored.ok).toBe(true);
    expect(store.put(first, png)).toEqual({ ok: false, error: 'ticket-invalid' });
    expect(store.get(stored.ok ? stored.id : '')?.mime).toBe('image/png');

    const late = ticket('room-a');
    now += 10;
    expect(store.ticketIsValid(late)).toBe(false);
    expect(store.put(late, png)).toEqual({ ok: false, error: 'ticket-invalid' });

    expect(store.put(ticket('room-a'), Buffer.alloc(101))).toEqual({ ok: false, error: 'image-too-large' });
    expect(store.put(ticket('room-a'), Buffer.from('not an image'))).toEqual({ ok: false, error: 'image-type' });
    const spare = ticket('room-a');
    expect(store.put(ticket('room-a'), png).ok).toBe(true);
    expect(store.put(spare, png)).toEqual({ ok: false, error: 'image-room-full' });
    expect(store.issueTicket('room-a')).toEqual({ ok: false, error: 'image-room-full' });
    const waiting = ticket('room-c');
    expect(store.put(ticket('room-b'), png).ok).toBe(true);
    expect(store.put(waiting, png)).toEqual({ ok: false, error: 'image-storage-full' });
    expect(store.issueTicket('room-c')).toEqual({ ok: false, error: 'image-storage-full' });
  });

  it("forgets a room's images and open tickets when the room is deleted", () => {
    const store = new ImageStore();
    const issued = store.issueTicket('room-a');
    const unused = store.issueTicket('room-a');
    if (!issued.ok || !unused.ok) throw new Error('no ticket');
    const stored = store.put(issued.ticket, png);
    if (!stored.ok) throw new Error(stored.error);
    store.deleteRoom('room-a');
    expect(store.get(stored.id)).toBeUndefined();
    expect(store.ticketIsValid(unused.ticket)).toBe(false);
    expect(store.usage()).toEqual({ images: 0, bytes: 0 });
  });
});

describe('upload tickets', () => {
  it('go only to seated members and their images end with the room', async () => {
    let now = 5_000;
    const images = new ImageStore({ now: () => now });
    const service = createRoomService({ now: () => now, images, closingHoldLifetimeMs: 1_000 });
    const stranger = connection('stranger');
    await service.handle(stranger, { type: 'upload', requestId: 'r1' });
    expect(last(stranger).type).toBe('socket-auth-required');

    const socket = connection('creator');
    const roomId = await openRoom(service, socket, await createIdentity());
    await service.handle(socket, { type: 'upload', requestId: 'bad id!' });
    expect(last(socket).type).toBe('invalid-frame');
    await service.handle(socket, { type: 'upload', requestId: 'r2' });
    const ticket = last(socket, 'upload-ticket');
    expect(ticket).toMatchObject({ roomId, requestId: 'r2' });
    const stored = images.put(String(ticket.ticket), png);
    if (!stored.ok) throw new Error(stored.error);

    await service.handle(socket, { type: 'closing' });
    service.disconnect(socket.id);
    now += 60_000;
    service.sweep(now);
    expect(service.getRoom(roomId)?.status).toBe('ended');
    expect(images.get(stored.id)).toBeUndefined();
  });

  it('are refused without an image store', async () => {
    const service = createRoomService({ now: () => 5_000 });
    const socket = connection('creator');
    await openRoom(service, socket, await createIdentity());
    await service.handle(socket, { type: 'upload', requestId: 'r1' });
    expect(messagesOf(socket, 'upload-ticket')).toHaveLength(0);
    expect(last(socket).type).toBe('unsupported-command');
  });
});

describe('image HTTP routes', () => {
  it('store an upload once and serve it with locked-down headers', async () => {
    const images = new ImageStore({ maxImageBytes: 1_024 });
    const signal = createSignalServer({ origin, images });
    servers.push(signal);
    const { port } = await signal.listen(0, '127.0.0.1');
    const issued = images.issueTicket('room-a');
    if (!issued.ok) throw new Error(issued.error);
    const headers = { origin, 'x-upload-ticket': issued.ticket, 'content-type': 'image/png' };

    expect((await call(port, 'POST', '/i', { ...headers, origin: 'https://evil.example.test' }, png)).statusCode).toBe(
      403,
    );
    expect((await call(port, 'POST', '/i', { origin }, png)).statusCode).toBe(401);
    const uploaded = await call(port, 'POST', '/i', headers, png);
    expect(uploaded.statusCode).toBe(201);
    const { id } = JSON.parse(uploaded.body.toString()) as { id: string };
    expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/u);
    expect((await call(port, 'POST', '/i', headers, png)).statusCode).toBe(401);

    const served = await call(port, 'GET', `/i/${id}`);
    expect(served.statusCode).toBe(200);
    expect(served.body.equals(png)).toBe(true);
    expect(served.headers).toMatchObject({
      'content-type': 'image/png',
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'cross-origin-resource-policy': 'same-origin',
    });
    const head = await call(port, 'HEAD', `/i/${id}`);
    expect(head.statusCode).toBe(200);
    expect(head.body.byteLength).toBe(0);
    expect((await call(port, 'GET', '/i/AAAAAAAAAAAAAAAAAAAAAA')).statusCode).toBe(404);
    expect((await call(port, 'GET', '/i/../signal')).statusCode).not.toBe(200);
  });

  it('refuse oversized and non-image uploads', async () => {
    const images = new ImageStore({ maxImageBytes: 1_024 });
    const signal = createSignalServer({ origin, images });
    servers.push(signal);
    const { port } = await signal.listen(0, '127.0.0.1');
    const ticket = (): string => {
      const issued = images.issueTicket('room-a');
      if (!issued.ok) throw new Error(issued.error);
      return issued.ticket;
    };
    const big = await call(
      port,
      'POST',
      '/i',
      { origin, 'x-upload-ticket': ticket() },
      Buffer.concat([png, Buffer.alloc(2_000)]),
    );
    expect(big.statusCode).toBe(413);
    const svg = await call(port, 'POST', '/i', { origin, 'x-upload-ticket': ticket() }, Buffer.from('<svg/>'));
    expect(svg.statusCode).toBe(415);
    expect(images.usage().images).toBe(0);
  });
});
