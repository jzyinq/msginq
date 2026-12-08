import type { RoomView } from '../room/session';

export interface PresenceNote {
  readonly id: string;
  readonly text: string;
  /** The message this note follows, if any. */
  readonly after?: string;
}

// A new guest learns about people already in the room over the first moments.
const settlingMs = 3_000;

/** Turns changes in who is present into "joined" and "left" lines. */
export function createPresenceNotes(restored = false, now: () => number = Date.now): (view: RoomView) => readonly PresenceNote[] {
  const present = new Map<string, boolean>();
  let notes: readonly PresenceNote[] = [];
  let enteredAt: number | undefined;
  return (view) => {
    if (!['waiting', 'connected', 'reconnecting'].includes(view.state)) return notes;
    enteredAt ??= now();
    const settling = (restored || view.role === 'guest') && now() - enteredAt < settlingMs;
    for (const person of view.people) {
      if (person.memberId === view.selfId) continue;
      const before = present.get(person.memberId);
      if (before === undefined && person.left) continue;
      if (before === !person.left) continue;
      present.set(person.memberId, !person.left);
      if (before === undefined && settling) continue;
      notes = [...notes, {
        id: `note-${notes.length}`,
        text: `${person.alias} ${person.left ? 'left' : 'joined'}`,
        after: view.transcript.at(-1)?.id,
      }];
    }
    return notes;
  };
}
