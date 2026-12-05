import { expect, it } from 'vitest';
import { formatMessage } from '../src/ui/format';

it('unsafe_content_never_creates_html_or_remote_images', () => {
  const input = '<img src="https://evil.test/x"> [bad](javascript:alert) [ok](https://example.com)';
  const parts = formatMessage(input);
  expect(parts).toEqual([
    { type: 'text', text: '<img src="https://evil.test/x"> [bad](javascript:alert) ' },
    { type: 'link', text: 'ok', href: 'https://example.com/' },
  ]);
  expect(formatMessage('![image](https://example.com/a.png)')).toEqual([
    { type: 'text', text: '![image](https://example.com/a.png)' },
  ]);
});

it('formats basic inline emphasis as data while retaining unsafe links as text', () => {
  expect(formatMessage('**bold** *em* `code` [bad](javascript:alert)')).toEqual([
    { type: 'strong', text: 'bold' },
    { type: 'text', text: ' ' },
    { type: 'em', text: 'em' },
    { type: 'text', text: ' ' },
    { type: 'code', text: 'code' },
    { type: 'text', text: ' [bad](javascript:alert)' },
  ]);
});
