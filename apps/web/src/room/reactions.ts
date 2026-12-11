import { maxReactionKinds, maxRoomReactions, type ReactionFrame, type ReactionMessageFrame } from '@msginq/protocol';

export interface SignedReaction {
  readonly frame: ReactionFrame;
  readonly token: string;
  readonly author?: ReactionMessageFrame['author'];
}

/** One emoji on a message and who reacted with it, earliest first. */
export interface MessageReaction {
  readonly emoji: string;
  readonly memberIds: readonly string[];
}

export type ReactionProblem = 'message-full' | 'room-full';

/** Reactions and take-backs kept, so that a late copy cannot undo a newer change. */
const maxStoredStates = 4 * maxRoomReactions;

export interface Reactions {
  /** Why turning this reaction on would break a limit, if it would. */
  problem(frame: ReactionFrame): ReactionProblem | undefined;
  /** Keeps the reaction if it is the newest for its person and emoji. Returns whether what people see changed. */
  apply(reaction: SignedReaction): boolean;
  latest(messageId: string, memberId: string, emoji: string): ReactionFrame | undefined;
  forMessage(messageId: string): readonly MessageReaction[];
  all(): readonly SignedReaction[];
}

const keyOf = (messageId: string, memberId: string, emoji: string): string =>
  `${messageId}\u0000${memberId}\u0000${emoji}`;

/** The same order on every tab: the later time wins, and a take-back wins a tie. */
const supersedes = (next: ReactionFrame, previous: ReactionFrame): boolean =>
  next.at > previous.at || (next.at === previous.at && !next.on && previous.on);

export function createReactions(): Reactions {
  const states = new Map<string, SignedReaction>();
  let onCount = 0;

  const kindsOn = (messageId: string): Set<string> => {
    const kinds = new Set<string>();
    for (const { frame } of states.values()) {
      if (frame.on && frame.messageId === messageId) kinds.add(frame.emoji);
    }
    return kinds;
  };

  const latest = (messageId: string, memberId: string, emoji: string): ReactionFrame | undefined =>
    states.get(keyOf(messageId, memberId, emoji))?.frame;

  const problem = (frame: ReactionFrame): ReactionProblem | undefined => {
    if (!frame.on || latest(frame.messageId, frame.reactorMemberId, frame.emoji)?.on) return undefined;
    const kinds = kindsOn(frame.messageId);
    if (!kinds.has(frame.emoji) && kinds.size >= maxReactionKinds) return 'message-full';
    if (onCount >= maxRoomReactions) return 'room-full';
    return undefined;
  };

  return {
    problem,
    latest,
    apply(reaction) {
      const { frame } = reaction;
      const key = keyOf(frame.messageId, frame.reactorMemberId, frame.emoji);
      const previous = states.get(key)?.frame;
      if (previous ? !supersedes(frame, previous) : states.size >= maxStoredStates) return false;
      if (problem(frame)) return false;
      states.set(key, reaction);
      onCount += Number(frame.on) - Number(previous?.on ?? false);
      return (previous?.on ?? false) !== frame.on;
    },
    forMessage(messageId) {
      const byEmoji = new Map<string, ReactionFrame[]>();
      for (const { frame } of states.values()) {
        if (!frame.on || frame.messageId !== messageId) continue;
        byEmoji.set(frame.emoji, [...(byEmoji.get(frame.emoji) ?? []), frame]);
      }
      const earliest = (frames: readonly ReactionFrame[]): number => Math.min(...frames.map(({ at }) => at));
      return [...byEmoji.entries()]
        .sort(([a, first], [b, second]) => earliest(first) - earliest(second) || (a < b ? -1 : a > b ? 1 : 0))
        .map(([emoji, frames]) => ({
          emoji,
          memberIds: [...frames].sort((a, b) => a.at - b.at).map(({ reactorMemberId }) => reactorMemberId),
        }));
    },
    all: () => [...states.values()],
  };
}
