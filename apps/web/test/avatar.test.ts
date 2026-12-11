import { expect, it } from 'vitest';
import { avatarColors } from '../src/ui/avatar';

it('gives up to eleven people different colors that stay put as others join', () => {
  const ids = Array.from({ length: 13 }, (_, index) => `member-${index * 7}`);
  const all = avatarColors(ids);
  expect(new Set(ids.slice(0, 11).map((id) => all.get(id))).size).toBe(11);
  expect(all.size).toBe(13);
  for (const id of ids.slice(0, 3)) expect(avatarColors(ids.slice(0, 3)).get(id)).toBe(all.get(id));
});
