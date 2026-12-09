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
