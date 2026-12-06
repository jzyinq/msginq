import { validateOpeningMessage } from '@msginq/protocol';
import type { RoomState } from '../room/session';

export function entryFailure(state: RoomState, error?: string): { title: string; message: string; retry: boolean } {
  if (error === 'invite-used' || error === 'guest-key-used') {
    return { title: 'Invitation already used', message: 'This invite has already been used. Ask for a new invitation.', retry: false };
  }
  if (state === 'no-conversation') {
    return { title: 'No conversation', message: 'This conversation is no longer available.', retry: false };
  }
  if (state === 'full') {
    return { title: 'Conversation is full', message: 'Ask the creator to make room, then try again.', retry: true };
  }
  if (error === 'turn-unavailable') {
    return { title: 'Connection service unavailable', message: 'A required connection service is unavailable. Please try again later.', retry: true };
  }
  return { title: 'Unable to connect', message: 'The conversation could not be reached. Please try again.', retry: true };
}
export function openingMessageError(value: string): string {
  try {
    validateOpeningMessage(value);
    return '';
  } catch {
    return 'Opening message must be at most 8,192 UTF-8 bytes and contain no control characters except newlines.';
  }
}
