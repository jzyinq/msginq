const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

const publicJwkFields = new Set([
  'kty',
  'crv',
  'x',
  'y',
  'alg',
  'use',
  'key_ops',
  'ext',
]);

const inviteFields = ['roomId', 'creatorKey', 'inviteId', 'secret'] as const;
const maxInviteLength = 4096;
const maxIdentifierBytes = 256;

export interface Identity {
  readonly privateKey: CryptoKey;
  readonly publicKey: JsonWebKey;
  readonly keyId: string;
}

export interface Invite {
  readonly roomId: string;
  readonly creatorKey: JsonWebKey;
  readonly inviteId: string;
  readonly secret: Uint8Array;
}

export function getCrypto(): Crypto {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi) {
    throw new Error('Web Crypto is unavailable');
  }
  return cryptoApi;
}

export function encodeUtf8(value: string): Uint8Array {
  return textEncoder.encode(value);
}

export function decodeUtf8(value: Uint8Array): string {
  try {
    return textDecoder.decode(value);
  } catch {
    throw new TypeError('invalid UTF-8');
  }
}

export function encodeBase64Url(value: Uint8Array): string {
  let binary = '';
  for (const byte of value) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '');
}

export function decodeBase64Url(value: string): Uint8Array {
  if (
    typeof value !== 'string' ||
    !/^[A-Za-z0-9_-]*$/u.test(value) ||
    value.length % 4 === 1
  ) {
    throw new TypeError('invalid base64url');
  }

  const padded = value + '='.repeat((4 - (value.length % 4)) % 4);
  let binary: string;
  try {
    binary = atob(padded.replaceAll('-', '+').replaceAll('_', '/'));
  } catch {
    throw new TypeError('invalid base64url');
  }

  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  if (encodeBase64Url(bytes) !== value) {
    throw new TypeError('non-canonical base64url');
  }
  return bytes;
}

export function randomBytes(length: number): Uint8Array {
  if (!Number.isInteger(length) || length < 0 || length > 65536) {
    throw new RangeError('invalid random byte length');
  }
  const bytes = new Uint8Array(length);
  getCrypto().getRandomValues(bytes);
  return bytes;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function requireExactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
): void {
  const actual = Reflect.ownKeys(value);
  if (
    actual.length !== expected.length ||
    actual.some(
      (key) => typeof key !== 'string' || !expected.includes(key),
    )
  ) {
    throw new TypeError('unexpected object fields');
  }
}

function rejectDuplicateJsonKeys(text: string): void {
  let position = 0;

  const skipWhitespace = (): void => {
    while (/\s/u.test(text[position] ?? '')) {
      position += 1;
    }
  };

  const scanString = (): string => {
    const start = position;
    position += 1;
    while (position < text.length) {
      const character = text[position];
      if (character === '\\') {
        position += 2;
        if (text[position - 1] === 'u') {
          position += 4;
        }
        continue;
      }
      if (character === '"') {
        position += 1;
        return text.slice(start, position);
      }
      position += 1;
    }
    throw new TypeError('unterminated JSON string');
  };

  const scanValue = (): void => {
    skipWhitespace();
    const character = text[position];
    if (character === '"') {
      scanString();
      return;
    }
    if (character === '{') {
      position += 1;
      skipWhitespace();
      const keys = new Set<string>();
      if (text[position] === '}') {
        position += 1;
        return;
      }
      while (position < text.length) {
        skipWhitespace();
        if (text[position] !== '"') {
          throw new TypeError('invalid JSON object');
        }
        const key = JSON.parse(scanString()) as string;
        if (keys.has(key)) {
          throw new TypeError('duplicate JSON field');
        }
        keys.add(key);
        skipWhitespace();
        if (text[position] !== ':') {
          throw new TypeError('invalid JSON object');
        }
        position += 1;
        scanValue();
        skipWhitespace();
        if (text[position] === '}') {
          position += 1;
          return;
        }
        if (text[position] !== ',') {
          throw new TypeError('invalid JSON object');
        }
        position += 1;
      }
      throw new TypeError('unterminated JSON object');
    }
    if (character === '[') {
      position += 1;
      skipWhitespace();
      if (text[position] === ']') {
        position += 1;
        return;
      }
      while (position < text.length) {
        scanValue();
        skipWhitespace();
        if (text[position] === ']') {
          position += 1;
          return;
        }
        if (text[position] !== ',') {
          throw new TypeError('invalid JSON array');
        }
        position += 1;
      }
      throw new TypeError('unterminated JSON array');
    }

    while (
      position < text.length &&
      !/[\s,[\]{}]/u.test(text[position])
    ) {
      position += 1;
    }
  };

  scanValue();
  skipWhitespace();
  if (position !== text.length) {
    throw new TypeError('invalid JSON');
  }
}

export function parseJsonUtf8(value: Uint8Array): unknown {
  const text = decodeUtf8(value);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new TypeError('invalid JSON');
  }
  rejectDuplicateJsonKeys(text);
  return parsed;
}

function requireAllowedKeys(
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): void {
  const actual = Reflect.ownKeys(value);
  if (
    actual.some(
      (key) => typeof key !== 'string' || !allowed.has(key),
    )
  ) {
    throw new TypeError('unexpected object fields');
  }
}

export function requireIdentifier(value: unknown, field: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    encodeUtf8(value).byteLength > maxIdentifierBytes ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw new TypeError(`invalid ${field}`);
  }
  return value;
}

/** Validates the canonical base64url form of a 32-byte RFC 7638 thumbprint. */
export function requireKeyId(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new TypeError(`invalid ${field}`);
  }
  try {
    if (decodeBase64Url(value).byteLength !== 32) {
      throw new TypeError(`invalid ${field}`);
    }
  } catch {
    throw new TypeError(`invalid ${field}`);
  }
  return value;
}

export function requireText(
  value: unknown,
  field: string,
  maxBytes: number,
  allowControls = false,
): string {
  if (typeof value !== 'string' || encodeUtf8(value).byteLength > maxBytes) {
    throw new TypeError(`invalid ${field}`);
  }
  if (!allowControls && /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new TypeError(`invalid ${field}`);
  }
  return value;
}

export function validatePublicJwk(input: unknown): JsonWebKey {
  if (!isRecord(input)) {
    throw new TypeError('invalid public JWK');
  }

  requireAllowedKeys(input, publicJwkFields);

  if (
    input.kty !== 'EC' ||
    input.crv !== 'P-256' ||
    typeof input.x !== 'string' ||
    typeof input.y !== 'string'
  ) {
    throw new TypeError('invalid public JWK');
  }

  const x = decodeBase64Url(input.x);
  const y = decodeBase64Url(input.y);
  if (x.byteLength !== 32 || y.byteLength !== 32) {
    throw new TypeError('invalid P-256 public JWK');
  }

  if (input.alg !== undefined && input.alg !== 'ES256') {
    throw new TypeError('invalid public JWK algorithm');
  }
  if (input.use !== undefined && input.use !== 'sig') {
    throw new TypeError('invalid public JWK use');
  }
  if (
    input.key_ops !== undefined &&
    (!Array.isArray(input.key_ops) ||
      input.key_ops.length !== 1 ||
      input.key_ops[0] !== 'verify')
  ) {
    throw new TypeError('invalid public JWK operations');
  }
  if (input.ext !== undefined && input.ext !== true) {
    throw new TypeError('invalid public JWK extractability');
  }

  const publicKey: JsonWebKey = {
    kty: 'EC',
    crv: 'P-256',
    x: input.x,
    y: input.y,
  };
  if (input.alg !== undefined) publicKey.alg = input.alg;
  if (input.use !== undefined) publicKey.use = input.use;
  if (input.key_ops !== undefined) publicKey.key_ops = [...input.key_ops] as KeyUsage[];
  if (input.ext !== undefined) publicKey.ext = input.ext;
  return publicKey;
}

export async function keyId(key: JsonWebKey): Promise<string> {
  const publicKey = validatePublicJwk(key);
  const thumbprint = JSON.stringify({
    crv: publicKey.crv,
    kty: publicKey.kty,
    x: publicKey.x,
    y: publicKey.y,
  });
  const digest = await getCrypto().subtle.digest(
    'SHA-256',
    asBuffer(encodeUtf8(thumbprint)),
  );
  return encodeBase64Url(new Uint8Array(digest));
}

export async function validatePublicJwkPoint(key: JsonWebKey): Promise<void> {
  const publicKey = validatePublicJwk(key);
  try {
    await getCrypto().subtle.importKey(
      'jwk',
      publicKey,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
  } catch {
    throw new TypeError('invalid P-256 public key point');
  }
}

export async function createIdentity(): Promise<Identity> {
  const generated = await getCrypto().subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );
  if (!('privateKey' in generated) || !('publicKey' in generated)) {
    throw new Error('failed to create identity');
  }

  const publicKey = await getCrypto().subtle.exportKey('jwk', generated.publicKey);
  const validatedPublicKey = validatePublicJwk(publicKey);
  return {
    privateKey: generated.privateKey,
    publicKey: validatedPublicKey,
    keyId: await keyId(validatedPublicKey),
  };
}

/** Serializes an identity so that a tab can continue with it after a reload. */
export function exportIdentity(identity: Identity): Promise<JsonWebKey> {
  return getCrypto().subtle.exportKey('jwk', identity.privateKey);
}

export async function importIdentity(input: JsonWebKey): Promise<Identity> {
  const privateKey = await getCrypto().subtle.importKey(
    'jwk', input, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign'],
  );
  const publicKey = validatePublicJwk({ kty: input.kty, crv: input.crv, x: input.x, y: input.y });
  return { privateKey, publicKey, keyId: await keyId(publicKey) };
}

function validateInvite(input: unknown): {
  roomId: string;
  creatorKey: JsonWebKey;
  inviteId: string;
  secret: Uint8Array;
} {
  if (!isRecord(input)) {
    throw new TypeError('invalid invite');
  }
  requireExactKeys(input, inviteFields);

  const roomId = requireIdentifier(input.roomId, 'room ID');
  const inviteId = requireIdentifier(input.inviteId, 'invite ID');
  const creatorKey = validatePublicJwk(input.creatorKey);
  if (!(input.secret instanceof Uint8Array) || input.secret.byteLength !== 32) {
    throw new TypeError('invite secret must be 32 bytes');
  }

  return {
    roomId,
    creatorKey,
    inviteId,
    secret: new Uint8Array(input.secret),
  };
}

export function encodeInvite(invite: Invite): string {
  const validated = validateInvite(invite);
  const wire = {
    roomId: validated.roomId,
    creatorKey: validated.creatorKey,
    inviteId: validated.inviteId,
    secret: encodeBase64Url(validated.secret),
  };
  const fragment = `#v1.${encodeBase64Url(encodeUtf8(JSON.stringify(wire)))}`;
  if (fragment.length > maxInviteLength) {
    throw new RangeError('invite is too large');
  }
  return fragment;
}

/**
 * Creates unencoded invite material for a creator-owned room.
 *
 * This helper allocates only opaque invite material. The room owner remains
 * responsible for deciding when to issue it and for calling `encodeInvite`.
 */
export function createInvite(roomId: string, creatorKey: JsonWebKey): Invite {
  return validateInvite({
    roomId,
    creatorKey,
    inviteId: encodeBase64Url(randomBytes(16)),
    secret: randomBytes(32),
  });
}

/**
 * Decodes an invite fragment and validates its P-256 point through Web Crypto.
 */
export async function decodeInvite(fragment: string): Promise<Invite | null> {
  try {
    if (
      typeof fragment !== 'string' ||
      fragment.length > maxInviteLength ||
      !/^#v1\.[A-Za-z0-9_-]+$/u.test(fragment)
    ) {
      return null;
    }

    const encoded = fragment.slice('#v1.'.length);
    const payload = parseJsonUtf8(decodeBase64Url(encoded));
    if (!isRecord(payload)) {
      return null;
    }
    requireExactKeys(payload, inviteFields);

    const secretText = payload.secret;
    if (typeof secretText !== 'string') {
      return null;
    }
    const secret = decodeBase64Url(secretText);
    if (secret.byteLength !== 32) {
      return null;
    }
    const invite = validateInvite({
      roomId: payload.roomId,
      creatorKey: payload.creatorKey,
      inviteId: payload.inviteId,
      secret,
    });
    await validatePublicJwkPoint(invite.creatorKey);
    return invite;
  } catch {
    return null;
  }
}

export function asBuffer(value: Uint8Array): ArrayBuffer {
  return value.slice().buffer as ArrayBuffer;
}
