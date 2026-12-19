import { describe, expect, it } from 'vitest';

import { maxReactionKinds, maxRoomReactions, reactionEmoji, type ReactionFrame } from '@msginq/protocol';
import { createReactions } from '../src/room/reactions';
import { formatReactionProblem, formatReactors, quickReactions, searchEmoji } from '../src/ui/reaction-presentation';

const reaction = (changes: Partial<ReactionFrame>) => ({
  frame: {
    v: 1,
    type: 'reaction',
    roomId: 'r',
    messageId: 'm',
    reactorMemberId: 'a',
    emoji: '👍',
    on: true,
    at: 1,
    ...changes,
  } as ReactionFrame,
  token: 'token',
});

describe('reactions', () => {
  it('keeps the newest state per person and emoji, whatever order copies arrive in', () => {
    const reactions = createReactions();
    expect(reactions.apply(reaction({ at: 3, on: false }))).toBe(false);
    expect(reactions.apply(reaction({ at: 2 }))).toBe(false);
    expect(reactions.forMessage('m')).toEqual([]);
    expect(reactions.apply(reaction({ at: 4 }))).toBe(true);
    expect(reactions.apply(reaction({ at: 4 }))).toBe(false);
    // A take-back wins a tie, on every tab alike.
    expect(reactions.apply(reaction({ at: 4, on: false }))).toBe(true);
    expect(reactions.apply(reaction({ at: 4 }))).toBe(false);
    expect(reactions.latest('m', 'a', '👍')).toMatchObject({ on: false, at: 4 });
  });

  it('groups by emoji in the order they were first used, people in the order they reacted', () => {
    const reactions = createReactions();
    reactions.apply(reaction({ reactorMemberId: 'b', emoji: '🎉', at: 5 }));
    reactions.apply(reaction({ reactorMemberId: 'c', at: 9 }));
    reactions.apply(reaction({ reactorMemberId: 'a', at: 2 }));
    reactions.apply(reaction({ reactorMemberId: 'a', emoji: '🎉', at: 7 }));
    reactions.apply(reaction({ messageId: 'other', at: 1 }));
    expect(reactions.forMessage('m')).toEqual([
      { emoji: '👍', memberIds: ['a', 'c'] },
      { emoji: '🎉', memberIds: ['b', 'a'] },
    ]);
  });

  it(`allows ${maxReactionKinds} different emoji per message, and more people on each`, () => {
    const reactions = createReactions();
    const emoji = reactionEmoji.map(([glyph]) => glyph);
    for (const glyph of emoji.slice(0, maxReactionKinds))
      expect(reactions.apply(reaction({ emoji: glyph }))).toBe(true);
    const extra = reaction({ emoji: emoji[maxReactionKinds] });
    expect(reactions.problem(extra.frame)).toBe('message-full');
    expect(reactions.apply(extra)).toBe(false);
    expect(reactions.apply(reaction({ reactorMemberId: 'b', emoji: emoji[0] }))).toBe(true);
    // Taking one back makes room.
    reactions.apply(reaction({ emoji: emoji[1], on: false, at: 2 }));
    expect(reactions.apply(extra)).toBe(true);
  });

  it(`holds ${maxRoomReactions} reactions in a room, counting only those that are on`, () => {
    const reactions = createReactions();
    for (let index = 0; index < maxRoomReactions; index += 1) {
      expect(reactions.apply(reaction({ messageId: `m${index}` }))).toBe(true);
    }
    expect(reactions.problem(reaction({ messageId: 'last' }).frame)).toBe('room-full');
    expect(reactions.apply(reaction({ messageId: 'last' }))).toBe(false);
    expect(reactions.apply(reaction({ messageId: 'm0', on: false, at: 2 }))).toBe(true);
    expect(reactions.apply(reaction({ messageId: 'last' }))).toBe(true);
  });
});

describe('reaction presentation', () => {
  it('names who reacted, the reader as you, as names stand now', () => {
    const names = new Map([
      ['a', 'Ola'],
      ['b', 'Ania'],
    ]);
    const nameOf = (id: string) => names.get(id) ?? 'Someone';
    expect(formatReactors(['a'], 'me', nameOf)).toBe('Ola');
    expect(formatReactors(['me'], 'me', nameOf)).toBe('You');
    expect(formatReactors(['me', 'a'], 'me', nameOf)).toBe('You and Ola');
    expect(formatReactors(['a', 'b', 'me'], 'me', nameOf)).toBe('Ola, Ania and you');
    names.set('a', 'Olka');
    expect(formatReactors(['a', 'x'], 'me', nameOf)).toBe('Olka and Someone');
  });

  it('finds emoji by the start of any word of their name or keywords', () => {
    expect(quickReactions).toEqual(['👍', '❤️', '😂', '😮', '🎉', '👀']);
    expect(searchEmoji('').length).toBe(reactionEmoji.length);
    expect(searchEmoji('PAR').map(({ emoji }) => emoji)).toEqual(['🎉', '🥳', '🎈']);
    expect(searchEmoji('thumbs d').map(({ name }) => name)).toEqual(['thumbs down']);
    expect(searchEmoji('+1').map(({ emoji }) => emoji)).toEqual(['👍', '➕']);
    expect(searchEmoji('🎉').map(({ emoji }) => emoji)).toEqual(['🎉']);
    expect(searchEmoji('zzzzz')).toEqual([]);
  });

  it('says which limit stopped a reaction', () => {
    expect(formatReactionProblem('message-full')).toBe(
      'This message has 10 different reactions, the most it can have. Add yours to one of them.',
    );
    expect(formatReactionProblem('room-full')).toBe(
      'This room has 256 reactions, the most it can hold. Take one back to add another.',
    );
  });
});
