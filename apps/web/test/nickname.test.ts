import { expect, it } from 'vitest';
import { defaultNames, hostName, nicknameProblem } from '../src/room/nickname';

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

it('gives the host a default name that everyone derives alike from its key', () => {
  const names = ['key-a', 'key-b', 'key-c', 'key-d', 'key-e', 'key-f'].map(hostName);
  for (const name of names) expect(defaultNames).toContain(name);
  expect(hostName('key-a')).toBe(names[0]);
  expect(new Set(names).size).toBeGreaterThan(1);
});
