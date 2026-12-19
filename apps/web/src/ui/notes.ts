import type { RoomView } from '../room/session';

export interface PresenceNote {
  readonly id: string;
  readonly memberId: string;
  /** Joins and leaves show the person's current name; a rename keeps both. */
  readonly kind: 'joined' | 'left' | 'renamed';
  readonly text: string;
  /** The message this note follows, if any. */
  readonly after?: string;
}

// A new guest learns about people already in the room over the first moments.
const settlingMs = 3_000;

/** Turns changes in who is present, or what they are called, into lines. */
export function createPresenceNotes(
  restored = false,
  now: () => number = Date.now,
): (view: RoomView) => readonly PresenceNote[] {
  const present = new Map<string, boolean>();
  const names = new Map<string, string>();
  let notes: readonly PresenceNote[] = [];
  let enteredAt: number | undefined;
  return (view) => {
    if (!['waiting', 'connected', 'reconnecting'].includes(view.state)) return notes;
    enteredAt ??= now();
    const settling = (restored || view.role === 'guest') && now() - enteredAt < settlingMs;
    for (const person of view.people) {
      if (person.memberId === view.selfId) continue;
      const formerName = names.get(person.memberId);
      names.set(person.memberId, person.alias);
      if (formerName !== undefined && formerName !== person.alias && !person.left && !settling) {
        notes = [
          ...notes,
          {
            id: `note-${notes.length}`,
            memberId: person.memberId,
            kind: 'renamed',
            text: `${formerName} is now ${person.alias}`,
            after: view.transcript.at(-1)?.id,
          },
        ];
      }
      const before = present.get(person.memberId);
      if (before === undefined && person.left) continue;
      if (before === !person.left) continue;
      present.set(person.memberId, !person.left);
      if (before === undefined && settling) continue;
      notes = [
        ...notes,
        {
          id: `note-${notes.length}`,
          memberId: person.memberId,
          kind: person.left ? 'left' : 'joined',
          text: `${person.alias} ${person.left ? 'left' : 'joined'}`,
          after: view.transcript.at(-1)?.id,
        },
      ];
    }
    return notes;
  };
}
