import { expect, it } from 'vitest';
import { entryFailure } from '../src/ui/entry-state';

it('offers a retry unless the room is gone', () => {
  expect(entryFailure('no-conversation')).toMatchObject({ title: 'This room is gone', retry: false });
  expect(entryFailure('full')).toMatchObject({ title: 'The room is full', retry: true });
  expect(entryFailure('error', 'turn-unavailable')).toMatchObject({ title: 'Can’t connect right now', retry: true });
  expect(entryFailure('error', 'invite-unknown')).toMatchObject({ title: 'This link no longer works', retry: false });
  expect(entryFailure('error', 'invite-mismatch')).toMatchObject({ title: 'This link can’t be trusted', retry: false });
  expect(entryFailure('ended')).toMatchObject({ title: 'Couldn’t get in', retry: true });
});
