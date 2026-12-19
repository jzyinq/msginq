import { expect, it } from 'vitest';
import type { RoomView } from '../src/room/session';
import { connectionTrouble, formatDiagnostics } from '../src/ui/connection';

const view = (changes: object) =>
  ({
    state: 'connected',
    role: 'guest',
    selfId: 'me',
    serverOnline: true,
    people: [{ memberId: 'me', alias: 'Fern', presence: 'pending', left: false }],
    ...changes,
  }) as unknown as RoomView;
const person = (alias: string, presence: string, left = false) => ({ memberId: alias, alias, presence, left });

it('names the most important connection problem', () => {
  expect(connectionTrouble(null)).toBe('');
  expect(connectionTrouble(view({}))).toBe('');
  expect(connectionTrouble(view({ people: [person('Moss', 'online'), person('Wren', 'offline', true)] }))).toBe('');
  expect(connectionTrouble(view({ people: [person('Moss', 'pending'), person('Wren', 'offline')] }))).toBe(
    'Connecting to Moss and Wren. Messages will arrive once connected.',
  );
  expect(connectionTrouble(view({ serverOnline: false }))).toContain('offline');
  const away = { away: true, presence: 'offline', left: false };
  expect(connectionTrouble(view({ people: [{ ...away, memberId: 'a', alias: 'Moss', role: 'guest' }] }))).toBe('');
  expect(connectionTrouble(view({ people: [{ ...away, memberId: 'h', alias: 'Host', role: 'creator' }] }))).toContain(
    'The host is away.',
  );
});

it('writes a readable report', () => {
  expect(
    formatDiagnostics({
      state: 'connected',
      server: 'connected',
      waitingMessages: 2,
      events: [],
      people: [{ alias: 'Moss', presence: 'offline', transport: 'failed', relayed: false, attempts: 3 }],
    }),
  ).toBe(
    'Room: connected\nServer: connected\nMessages waiting: 2\nMoss: offline, transport failed, no relay path, attempt 3',
  );
});
