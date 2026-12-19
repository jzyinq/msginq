import type { RoomDiagnostics, RoomPerson, RoomView } from '../room/session';

/** Says what is wrong with the room's connections, or nothing when all is well. */
export function connectionTrouble(view: RoomView | null): string {
  if (!view || !['waiting', 'connected', 'reconnecting'].includes(view.state)) return '';
  if (!view.serverOnline) return 'You’re offline. Reconnecting…';
  const apart = view.people.filter(
    (person) => person.memberId !== view.selfId && !person.left && person.presence !== 'online',
  );
  // Absent people are normal on phones, but only the host can let others in.
  const missing = apart.filter((person) => !person.away).map((person) => person.alias);
  if (missing.length) {
    const names = missing.length < 3 ? missing.join(' and ') : `${missing.length} people`;
    return `Connecting to ${names}. Messages will arrive once connected.`;
  }
  return apart.some((person) => person.role === 'creator')
    ? 'The host is away. You can keep chatting, but nobody new can join.'
    : '';
}

export function presenceLabel({ presence, away }: Pick<RoomPerson, 'presence' | 'away'>): string {
  return presence === 'online' ? '' : away ? 'away' : presence === 'pending' ? 'connecting…' : 'reconnecting…';
}

/** A plain-text report that is safe to share: no keys, addresses, or messages. */
export function formatDiagnostics(details: RoomDiagnostics): string {
  const people = details.people.map((person) =>
    [
      `${person.alias}: ${person.presence}`,
      `transport ${person.transport}`,
      person.relayed ? 'relayed' : 'no relay path',
      `attempt ${person.attempts}`,
      ...(person.lastHeardSeconds === undefined ? [] : [`heard ${person.lastHeardSeconds}s ago`]),
    ].join(', '),
  );
  const events = details.events.map(({ at, text }) => `${new Date(at).toTimeString().slice(0, 8)} ${text}`);
  return [
    `Room: ${details.state}`,
    `Server: ${details.server}`,
    `Messages waiting: ${details.waitingMessages}`,
    ...people,
    ...(events.length ? ['', ...events.reverse()] : []),
  ].join('\n');
}
