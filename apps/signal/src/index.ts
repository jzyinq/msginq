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

const defaultMaxPayloadBytes = 256 * 1024;
const healthBody = '{"status":"ok"}';

export interface SignalServerOptions extends RoomServiceOptions {
  readonly origin?: string;
  readonly allowedOrigins?: readonly string[];
  readonly maxPayloadBytes?: number;
  readonly roomService?: RoomService;
}

export interface SignalServer {
  readonly server: Server;
  readonly service: RoomService;
  listen(port?: number, host?: string): Promise<AddressInfo>;
  start(port?: number, host?: string): Promise<AddressInfo>;
  close(): Promise<void>;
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

function rejectUpgrade(
  socket: NodeJS.WritableStream & { destroy: () => void },
  statusCode: number,
): void {
  const statusText = statusCode === 403 ? 'Forbidden' : 'Upgrade Required';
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

function sendJson(socket: WebSocket, message: SignalServerMessage): void {
  if (socket.readyState !== WebSocket.OPEN) {
    return;
  }
  try {
    socket.send(JSON.stringify(message));
  } catch {
    // Closing sockets are expected during room shutdown. Do not log bodies.
  }
}

function stripServerOptions(
  options: SignalServerOptions,
): RoomServiceOptions {
  const {
    origin: _origin,
    allowedOrigins: _allowedOrigins,
    maxPayloadBytes: _maxPayloadBytes,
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
  const service =
    options.roomService ?? createRoomService(stripServerOptions(options));
  const webSocketServer = new WebSocketServer({
    noServer: true,
    maxPayload: maxPayloadBytes,
    clientTracking: true,
  });
  const server = createHttpServer((request, response) => {
    const path = new URL(
      request.url ?? '/',
      `http://${request.headers.host ?? 'localhost'}`,
    ).pathname;
    if (path === '/healthz' && (request.method === 'GET' || request.method === 'HEAD')) {
      writeText(response, 200, request.method === 'HEAD' ? '' : healthBody);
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
    const path = new URL(
      request.url ?? '/',
      `http://${request.headers.host ?? 'localhost'}`,
    ).pathname;
    if (path !== '/signal' || !allowedOrigin(request, options)) {
      rejectUpgrade(socket, 403);
      return;
    }
    if (request.headers.upgrade?.toLowerCase() !== 'websocket') {
      rejectUpgrade(socket, 426);
      return;
    }
    webSocketServer.handleUpgrade(request, socket, head, (webSocket) => {
      webSocketServer.emit('connection', webSocket, request);
    });
  });

  webSocketServer.on('connection', (webSocket: WebSocket) => {
    const connectionId = randomUUID();
    const connection: Connection = {
      id: connectionId,
      send: (message) => sendJson(webSocket, message),
      close: (code, reason) => {
        if (webSocket.readyState === WebSocket.OPEN) {
          webSocket.close(code, reason);
        }
      },
    };

    webSocket.on('message', (raw) => {
      if (rawSize(raw) > maxPayloadBytes) {
        sendJson(webSocket, { type: 'message-too-large' });
        webSocket.close(1009, 'message too large');
        return;
      }
      let input: unknown;
      try {
        input = JSON.parse(rawText(raw)) as unknown;
      } catch {
        sendJson(webSocket, { type: 'invalid-frame' });
        return;
      }
      if (typeof input !== 'object' || input === null || Array.isArray(input)) {
        sendJson(webSocket, { type: 'invalid-frame' });
        return;
      }
      void service.handle(connection, input as SignalInput);
    });
    webSocket.on('close', () => service.disconnect(connectionId));
    webSocket.on('error', () => service.disconnect(connectionId));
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
        const finish = (error?: Error): void => {
          if (error) reject(error);
          else resolve();
        };
        if (!listening) {
          finish(webSocketError ?? undefined);
          return;
        }
        server.close((serverError) => {
          finish(serverError ?? webSocketError ?? undefined);
        });
      });
    });

  return {
    server,
    service,
    listen,
    start: listen,
    close,
  };
}

export { createSignalServer as createServer };
export * from './rooms';
export * from './turn';
