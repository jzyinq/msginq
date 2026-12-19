import { randomBytes } from 'node:crypto';

/**
 * Pasted images, kept in memory until their room ends. They are not
 * encrypted: anyone with an image's link can open it while the room lasts.
 */

export interface ImageStoreOptions {
  readonly now?: () => number;
  readonly maxImageBytes?: number;
  readonly maxRoomBytes?: number;
  readonly maxTotalBytes?: number;
  readonly ticketLifetimeMs?: number;
}

export interface StoredImage {
  readonly roomId: string;
  readonly bytes: Buffer;
  readonly mime: ImageType;
}

export type ImageType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

export type TicketResult =
  | { readonly ok: true; readonly ticket: string }
  | { readonly ok: false; readonly error: 'image-room-full' | 'image-storage-full' };

export type PutResult =
  | { readonly ok: true; readonly id: string }
  | {
      readonly ok: false;
      readonly error: 'ticket-invalid' | 'image-too-large' | 'image-type' | 'image-room-full' | 'image-storage-full';
    };

export const defaultMaxImageBytes = 4 * 1024 * 1024;
// Small enough that a few busy rooms cannot use up the shared total.
export const defaultMaxRoomImageBytes = 100 * 1024 * 1024;
// Fits under the container's memory limit in deploy/compose.yml, with room for
// the rest of signaling. Lower both on a server with less than about 1.3 GB of RAM.
export const defaultMaxTotalImageBytes = 700 * 1024 * 1024;
const defaultTicketLifetimeMs = 60_000;
const maxTicketsPerRoom = 16;

/** IDs and tickets: 128 random bits, base64url. */
export const imageIdPattern = /^[A-Za-z0-9_-]{22}$/u;

function randomId(): string {
  return randomBytes(16).toString('base64url');
}

/** Recognizes an image by its first bytes, never by what the client claims. */
export function sniffImage(bytes: Uint8Array): ImageType | null {
  const starts = (...signature: number[]): boolean => signature.every((byte, index) => bytes[index] === byte);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (starts(0x47, 0x49, 0x46, 0x38) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61)
    return 'image/gif';
  if (
    starts(0x52, 0x49, 0x46, 0x46) &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

interface Ticket {
  readonly roomId: string;
  readonly expiresAt: number;
}

export class ImageStore {
  public readonly maxImageBytes: number;
  private readonly maxRoomBytes: number;
  private readonly maxTotalBytes: number;
  private readonly ticketLifetime: number;
  private readonly now: () => number;
  private readonly images = new Map<string, StoredImage>();
  private readonly tickets = new Map<string, Ticket>();
  private readonly roomBytes = new Map<string, number>();
  private totalBytes = 0;

  public constructor(options: ImageStoreOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.maxImageBytes = options.maxImageBytes ?? defaultMaxImageBytes;
    this.maxRoomBytes = options.maxRoomBytes ?? defaultMaxRoomImageBytes;
    this.maxTotalBytes = options.maxTotalBytes ?? defaultMaxTotalImageBytes;
    this.ticketLifetime = options.ticketLifetimeMs ?? defaultTicketLifetimeMs;
  }

  /** A single-use permission to upload one image to a room. */
  public issueTicket(roomId: string): TicketResult {
    this.sweep();
    if ((this.roomBytes.get(roomId) ?? 0) >= this.maxRoomBytes) return { ok: false, error: 'image-room-full' };
    if (this.totalBytes >= this.maxTotalBytes) return { ok: false, error: 'image-storage-full' };
    const open = [...this.tickets.entries()].filter(([, ticket]) => ticket.roomId === roomId);
    // Too many unused tickets: the oldest one stops working.
    if (open.length >= maxTicketsPerRoom) this.tickets.delete(open[0][0]);
    const ticket = randomId();
    this.tickets.set(ticket, { roomId, expiresAt: this.now() + this.ticketLifetime });
    return { ok: true, ticket };
  }

  /** Whether a ticket is still usable, checked before reading an upload. */
  public ticketIsValid(ticket: string): boolean {
    const found = this.tickets.get(ticket);
    return !!found && found.expiresAt > this.now();
  }

  /** Uses up the ticket and stores the image, if it still fits. */
  public put(ticket: string, bytes: Buffer): PutResult {
    const found = this.tickets.get(ticket);
    if (!found || found.expiresAt <= this.now()) return { ok: false, error: 'ticket-invalid' };
    this.tickets.delete(ticket);
    if (bytes.byteLength > this.maxImageBytes) return { ok: false, error: 'image-too-large' };
    const mime = sniffImage(bytes);
    if (!mime) return { ok: false, error: 'image-type' };
    const used = this.roomBytes.get(found.roomId) ?? 0;
    if (used + bytes.byteLength > this.maxRoomBytes) return { ok: false, error: 'image-room-full' };
    if (this.totalBytes + bytes.byteLength > this.maxTotalBytes) return { ok: false, error: 'image-storage-full' };
    let id = randomId();
    while (this.images.has(id)) id = randomId();
    this.images.set(id, { roomId: found.roomId, bytes, mime });
    this.roomBytes.set(found.roomId, used + bytes.byteLength);
    this.totalBytes += bytes.byteLength;
    return { ok: true, id };
  }

  public get(id: string): StoredImage | undefined {
    return imageIdPattern.test(id) ? this.images.get(id) : undefined;
  }

  /** Forgets a room's images and tickets, when the room ends. */
  public deleteRoom(roomId: string): void {
    for (const [id, image] of this.images) {
      if (image.roomId !== roomId) continue;
      this.images.delete(id);
      this.totalBytes -= image.bytes.byteLength;
    }
    for (const [ticket, found] of this.tickets) if (found.roomId === roomId) this.tickets.delete(ticket);
    this.roomBytes.delete(roomId);
  }

  public usage(): { readonly images: number; readonly bytes: number } {
    return { images: this.images.size, bytes: this.totalBytes };
  }

  private sweep(): void {
    const now = this.now();
    for (const [ticket, found] of this.tickets) if (found.expiresAt <= now) this.tickets.delete(ticket);
  }
}
