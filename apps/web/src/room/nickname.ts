import { validateNickname } from '@msginq/protocol';

/** Labels the app shows by itself, which nobody may take as a name. */
export const reservedNames = ['You', 'Host', 'Guest', 'Someone'] as const;

/** Names that read alike compare equal: "ANA", "ana" and "Ａｎａ" are one name. */
export function nicknameKey(name: string): string {
  return name.normalize('NFKC').toLowerCase();
}

export type NicknameProblem = 'invalid' | 'reserved' | 'taken';

/**
 * Why a name cannot be used, or undefined if it can. Taken names are everyone
 * else's, current and default, so a name never points at two people.
 */
export function nicknameProblem(input: string, taken: Iterable<string>): NicknameProblem | undefined {
  let nickname: string;
  try {
    nickname = validateNickname(input);
  } catch {
    return 'invalid';
  }
  const key = nicknameKey(nickname);
  if (reservedNames.some((name) => nicknameKey(name) === key)) return 'reserved';
  for (const name of taken) if (nicknameKey(name) === key) return 'taken';
  return undefined;
}

/** What each problem means to the person typing the name. */
export const nicknameRefusals: Record<NicknameProblem, string> = {
  invalid: 'Use 1 to 24 characters.',
  reserved: 'The app uses that name. Pick another.',
  taken: 'Someone in this room is or was called that.',
};

/** Names given to people who have not chosen one. */
export const defaultNames = [
  'Juniper',
  'Moss',
  'Cedar',
  'Coral',
  'Fern',
  'Amber',
  'Wren',
  'Hazel',
  'Reed',
  'Sage',
  'Flint',
  'Clover',
  'Heron',
  'Maple',
  'Pebble',
  'Thistle',
  'Aspen',
  'Finch',
  'Olive',
  'Willow',
  'Birch',
  'Lark',
  'Poppy',
  'Rowan',
  'Linden',
  'Sorrel',
  'Ivy',
  'Bramble',
  'Briar',
  'Cypress',
  'Laurel',
  'Iris',
  'Jasper',
  'Garnet',
  'Robin',
  'Swift',
  'Dune',
  'River',
  'Brook',
  'Ember',
  'Frost',
  'Indigo',
  'Saffron',
  'Tansy',
  'Yarrow',
  'Alder',
  'Kestrel',
  'Plover',
] as const;

/**
 * The host's default name. It comes from the host's key, which every member
 * already has, so everyone arrives at the same name without being told it.
 */
export function hostName(creatorKeyId: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < creatorKeyId.length; index += 1) {
    hash = Math.imul(hash ^ creatorKeyId.charCodeAt(index), 0x01000193);
  }
  return defaultNames[(hash >>> 0) % defaultNames.length];
}
