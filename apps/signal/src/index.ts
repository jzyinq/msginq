import { randomUUID } from 'node:crypto';
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, WebSocket, type RawData } from 'ws';

import {
  createRoomService,
  type Connection,
  type RoomService,
  type RoomServiceOptions,
  type SignalInput,
  type SignalServerMessage,
} from './rooms';
import { ImageStore, imageIdPattern, type PutResult } from './images';

const defaultMaxPayloadBytes = 256 * 1024;
const defaultMaxConnections = 1_024;
const defaultPreAuthLifetimeMs = 15_000;
const defaultMaxInboundMessagesPerWindow = 60;
const defaultInboundRateWindowMs = 1_000;
const defaultMaxOutboundMessages = 128;
const defaultMaxOutboundBytes = 512 * 1024;
const terminalSendDeadlineMs = 250;
const healthBody = '{"status":"ok"}';

export interface SignalServerOptions extends RoomServiceOptions {
  readonly origin?: string;
  readonly allowedOrigins?: readonly string[];
  readonly maxPayloadBytes?: number;
  readonly maxConnections?: number;
  readonly preAuthLifetimeMs?: number;
  readonly maxInboundMessagesPerWindow?: number;
  readonly inboundRateWindowMs?: number;
  readonly maxOutboundMessages?: number;
  readonly maxOutboundBytes?: number;
  readonly roomService?: RoomService;
}

export interface SignalServer {
  readonly server: Server;
  readonly service: RoomService;
  readonly images: ImageStore;
  /** Totals for the server's own log: counts only, nothing about who. */
  usage(): SignalUsage;
  listen(port?: number, host?: string): Promise<AddressInfo>;
  start(port?: number, host?: string): Promise<AddressInfo>;
  close(): Promise<void>;
}

export interface SignalUsage {
  readonly connections: number;
  readonly rooms: number;
  readonly members: number;
  readonly images: number;
  readonly imageBytes: number;
}

export function isAllowedSignalOrigin(
  origin: string | undefined,
  expectedOrigin: string,
): boolean {
  return (
    typeof origin === 'string' &&
    origin.length > 0 &&
    origin === expectedOrigin
  );
}

function requestOrigin(
  request: IncomingMessage,
  configuredOrigin: string | undefined,
): string {
  if (configuredOrigin) {
    return configuredOrigin;
  }
  const host = request.headers.host;
  if (!host) {
    return '';
  }
  const encrypted = (request.socket as { encrypted?: boolean }).encrypted;
  return `${encrypted ? 'https' : 'http'}://${host}`;
}

function allowedOrigin(
  request: IncomingMessage,
  options: SignalServerOptions,
): boolean {
  const origin = request.headers.origin;
  const expected = requestOrigin(request, options.origin);
  if (isAllowedSignalOrigin(origin, expected)) {
    return true;
  }
  return (
    typeof origin === 'string' &&
    (options.allowedOrigins ?? []).some((candidate) =>
      isAllowedSignalOrigin(origin, candidate),
    )
  );
}

function requestPath(request: IncomingMessage): string | null {
  const target = request.url;
  if (
    typeof target !== 'string' ||
    target.length === 0 ||
    target.length > 8 * 1024 ||
    /%(?![0-9a-f]{2})/iu.test(target)
  ) {
    return null;
  }
  try {
    const pathname = new URL(target, 'http://localhost').pathname;
    decodeURIComponent(pathname);
    return pathname;
  } catch {
    return null;
  }
}

function writeText(
  response: ServerResponse,
  statusCode: number,
  body: string,
): void {
  response.statusCode = statusCode;
  response.setHeader('content-type', 'application/json; charset=utf-8');
  response.setHeader('cache-control', 'no-store');
  response.setHeader('content-length', Buffer.byteLength(body));
  response.end(body);
}

const uploadErrorStatus: Record<Exclude<PutResult, { ok: true }>['error'], number> = {
  'ticket-invalid': 401,
  'image-too-large': 413,
  'image-type': 415,
  'image-room-full': 507,
  'image-storage-full': 507,
};

/** Reads at most limit bytes. Resolves null if the body is larger. */
function readBody(request: IncomingMessage, limit: number): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    request.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.byteLength;
      if (size > limit) {
        done = true;
        resolve(null);
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks, size));
    });
    request.on('error', (error) => {
      if (done) return;
      done = true;
      reject(error);
    });
  });
}

async function receiveImage(
  request: IncomingMessage,
  response: ServerResponse,
  images: ImageStore,
): Promise<void> {
  const ticket = request.headers['x-upload-ticket'];
  if (typeof ticket !== 'string' || !imageIdPattern.test(ticket) || !images.ticketIsValid(ticket)) {
    response.setHeader('connection', 'close');
    writeText(response, 401, '{"error":"ticket-invalid"}');
    return;
  }
  const declared = Number(request.headers['content-length']);
  let body: Buffer | null = null;
  if (!(declared > images.maxImageBytes)) {
    try {
      body = await readBody(request, images.maxImageBytes);
    } catch {
      return;
    }
  }
  if (!body) {
    // Stop the rest of an oversized upload once the answer is out.
    response.setHeader('connection', 'close');
    response.once('finish', () => request.destroy());
    writeText(response, 413, '{"error":"image-too-large"}');
    return;
  }
  const stored = images.put(ticket, body);
  if (stored.ok) writeText(response, 201, JSON.stringify({ id: stored.id }));
  else writeText(response, uploadErrorStatus[stored.error], JSON.stringify({ error: stored.error }));
}

function serveImage(
  request: IncomingMessage,
  response: ServerResponse,
  images: ImageStore,
  id: string,
): void {
  const image = images.get(id);
  if (!image) {
    writeText(response, 404, '{"error":"not-found"}');
    return;
  }
  response.statusCode = 200;
  response.setHeader('content-type', image.mime);
  response.setHeader('content-length', image.bytes.byteLength);
  response.setHeader('content-disposition', 'inline');
  // Gone when the room ends, so neither browsers nor Cloudflare keep copies.
  response.setHeader('cache-control', 'private, no-store');
  response.setHeader('x-content-type-options', 'nosniff');
  response.setHeader('content-security-policy', "default-src 'none'; sandbox");
  response.setHeader('cross-origin-resource-policy', 'same-origin');
  response.setHeader('referrer-policy', 'no-referrer');
  response.end(request.method === 'HEAD' ? undefined : image.bytes);
}

function rejectUpgrade(
  socket: NodeJS.WritableStream & { destroy: () => void },
  statusCode: number,
): void {
  const statusText =
    statusCode === 400
      ? 'Bad Request'
      : statusCode === 403
        ? 'Forbidden'
        : statusCode === 503
          ? 'Service Unavailable'
          : 'Upgrade Required';
  try {
    socket.write(
      `HTTP/1.1 ${statusCode} ${statusText}\r\nConnection: close\r\n\r\n`,
    );
  } finally {
    socket.destroy();
  }
}

function rawSize(raw: RawData): number {
  if (typeof raw === 'string') {
    return Buffer.byteLength(raw);
  }
  if (raw instanceof ArrayBuffer) {
    return raw.byteLength;
  }
  if (Array.isArray(raw)) {
    return raw.reduce((size, chunk) => size + chunk.byteLength, 0);
  }
  return raw.byteLength;
}

function rawText(raw: RawData): string {
  if (typeof raw === 'string') {
    return raw;
  }
  if (raw instanceof ArrayBuffer) {
    return Buffer.from(raw).toString('utf8');
  }
  if (Array.isArray(raw)) {
    return Buffer.concat(raw).toString('utf8');
  }
  return raw.toString('utf8');
}

function boundedInteger(
  value: number,
  minimum: number,
  maximum: number,
  field: string,
): number {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new RangeError(`invalid ${field}`);
  }
  return value;
}

function boundedDuration(value: number, field: string): number {
  if (!Number.isInteger(value) || value <= 0 || value > 24 * 60 * 60 * 1000) {
    throw new RangeError(`invalid ${field}`);
  }
  return value;
}

function isAuthenticatedMessage(message: SignalServerMessage): boolean {
  return (
    message.type === 'room-opened' ||
    message.type === 'room-resumed' ||
    message.type === 'guest-connected'
  );
}

interface OutboundItem {
  readonly encoded: string;
  readonly terminal?: boolean;
}

export class OutboundQueue {
  private readonly socket: WebSocket;

  private readonly maxMessages: number;

  private readonly maxBytes: number;

  private readonly onFailure: () => void;

  private readonly queue: OutboundItem[] = [];

  private queuedBytes = 0;

  private pumping = false;

  private accepting = true;

  private closing = false;

  private terminal?: OutboundItem;

  private terminalClose?: {
    readonly code?: number;
    readonly reason?: string;
  };

  private terminalInFlight = false;

  private terminalTimer?: NodeJS.Timeout;

  public constructor(
    socket: WebSocket,
    maxMessages: number,
    maxBytes: number,
    onFailure: () => void,
  ) {
    this.socket = socket;
    this.maxMessages = maxMessages;
    this.maxBytes = maxBytes;
    this.onFailure = onFailure;
  }

  public enqueue(message: SignalServerMessage): void {
    if (!this.accepting || this.socket.readyState !== WebSocket.OPEN) {
      return;
    }
    let encoded: string;
    try {
      encoded = JSON.stringify(message);
    } catch {
      this.fail();
      return;
    }
    const bytes = Buffer.byteLength(encoded);
    if (
      this.queue.length >= this.maxMessages ||
      this.queuedBytes + bytes > this.maxBytes
    ) {
      this.fail();
      return;
    }
    this.queue.push({ encoded });
    this.queuedBytes += bytes;
    this.pump();
  }

  public closeAfter(
    message: SignalServerMessage,
    code?: number,
    reason?: string,
  ): void {
    if (!this.accepting || this.closing) {
      this.forceClose(code, reason);
      return;
    }
    if (
      this.socket.readyState !== WebSocket.OPEN &&
      this.socket.readyState !== WebSocket.CONNECTING
    ) {
      this.forceClose(code, reason);
      return;
    }
    let encoded: string;
    try {
      encoded = JSON.stringify(message);
    } catch {
      this.forceClose(code, reason);
      return;
    }
    if (Buffer.byteLength(encoded) > this.maxBytes) {
      this.forceClose(code, reason);
      return;
    }

    this.accepting = false;
    this.closing = true;
    this.terminal = { encoded, terminal: true };
    this.terminalClose = { code, reason };
    this.terminalTimer = setTimeout(() => {
      this.forceClose(code, reason);
    }, terminalSendDeadlineMs);
    this.terminalTimer.unref();
    this.pump();
  }

  public stop(): void {
    this.accepting = false;
    this.closing = false;
    if (this.terminalTimer) {
      clearTimeout(this.terminalTimer);
      this.terminalTimer = undefined;
    }
    this.queue.length = 0;
    this.queuedBytes = 0;
    this.terminal = undefined;
    this.terminalClose = undefined;
    this.terminalInFlight = false;
  }

  private pump(): void {
    if (this.pumping || (!this.accepting && !this.closing)) {
      return;
    }
    const item =
      this.queue.shift() ??
      (this.terminal && !this.terminalInFlight
        ? (() => {
            this.terminalInFlight = true;
            return this.terminal;
          })()
        : undefined);
    if (item === undefined) {
      return;
    }
    if (!item.terminal) {
      this.queuedBytes -= Buffer.byteLength(item.encoded);
    }
    this.pumping = true;
    try {
      this.socket.send(item.encoded, (error?: Error) => {
        this.pumping = false;
        if (error) {
          if (item.terminal) {
            this.forceClose(
              this.terminalClose?.code,
              this.terminalClose?.reason,
            );
          } else {
            this.fail();
          }
          return;
        }
        if (item.terminal) {
          this.finishTerminal();
        } else {
          this.pump();
        }
      });
    } catch {
      this.pumping = false;
      if (item.terminal) {
        this.forceClose(
          this.terminalClose?.code,
          this.terminalClose?.reason,
        );
      } else {
        this.fail();
      }
    }
  }

  private fail(): void {
    if (this.closing) {
      this.forceClose(
        this.terminalClose?.code,
        this.terminalClose?.reason,
      );
      return;
    }
    if (!this.accepting) {
      return;
    }
    this.accepting = false;
    this.queue.length = 0;
    this.queuedBytes = 0;
    this.onFailure();
    try {
      this.socket.close(1013, 'outbound queue limit');
    } catch {
      // The transport may already be closing.
    }
  }

  private finishTerminal(): void {
    if (!this.closing) {
      return;
    }
    const close = this.terminalClose;
    if (this.terminalTimer) {
      clearTimeout(this.terminalTimer);
      this.terminalTimer = undefined;
    }
    this.closing = false;
    this.terminal = undefined;
    this.terminalClose = undefined;
    this.terminalInFlight = false;
    try {
      this.socket.close(close?.code, close?.reason);
    } catch {
      // The transport may already have closed.
    }
  }

  private forceClose(code?: number, reason?: string): void {
    if (this.terminalTimer) {
      clearTimeout(this.terminalTimer);
      this.terminalTimer = undefined;
    }
    this.accepting = false;
    this.closing = false;
    this.queue.length = 0;
    this.queuedBytes = 0;
    this.terminal = undefined;
    this.terminalClose = undefined;
    this.terminalInFlight = false;
    this.onFailure();
    try {
      this.socket.close(code, reason);
    } catch {
      // The transport may already be closing.
    }
  }
}

function stripServerOptions(
  options: SignalServerOptions,
): RoomServiceOptions {
  const {
    origin: _origin,
    allowedOrigins: _allowedOrigins,
    maxPayloadBytes: _maxPayloadBytes,
    maxConnections: _maxConnections,
    preAuthLifetimeMs: _preAuthLifetimeMs,
    maxInboundMessagesPerWindow: _maxInboundMessagesPerWindow,
    inboundRateWindowMs: _inboundRateWindowMs,
    maxOutboundMessages: _maxOutboundMessages,
    maxOutboundBytes: _maxOutboundBytes,
    roomService: _roomService,
    ...roomOptions
  } = options;
  return roomOptions;
}

export function createSignalServer(
  options: SignalServerOptions = {},
): SignalServer {
  const maxPayloadBytes = options.maxPayloadBytes ?? defaultMaxPayloadBytes;
  if (
    !Number.isInteger(maxPayloadBytes) ||
    maxPayloadBytes <= 0 ||
    maxPayloadBytes > defaultMaxPayloadBytes
  ) {
    throw new RangeError('invalid signaling payload limit');
  }
  const maxConnections = boundedInteger(
    options.maxConnections ?? defaultMaxConnections,
    1,
    65_536,
    'connection limit',
  );
  const preAuthLifetimeMs = boundedDuration(
    options.preAuthLifetimeMs ?? defaultPreAuthLifetimeMs,
    'pre-authentication lifetime',
  );
  const maxInboundMessagesPerWindow = boundedInteger(
    options.maxInboundMessagesPerWindow ?? defaultMaxInboundMessagesPerWindow,
    1,
    10_000,
    'inbound message limit',
  );
  const inboundRateWindowMs = boundedDuration(
    options.inboundRateWindowMs ?? defaultInboundRateWindowMs,
    'inbound rate window',
  );
  const maxOutboundMessages = boundedInteger(
    options.maxOutboundMessages ?? defaultMaxOutboundMessages,
    1,
    10_000,
    'outbound message limit',
  );
  const maxOutboundBytes = boundedInteger(
    options.maxOutboundBytes ?? defaultMaxOutboundBytes,
    1,
    16 * 1024 * 1024,
    'outbound byte limit',
  );
  const images = options.images ?? new ImageStore();
  const service =
    options.roomService ?? createRoomService({ ...stripServerOptions(options), images });
  const webSocketServer = new WebSocketServer({
    noServer: true,
    maxPayload: maxPayloadBytes,
    clientTracking: true,
  });
  let activeConnections = 0;

  const server = createHttpServer((request, response) => {
    const path = requestPath(request);
    if (path === null) {
      writeText(response, 400, '{"error":"bad-request"}');
      return;
    }
    if (
      path === '/healthz' &&
      (request.method === 'GET' || request.method === 'HEAD')
    ) {
      writeText(response, 200, request.method === 'HEAD' ? '' : healthBody);
      return;
    }
    if (path === '/i' && request.method === 'POST') {
      if (!allowedOrigin(request, options)) {
        response.setHeader('connection', 'close');
        writeText(response, 403, '{"error":"forbidden"}');
        return;
      }
      void receiveImage(request, response, images).catch(() => {
        if (!response.headersSent) writeText(response, 500, '{"error":"request-failed"}');
      });
      return;
    }
    const imagePath = /^\/i\/([^/]+)$/u.exec(path);
    if (imagePath && (request.method === 'GET' || request.method === 'HEAD')) {
      serveImage(request, response, images, imagePath[1]);
      return;
    }
    if (path === '/signal') {
      if (!allowedOrigin(request, options)) {
        writeText(response, 403, '{"error":"forbidden"}');
        return;
      }
      writeText(response, 426, '{"error":"upgrade-required"}');
      return;
    }
    writeText(response, 404, '{"error":"not-found"}');
  });

  server.on('upgrade', (request, socket, head) => {
    const path = requestPath(request);
    if (path === null) {
      rejectUpgrade(socket, 400);
      return;
    }
    if (path !== '/signal' || !allowedOrigin(request, options)) {
      rejectUpgrade(socket, 403);
      return;
    }
    if (request.headers.upgrade?.toLowerCase() !== 'websocket') {
      rejectUpgrade(socket, 426);
      return;
    }
    if (activeConnections >= maxConnections) {
      rejectUpgrade(socket, 503);
      return;
    }
    webSocketServer.handleUpgrade(request, socket, head, (webSocket) => {
      activeConnections += 1;
      webSocketServer.emit('connection', webSocket, request);
    });
  });

  webSocketServer.on('connection', (webSocket: WebSocket) => {
    const connectionId = randomUUID();
    let authenticated = false;
    let finalized = false;
    let preAuthTimer: NodeJS.Timeout | undefined;
    const outbound = new OutboundQueue(
      webSocket,
      maxOutboundMessages,
      maxOutboundBytes,
      () => {
        service.disconnect(connectionId);
      },
    );
    const finish = (): void => {
      if (finalized) {
        return;
      }
      finalized = true;
      activeConnections -= 1;
      if (preAuthTimer) {
        clearTimeout(preAuthTimer);
      }
      outbound.stop();
      service.disconnect(connectionId);
    };
    const markAuthenticated = (): void => {
      if (authenticated) {
        return;
      }
      authenticated = true;
      if (preAuthTimer) {
        clearTimeout(preAuthTimer);
        preAuthTimer = undefined;
      }
    };
    const connection: Connection = {
      id: connectionId,
      send: (message) => {
        if (isAuthenticatedMessage(message)) {
          markAuthenticated();
        }
        outbound.enqueue(message);
      },
      closeAfterSend: (message, code, reason) => {
        outbound.closeAfter(message, code, reason);
      },
      close: (code, reason) => {
        if (
          webSocket.readyState === WebSocket.OPEN ||
          webSocket.readyState === WebSocket.CONNECTING
        ) {
          webSocket.close(code, reason);
        }
      },
    };

    preAuthTimer = setTimeout(() => {
      if (!authenticated && webSocket.readyState === WebSocket.OPEN) {
        service.disconnect(connectionId);
        webSocket.close(4003, 'authentication timeout');
      }
    }, preAuthLifetimeMs);
    preAuthTimer.unref();

    let inboundWindowStartedAt = Date.now();
    let inboundCount = 0;
    const acceptInbound = (): boolean => {
      const now = Date.now();
      if (
        now < inboundWindowStartedAt ||
        now - inboundWindowStartedAt >= inboundRateWindowMs
      ) {
        inboundWindowStartedAt = now;
        inboundCount = 0;
      }
      inboundCount += 1;
      if (inboundCount > maxInboundMessagesPerWindow) {
        outbound.enqueue({ type: 'rate-limited' });
        webSocket.close(1008, 'inbound rate limit');
        return false;
      }
      return true;
    };

    webSocket.on('message', (raw) => {
      if (!acceptInbound()) {
        return;
      }
      if (rawSize(raw) > maxPayloadBytes) {
        outbound.enqueue({ type: 'message-too-large' });
        webSocket.close(1009, 'message too large');
        return;
      }
      let input: unknown;
      try {
        input = JSON.parse(rawText(raw)) as unknown;
      } catch {
        outbound.enqueue({ type: 'invalid-frame' });
        return;
      }
      if (typeof input !== 'object' || input === null || Array.isArray(input)) {
        outbound.enqueue({ type: 'invalid-frame' });
        return;
      }
      void service.handle(connection, input as SignalInput).catch(() => {
        // The service converts protocol failures to bounded error frames.
      });
    });
    webSocket.on('close', finish);
    webSocket.on('error', finish);
  });

  const heartbeat = setInterval(() => {
    service.sweep(Date.now());
  }, 5_000);
  heartbeat.unref();

  let listening = false;
  const listen = (
    port = 0,
    host = '127.0.0.1',
  ): Promise<AddressInfo> =>
    new Promise((resolve, reject) => {
      const onError = (error: Error): void => {
        server.off('listening', onListening);
        reject(error);
      };
      const onListening = (): void => {
        server.off('error', onError);
        const address = server.address();
        if (!address || typeof address === 'string') {
          reject(new Error('signal server has no address'));
          return;
        }
        listening = true;
        resolve(address);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    });

  const close = (): Promise<void> =>
    new Promise((resolve, reject) => {
      clearInterval(heartbeat);
      for (const client of webSocketServer.clients) {
        client.close(1001, 'server shutdown');
      }
      webSocketServer.close((webSocketError) => {
        const finishClose = (error?: Error): void => {
          if (error) reject(error);
          else resolve();
        };
        if (!listening) {
          finishClose(webSocketError ?? undefined);
          return;
        }
        server.close((serverError) => {
          finishClose(serverError ?? webSocketError ?? undefined);
        });
      });
    });

  const usage = (): SignalUsage => {
    const { rooms, members } = service.usage();
    const stored = images.usage();
    return { connections: activeConnections, rooms, members, images: stored.images, imageBytes: stored.bytes };
  };

  return {
    server,
    service,
    images,
    usage,
    listen,
    start: listen,
    close,
  };
}

export { createSignalServer as createServer };
export * from './rooms';
export * from './turn';
export * from './images';
