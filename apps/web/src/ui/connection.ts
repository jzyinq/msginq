import type { RoomDiagnostics, RoomView } from '../room/session';

/** Says what is wrong with the room's connections, or nothing when all is well. */
export function connectionTrouble(view: RoomView | null): string {
  if (!view || !['waiting', 'connected', 'reconnecting'].includes(view.state)) return '';
  if (view.role === 'guest' && view.state === 'reconnecting') return 'Reconnecting to the host…';
  if (!view.serverOnline) return 'Server connection lost. Reconnecting…';
  const missing = view.people
    .filter((person) => person.memberId !== view.selfId && !person.left && person.presence !== 'online')
    .map((person) => person.alias);
  if (!missing.length) return '';
  const names = missing.length < 3 ? missing.join(' and ') : `${missing.length} people`;
  return `Connecting to ${names}. Messages will arrive once connected.`;
}

export function presenceLabel(presence: 'online' | 'offline' | 'pending'): string {
  return presence === 'online' ? '' : presence === 'pending' ? 'connecting…' : 'reconnecting…';
}

/** A plain-text report that is safe to share: no keys, addresses, or messages. */
export function formatDiagnostics(details: RoomDiagnostics): string {
  const people = details.people.map((person) => [
    `${person.alias}: ${person.presence}`,
    `transport ${person.transport}`,
    person.relayed ? 'relayed' : 'no relay path',
    `attempt ${person.attempts}`,
    ...(person.lastHeardSeconds === undefined ? [] : [`heard ${person.lastHeardSeconds}s ago`]),
  ].join(', '));
  const events = details.events.map(({ at, text }) => `${new Date(at).toTimeString().slice(0, 8)} ${text}`);
  return [
    `Room: ${details.state}`,
    `Server: ${details.server}`,
    `Messages waiting: ${details.waitingMessages}`,
    ...people,
    ...(events.length ? ['', ...events.reverse()] : []),
  ].join('\n');
}
