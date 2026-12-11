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

/**
 * The name everyone else sees for you. The host's own entry is labeled You,
 * while the others call them Host until they choose a name.
 */
export function ownName(alias: string): string {
  return alias === 'You' ? 'Host' : alias;
}
