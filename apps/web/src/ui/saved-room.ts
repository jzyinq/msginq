import type { SavedRoom } from '../room/session';

const storageKey = 'room';

interface StoredRoom {
  readonly room: SavedRoom;
  /** The invite fragment a guest joined with. Empty for the creator. */
  readonly hash: string;
}

/** Session storage belongs to one tab and is gone when the tab is closed for good. */
export function saveRoom(room: SavedRoom | null, hash: string): void {
  try {
    if (room) sessionStorage.setItem(storageKey, JSON.stringify({ room, hash } satisfies StoredRoom));
    else sessionStorage.removeItem(storageKey);
  } catch {
    // Without storage, a refresh starts over.
  }
}

export function loadRoom(): StoredRoom | null {
  try {
    const stored = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null') as StoredRoom | null;
    return stored?.room?.v === 1 ? stored : null;
  } catch {
    return null;
  }
}

let release: (() => void) | undefined;

/**
 * Duplicating a tab copies its storage, and two tabs cannot be the same person.
 * Resolves to false when another tab is already using the room.
 */
export async function claimRoom(room: SavedRoom): Promise<boolean> {
  release?.();
  release = undefined;
  if (!navigator.locks) return true;
  const request = (options: LockOptions) =>
    new Promise<boolean>((resolve) => {
      navigator.locks
        .request(`room-${room.key.x}`, options, (lock) => {
          resolve(lock !== null);
          return lock
            ? new Promise<void>((done) => {
                release = done;
              })
            : undefined;
        })
        .catch(() => resolve(false));
    });
  // The page being replaced by a refresh can hold the lock a little longer.
  return request({ signal: AbortSignal.timeout(1_500) });
}
