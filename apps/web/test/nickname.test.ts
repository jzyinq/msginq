import { expect, it } from 'vitest';
import { nicknameProblem } from '../src/room/nickname';

it('refuses malformed, reserved and taken names, however they are written', () => {
  expect(nicknameProblem('  ', [])).toBe('invalid');
  expect(nicknameProblem('a'.repeat(25), [])).toBe('invalid');
  for (const name of ['Host', 'host', 'YOU', ' Guest ', 'someone', 'Ｈｏｓｔ']) {
    expect(nicknameProblem(name, [])).toBe('reserved');
  }
  expect(nicknameProblem('moss', ['Moss', 'Ana'])).toBe('taken');
  expect(nicknameProblem('ＡＮＡ', ['Moss', 'Ana'])).toBe('taken');
  expect(nicknameProblem('Hostess', ['Moss'])).toBeUndefined();
  expect(nicknameProblem('Ana B', ['Ana'])).toBeUndefined();
});
