import { maxReactionKinds, maxRoomReactions, reactionEmoji } from '@msginq/protocol';
import type { ReactionProblem } from '../room/reactions';

/** The reactions offered on every message, before the picker. */
export const quickReactions: readonly string[] = reactionEmoji.slice(0, 6).map(([emoji]) => emoji);

/**
 * Who reacted, for the label on a reaction: "Ola, Ania and you". Names are
 * looked up when shown, so a rename shows at once.
 */
export function formatReactors(
  memberIds: readonly string[],
  selfId: string | undefined,
  nameOf: (memberId: string) => string,
): string {
  const names = memberIds.map((memberId, index) =>
    memberId === selfId ? (index === 0 ? 'You' : 'you') : nameOf(memberId),
  );
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

export interface EmojiChoice {
  readonly emoji: string;
  readonly name: string;
}

/** Emoji whose name or keywords start with every word typed, in the picker's order. */
export function searchEmoji(query: string): readonly EmojiChoice[] {
  const terms = query.toLowerCase().split(/\s+/u).filter(Boolean);
  return reactionEmoji
    .filter(([emoji, name, keywords]) => {
      const words = `${name} ${keywords}`.toLowerCase().split(/[\s-]+/u);
      return terms.every((term) => term === emoji || words.some((word) => word.startsWith(term)));
    })
    .map(([emoji, name]) => ({ emoji, name }));
}

export function formatReactionProblem(problem: ReactionProblem): string {
  return problem === 'message-full'
    ? `This message has ${maxReactionKinds} different reactions, the most it can have. Add yours to one of them.`
    : `This room has ${maxRoomReactions} reactions, the most it can hold. Take one back to add another.`;
}
