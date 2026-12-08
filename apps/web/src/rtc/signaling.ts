const webSocketOpen = 1;
const maxMessageBytes = 256 * 1024;
// Browsers can wait minutes on a network that is gone.
const connectTimeoutMs = 10_000;

export interface WebSocketLike {
  readonly readyState: number;
  onopen: (() => void) | null;
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  send(value: string): void;
  close(code?: number, reason?: string): void;
}

export type SignalingCommand = Readonly<Record<string, unknown>>;
export type SignalingMessage = Readonly<Record<string, unknown>>;

export interface SignalingConnection {
  send(command: SignalingCommand): Promise<void>;
  subscribe(listener: (message: SignalingMessage) => void): () => void;
  onClose(listener: () => void): () => void;
  close(code?: number, reason?: string): void;
}

export interface SignalingAdapter {
  connect(): Promise<SignalingConnection>;
}

export interface WebSocketSignalingOptions {
  readonly url: string;
  readonly WebSocket?: new (url: string) => WebSocketLike;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function messageText(data: unknown): string | null {
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) {
    return new TextDecoder().decode(data);
  }
  if (ArrayBuffer.isView(data)) {
    return new TextDecoder().decode(
      new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    );
  }
  return null;
}

export function createWebSocketSignaling(
  options: WebSocketSignalingOptions,
): SignalingAdapter {
  if (
    typeof options.url !== 'string' ||
    options.url.length === 0 ||
    options.url.length > 8 * 1024
  ) {
    throw new TypeError('invalid signaling URL');
  }

  return {
    connect(): Promise<SignalingConnection> {
      const Constructor =
        options.WebSocket ??
        (globalThis.WebSocket as unknown as
          | (new (url: string) => WebSocketLike)
          | undefined);
      if (!Constructor) {
        return Promise.reject(new Error('WebSocket is unavailable'));
      }

      return new Promise<SignalingConnection>((resolve, reject) => {
        const socket = new Constructor(options.url);
        const listeners = new Set<(message: SignalingMessage) => void>();
        const closeListeners = new Set<() => void>();
        let opened = false;
        let settled = false;

        const timer = setTimeout(() => socket.onerror?.(), connectTimeoutMs);
        const connection: SignalingConnection = {
          async send(command): Promise<void> {
            if (!isRecord(command)) {
              throw new TypeError('invalid signaling command');
            }
            if (socket.readyState !== webSocketOpen) {
              throw new Error('signaling socket is not open');
            }
            const encoded = JSON.stringify(command);
            if (new TextEncoder().encode(encoded).byteLength > maxMessageBytes) {
              throw new RangeError('signaling command is too large');
            }
            socket.send(encoded);
          },
          subscribe(listener) {
            listeners.add(listener);
            return () => {
              listeners.delete(listener);
            };
          },
          onClose(listener) {
            closeListeners.add(listener);
            return () => {
              closeListeners.delete(listener);
            };
          },
          close(code, reason) {
            socket.close(code, reason);
          },
        };

        socket.onopen = () => {
          clearTimeout(timer);
          if (settled) return;
          settled = true;
          opened = true;
          resolve(connection);
        };
        socket.onmessage = (event) => {
          const text = messageText(event.data);
          if (!text || new TextEncoder().encode(text).byteLength > maxMessageBytes) {
            return;
          }
          let parsed: unknown;
          try {
            parsed = JSON.parse(text);
          } catch {
            return;
          }
          if (!isRecord(parsed)) return;
          for (const listener of [...listeners]) listener(parsed);
        };
        socket.onclose = () => {
          clearTimeout(timer);
          if (!settled) {
            settled = true;
            reject(new Error('signaling socket closed before opening'));
            return;
          }
          if (!opened) return;
          for (const listener of [...closeListeners]) listener();
        };
        socket.onerror = () => {
          if (!settled) {
            settled = true;
            try {
              socket.close();
            } catch {
              // Preserve the connection failure even if closing also fails.
            }
            reject(new Error('signaling socket failed to open'));
          }
        };
      });
    },
  };
}
