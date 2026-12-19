import { expect, it } from 'vitest';
import type { RoomView } from '../src/room/session';
import { createPresenceNotes } from '../src/ui/notes';

const view = (role: 'creator' | 'guest', people: [string, boolean][], message?: string) =>
  ({
    state: 'connected',
    role,
    selfId: 'me',
    people: [['me', false] as [string, boolean], ...people].map(([memberId, left]) => ({
      memberId,
      alias: memberId,
      left,
    })),
    transcript: message ? [{ id: message }] : [],
  }) as unknown as RoomView;

it('notes who joins and leaves, after the message they followed', () => {
  const update = createPresenceNotes(false, () => 0);
  expect(update(view('creator', []))).toEqual([]);
  update(view('creator', [['Moss', false]], 'm1'));
  update(view('creator', [['Moss', false]], 'm2'));
  expect(update(view('creator', [['Moss', true]], 'm2'))).toMatchObject([
    { text: 'Moss joined', after: 'm1' },
    { text: 'Moss left', after: 'm2' },
  ]);
});

it('does not announce people a new guest finds in the room', () => {
  let now = 0;
  const update = createPresenceNotes(false, () => now);
  update(view('guest', [['Host', false]]));
  expect(
    update(
      view('guest', [
        ['Host', false],
        ['Moss', false],
        ['Fern', true],
      ]),
    ),
  ).toEqual([]);
  now = 5_000;
  expect(
    update(
      view('guest', [
        ['Host', false],
        ['Moss', false],
        ['Wren', false],
      ]),
    ),
  ).toMatchObject([{ text: 'Wren joined' }]);
});

it('keeps join lines tied to the person and notes a rename once', () => {
  const update = createPresenceNotes(false, () => 0);
  const named = (alias: string) =>
    ({
      ...view('creator', [['moss', false]], 'm1'),
      people: [
        { memberId: 'me', alias: 'You', left: false },
        { memberId: 'moss', alias, left: false },
      ],
    }) as unknown as RoomView;
  update(view('creator', []));
  update(named('Moss'));
  update(named('Ana'));
  expect(update(named('Ana'))).toMatchObject([
    { memberId: 'moss', kind: 'joined' },
    { memberId: 'moss', kind: 'renamed', text: 'Moss is now Ana', after: 'm1' },
  ]);
});
