import { createHmac } from 'node:crypto';

const credentialLifetimeSeconds = 10 * 60;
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
  const expiry = Math.floor(nowMs / 1000) + credentialLifetimeSeconds;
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

export const TURN_CREDENTIAL_LIFETIME_SECONDS = credentialLifetimeSeconds;
