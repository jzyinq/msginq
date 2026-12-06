import { describe, expect, it } from 'vitest';
import { entryFailure, openingMessageError } from '../src/ui/entry-state';

describe('entry failure messages', () => {
  it('explains invalid opening text while allowing a corrected multiline draft', () => {
    expect(openingMessageError('bad\r')).toMatch(/8,192|8192/);
    expect(openingMessageError('é'.repeat(4096) + 'x')).toMatch(/8,192|8192/);
    expect(openingMessageError('hello\nworld')).toBe('');
  });
  it('treats both consumed invitation errors as used without retry', () => {
    for (const error of ['invite-used', 'guest-key-used']) {
      expect(entryFailure('error', error)).toEqual({ title: 'Invitation already used', message: 'This invite has already been used. Ask for a new invitation.', retry: false });
    }
  });
  it('distinguishes missing conversations, full rooms, and unavailable TURN', () => {
    expect(entryFailure('no-conversation')).toMatchObject({ title: 'No conversation', retry: false });
    expect(entryFailure('full')).toMatchObject({ title: 'Conversation is full', retry: true });
    expect(entryFailure('error', 'turn-unavailable')).toMatchObject({ title: 'Connection service unavailable', retry: true });
  });
  it('does not expose unknown protocol or transport errors', () => {
    expect(entryFailure('error', 'secret-protocol-detail')).toEqual({ title: 'Unable to connect', message: 'The conversation could not be reached. Please try again.', retry: true });
  });
});
