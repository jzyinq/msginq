import { maxRoomSize } from '@msginq/protocol';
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
    return {
      title: 'The room is full',
      message: `All ${maxRoomSize} seats are taken. Try again when someone leaves.`,
      retry: true,
    };
  }
  if (error === 'turn-unavailable') {
    return {
      title: 'Can’t connect right now',
      message: 'A service the room needs is unavailable. Try again in a moment.',
      retry: true,
    };
  }
  if (error === 'invite-unknown') {
    return {
      title: 'This link no longer works',
      message: 'The room has ended, or the host replaced the link. Ask them for a new one.',
      retry: false,
    };
  }
  if (error === 'invite-mismatch') {
    return {
      title: 'This link can’t be trusted',
      message: 'The server’s answer doesn’t match the link, so you weren’t connected. Ask the host for a new one.',
      retry: false,
    };
  }
  return {
    title: 'Couldn’t get in',
    message: 'The host may be offline. Try again, or ask for a new link.',
    retry: true,
  };
}
