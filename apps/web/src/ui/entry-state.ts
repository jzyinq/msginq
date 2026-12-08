import type { RoomState } from '../room/session';

export interface EntryFailure {
  readonly title: string;
  readonly message: string;
  readonly retry: boolean;
}

/** Explains why an invite did not lead into a room. */
export function entryFailure(state: RoomState, error?: string): EntryFailure {
  if (state === 'no-conversation') {
    return { title: 'This room is gone', message: 'It has ended, and nothing in it was kept.', retry: false };
  }
  if (state === 'full') {
    return { title: 'The room is full', message: 'Six people are already inside. Try again when someone leaves.', retry: true };
  }
  if (error === 'turn-unavailable') {
    return { title: 'Can’t connect right now', message: 'A service the room needs is unavailable. Try again in a moment.', retry: true };
  }
  return {
    title: 'Couldn’t get in',
    message: 'The host may be offline, or this link may have been replaced. Try again, or ask for the current link.',
    retry: true,
  };
}
