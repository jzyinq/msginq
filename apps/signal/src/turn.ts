import { createHmac } from 'node:crypto';

export const TURN_CREDENTIAL_LIFETIME_SECONDS = 10 * 60;
export const TURN_CREDENTIAL_LIFETIME_MS = TURN_CREDENTIAL_LIFETIME_SECONDS * 1000;
const encoder = new TextEncoder();

export interface TurnConfig {
  readonly urls: string | readonly string[];
  readonly sharedSecret?: string | Uint8Array;
  /** Alias accepted for coturn configurations that call this field `secret`. */
  readonly secret?: string | Uint8Array;
}

function invalid(message: string): never {
  throw new TypeError(message);
}

function normalizeUrls(value: string | readonly string[]): string[] {
  const urls = typeof value === 'string' ? [value] : [...value];
  if (
    urls.length === 0 ||
    urls.length > 8 ||
    urls.some(
      (url) =>
        typeof url !== 'string' ||
        url.length === 0 ||
        encoder.encode(url).byteLength > 2048 ||
        !/^turns?:[^\s]+$/u.test(url),
    )
  ) {
    invalid('invalid TURN URLs');
  }
  return urls;
}

function normalizeSecret(
  config: TurnConfig,
): string | Uint8Array {
  const secret = config.sharedSecret ?? config.secret;
  if (
    typeof secret !== 'string' &&
    !(secret instanceof Uint8Array)
  ) {
    invalid('TURN shared secret is required');
  }
  if (secret.length === 0 || secret.length > 512) {
    invalid('invalid TURN shared secret');
  }
  if (
    typeof secret === 'string' &&
    encoder.encode(secret).byteLength > 512
  ) {
    invalid('invalid TURN shared secret');
  }
  return secret;
}

function normalizeSubject(subject: string): string {
  if (
    typeof subject !== 'string' ||
    subject.length === 0 ||
    encoder.encode(subject).byteLength > 256 ||
    /[\u0000-\u001f\u007f:]/u.test(subject)
  ) {
    invalid('invalid TURN subject');
  }
  return subject;
}

/**
 * Issues a coturn REST API credential.
 *
 * Coturn's shared-secret mechanism uses a username containing the absolute
 * expiry in Unix seconds and an HMAC-SHA1 password over that exact username.
 * The lifetime is intentionally fixed for the MVP so callers cannot
 * accidentally mint a long-lived relay credential.
 */
export function issueTurnConfig(
  config: TurnConfig,
  subject: string,
  nowMs: number,
): RTCIceServer[] {
  if (!Number.isFinite(nowMs) || nowMs < 0) {
    invalid('invalid TURN clock');
  }
  const urls = normalizeUrls(config.urls);
  const sharedSecret = normalizeSecret(config);
  const normalizedSubject = normalizeSubject(subject);
  const expiry = Math.floor(nowMs / 1000) + TURN_CREDENTIAL_LIFETIME_SECONDS;
  const username = `${expiry}:${normalizedSubject}`;
  const credential = createHmac('sha1', sharedSecret)
    .update(username, 'utf8')
    .digest('base64');

  return [
    {
      urls,
      username,
      credential,
    },
  ];
}

const cloudflareCredentialEndpoint =
  'https://rtc.live.cloudflare.com/v1/turn/keys/';
const cloudflareResponseLimitBytes = 65_536;
const cloudflareRequestDeadlineMs = 3_000;
const cloudflareRelayUrls = [
  'turn:turn.cloudflare.com:3478?transport=udp',
  'turns:turn.cloudflare.com:443?transport=tcp',
] as const;
const cloudflareIssuanceError = 'Cloudflare TURN credential issuance failed';

export interface CloudflareTurnIssuerOptions {
  readonly keyId: string;
  /** The secret from the Cloudflare TURN key, not a general API token. */
  readonly keySecret: string;
  readonly fetch?: typeof globalThis.fetch;
}

function cancelReader(reader: ReadableStreamDefaultReader<Uint8Array>): void {
  void reader.cancel().catch(() => {});
}

async function readBoundedResponse(
  response: Response,
  onReader: (reader: ReadableStreamDefaultReader<Uint8Array>) => void,
): Promise<string> {
  const declaredLength = response.headers.get('content-length');
  if (declaredLength !== null && Number(declaredLength) > cloudflareResponseLimitBytes) {
    throw new Error();
  }
  if (!response.body) {
    throw new Error();
  }
  const reader = response.body.getReader();
  onReader(reader);
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cloudflareResponseLimitBytes) {
      cancelReader(reader);
      throw new Error();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

function parseCloudflareCredentials(payload: unknown): RTCIceServer[] {
  if (
    typeof payload !== 'object' ||
    payload === null ||
    !('iceServers' in payload) ||
    !Array.isArray(payload.iceServers) ||
    payload.iceServers.length === 0 ||
    payload.iceServers.length > 16
  ) {
    throw new Error();
  }
  let username: string | undefined;
  let credential: string | undefined;
  const urls = new Set<string>();
  for (const server of payload.iceServers) {
    if (typeof server !== 'object' || server === null || !('urls' in server)) {
      throw new Error();
    }
    const serverUrls = typeof server.urls === 'string' ? [server.urls] : server.urls;
    if (!Array.isArray(serverUrls) || serverUrls.length > 32) {
      throw new Error();
    }
    for (const url of serverUrls) {
      if (typeof url !== 'string' || url.length > 2048) throw new Error();
      if ((cloudflareRelayUrls as readonly string[]).includes(url)) urls.add(url);
    }
    if ('username' in server || 'credential' in server) {
      if (
        typeof server.username !== 'string' ||
        server.username.length === 0 ||
        server.username.length > 512 ||
        typeof server.credential !== 'string' ||
        server.credential.length === 0 ||
        server.credential.length > 512 ||
        username !== undefined ||
        credential !== undefined
      ) {
        throw new Error();
      }
      username = server.username;
      credential = server.credential;
    }
  }
  if (
    username === undefined ||
    credential === undefined ||
    !cloudflareRelayUrls.every((url) => urls.has(url))
  ) {
    throw new Error();
  }
  return [{ urls: [...cloudflareRelayUrls], username, credential }];
}

/**
 * Creates a server-only Cloudflare TURN credential issuer. The returned
 * function requests fixed 600-second credentials and exposes only validated
 * UDP/3478 and TLS/TCP/443 relay URLs.
 */
export function createCloudflareTurnIssuer(
  options: CloudflareTurnIssuerOptions,
): () => Promise<RTCIceServer[]> {
  if (
    typeof options.keyId !== 'string' ||
    options.keyId.length === 0 ||
    options.keyId.length > 256 ||
    typeof options.keySecret !== 'string' ||
    options.keySecret.length === 0 ||
    encoder.encode(options.keySecret).byteLength > 512
  ) {
    invalid('invalid Cloudflare TURN key configuration');
  }
  const fetcher = options.fetch ?? globalThis.fetch;
  return async () => {
    const controller = new AbortController();
    let activeReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => {
        controller.abort();
        if (activeReader) cancelReader(activeReader);
        reject(new Error());
      }, cloudflareRequestDeadlineMs);
    });
    try {
      const request = (async () => {
        const response = await fetcher(
          `${cloudflareCredentialEndpoint}${encodeURIComponent(options.keyId)}/credentials/generate-ice-servers`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${options.keySecret}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ ttl: TURN_CREDENTIAL_LIFETIME_SECONDS }),
            signal: controller.signal,
          },
        );
        if (response.status !== 201) throw new Error();
        const text = await readBoundedResponse(response, (reader) => {
          activeReader = reader;
        });
        return parseCloudflareCredentials(JSON.parse(text) as unknown);
      })();
      return await Promise.race([request, deadline]);
    } catch {
      throw new Error(cloudflareIssuanceError);
    } finally {
      clearTimeout(timeout);
      if (activeReader) cancelReader(activeReader);
    }
  };
}
