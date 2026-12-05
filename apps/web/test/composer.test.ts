import { describe, expect, it } from 'vitest';
import { insertAtSelection } from '../src/ui/composer';

describe('insertAtSelection', () => {
  it('wraps selected text and keeps it selected', () => {
    expect(insertAtSelection('hello world', 6, 11, '**', '**')).toEqual({ text: 'hello **world**', start: 8, end: 13 });
  });
  it('places an empty caret between formatting markers', () => {
    expect(insertAtSelection('hello', 5, 5, '`', '`')).toEqual({ text: 'hello``', start: 6, end: 6 });
  });
  it('replaces selection with emoji and puts the caret after it', () => {
    expect(insertAtSelection('abc', 1, 2, '🙂')).toEqual({ text: 'a🙂c', start: 3, end: 3 });
  });
});
