import { expect, it } from 'vitest';
import {
  formatMessage,
  formatTyping,
  imageLinks,
  linkAddresses,
  maxImageLinks,
  serializeMessage,
  type MessagePart,
} from '../src/ui/format';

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

it('serializes formatting so that it parses back to the same parts', () => {
  const href = 'https://example.com/a_(b%29';
  const cases: MessagePart[][] = [
    [{ type: 'text', text: '2*3*4 `x` [a](https://example.com) C:\\dir\\* \\! ![b](https://example.com)' }],
    [
      { type: 'strong', text: 'a*b\\' },
      { type: 'em', text: ' c ' },
      { type: 'strong-em', text: 'd' },
      { type: 'strong', text: 'e' },
    ],
    [
      { type: 'code', text: 'a`b\\' },
      { type: 'text', text: 'wow!' },
      { type: 'link', text: '[x]', href },
      { type: 'text', text: '\\' },
    ],
    [
      { type: 'strong', text: 'one' },
      { type: 'text', text: '\n' },
      { type: 'strong', text: 'two' },
    ],
  ];
  for (const parts of cases) expect(formatMessage(serializeMessage(parts))).toEqual(parts);
  expect(serializeMessage([{ type: 'strong', text: 'one\ntwo' }])).toBe('**one**\n**two**');
});

it('parses hostile input quickly', () => {
  const start = performance.now();
  for (const unit of ['\\', '*\\', '`\\a', '[', '[a](', '***a', '![', 'http://a', ')']) {
    linkAddresses(formatMessage(`http://a${unit.repeat(8192 / unit.length)}`));
  }
  expect(performance.now() - start).toBeLessThan(1000);
});

it('makes plain web addresses clickable without swallowing punctuation', () => {
  const links = (text: string) =>
    linkAddresses(formatMessage(text))
      .filter((part) => part.href)
      .map((part) => part.text);
  expect(links('See https://example.com/a?b=1#c, or (http://example.org/x_(y)). HTTPS://EXAMPLE.COM!')).toEqual([
    'https://example.com/a?b=1#c',
    'http://example.org/x_(y)',
    'HTTPS://EXAMPLE.COM',
  ]);
  expect(links('`https://example.com` xhttps://example.com https:// ftp://example.com javascript:alert(1)')).toEqual(
    [],
  );
  expect(linkAddresses(formatMessage('go **https://example.com** now'))).toEqual([
    { type: 'text', text: 'go ' },
    { type: 'strong', text: 'https://example.com', href: 'https://example.com/' },
    { type: 'text', text: ' now' },
  ]);
});

it('offers only https image addresses as images, a few per message', () => {
  const links = (text: string) => imageLinks(linkAddresses(formatMessage(text)));
  expect(links('look https://i.example.com/a/Cat.PNG?size=2#x, and [this](https://example.com/b.webp)')).toEqual([
    { href: 'https://i.example.com/a/Cat.PNG?size=2#x', host: 'i.example.com', hosted: false },
    { href: 'https://example.com/b.webp', host: 'example.com', hosted: false },
  ]);
  expect(links('http://example.com/a.png https://example.com/a.png.html https://example.com/?f=a.png')).toEqual([]);
  expect(links('https://user:pass@example.com/a.png `https://example.com/code.png`')).toEqual([]);
  expect(links('https://example.com/a.png https://example.com/a.png')).toHaveLength(1);
  expect(links([1, 2, 3, 4, 5].map((n) => `https://example.com/${n}.gif`).join(' '))).toHaveLength(maxImageLinks);
  expect(links('https://xn--80ak6aa92e.com/a.jpg')[0].host).toBe('xn--80ak6aa92e.com');
});

it('recognizes images uploaded to this app by their address alone', () => {
  const origin = 'https://msg.inq.pm';
  const id = 'AbCdEfGhIjKlMnOpQrStUv';
  const links = (text: string, from = origin) => imageLinks(linkAddresses(formatMessage(text)), from);
  expect(links(`https://msg.inq.pm/i/${id}`)).toEqual([
    { href: `https://msg.inq.pm/i/${id}`, host: 'msg.inq.pm', hosted: true },
  ]);
  expect(links(`http://localhost:5173/i/${id}`, 'http://localhost:5173')[0].hosted).toBe(true);
  expect(links(`https://msg.inq.pm/i/${id}`, 'https://other.example')).toEqual([]);
  expect(links(`https://evil.example/i/${id}`)).toEqual([]);
  expect(links(`https://msg.inq.pm/i/short https://msg.inq.pm/i/${id}?x=1 https://msg.inq.pm/i/${id}/more`)).toEqual(
    [],
  );
  expect(links(`https://msg.inq.pm/i/${id}.png`)).toEqual([
    { href: `https://msg.inq.pm/i/${id}.png`, host: 'msg.inq.pm', hosted: false },
  ]);
});

it('typing_line_names_a_few_people_then_counts_the_rest', () => {
  expect(formatTyping([])).toBe('');
  expect(formatTyping(['Ada'])).toBe('Ada typing…');
  expect(formatTyping(['Ada', 'Bo', 'Cy'])).toBe('Ada, Bo, Cy typing…');
  expect(formatTyping(['Ada', 'Bo', 'Cy', 'Di', 'Ed'])).toBe('Ada, Bo and 3 others typing…');
});
