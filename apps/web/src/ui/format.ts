export type MessagePart =
  | { readonly type: 'text' | 'strong' | 'em' | 'strong-em' | 'code'; readonly text: string }
  | { readonly type: 'link'; readonly text: string; readonly href: string };

// A backslash makes the next special character literal. Each body alternative
// matches a distinct case, which keeps matching untrusted input linear.
const special = '[\\\\*`\\[\\]!]';
const body = (excluded: string): string => `((?:\\\\${special}|\\\\(?!${special})|[^\\\\\\n${excluded}])+)`;
const syntax = new RegExp(
  [
    `\\\\(${special})`,
    `(?<!(?<!\\\\)!)\\[${body('\\[\\]')}\\]\\(([^)\\s]+)\\)`,
    `\\*\\*\\*${body('*')}\\*\\*\\*`,
    `\\*\\*${body('*')}\\*\\*`,
    `\\*${body('*')}\\*`,
    `\`${body('`')}\``,
  ].join('|'),
  'gu',
);
const escaped = new RegExp(`\\\\(${special})`, 'gu');

export function webLink(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

// This tree contains data only. Render text with Svelte interpolation, never HTML.
export function formatMessage(input: string): readonly MessagePart[] {
  const parts: MessagePart[] = [];
  let plain = '';
  let cursor = 0;
  const flush = (): void => {
    if (plain) parts.push({ type: 'text', text: plain });
    plain = '';
  };
  for (const match of input.matchAll(syntax)) {
    const [, literal, linkText, target, strongEm, strong, em, code] = match;
    const href = linkText ? webLink(target) : null;
    if (linkText && !href) continue;
    plain += input.slice(cursor, match.index);
    cursor = match.index + match[0].length;
    if (literal) {
      plain += literal;
      continue;
    }
    flush();
    const text = (linkText ?? strongEm ?? strong ?? em ?? code).replace(escaped, '$1');
    if (href) parts.push({ type: 'link', text, href });
    else parts.push({ type: strongEm ? 'strong-em' : strong ? 'strong' : em ? 'em' : 'code', text });
  }
  plain += input.slice(cursor);
  flush();
  return parts;
}

const markers = { strong: '**', em: '*', 'strong-em': '***', code: '`' } as const;

/** The inverse of formatMessage. Formatting never spans a line break. */
export function serializeMessage(parts: readonly MessagePart[]): string {
  const merged: MessagePart[] = [];
  for (const part of parts) {
    for (const text of part.text.split(/(\n)/u)) {
      if (!text) continue;
      const next: MessagePart = text === '\n' ? { type: 'text', text } : { ...part, text };
      const last = merged.at(-1);
      const same =
        last?.type === next.type && (last.type !== 'link' || next.type !== 'link' || last.href === next.href);
      if (last && same) merged[merged.length - 1] = { ...last, text: last.text + text };
      else merged.push(next);
    }
  }
  return merged
    .map((part, index) => {
      const text = part.text.replace(/[\\*`[\]]/gu, '\\$&');
      if (part.type === 'link') return `[${text}](${part.href.replaceAll(')', '%29')})`;
      // "![" is image syntax, which is never a link.
      if (part.type === 'text') return merged[index + 1]?.type === 'link' ? text.replace(/!$/u, '\\!') : text;
      return markers[part.type] + text + markers[part.type];
    })
    .join('');
}

export type DisplayPart = MessagePart & { readonly href?: string };

/** Drops punctuation that ends the sentence rather than the address. */
function trimAddress(address: string): string {
  const excess = { ')': 0, ']': 0 };
  for (const character of address) {
    if (character === ')') excess[')'] += 1;
    else if (character === '(') excess[')'] -= 1;
    else if (character === ']') excess[']'] += 1;
    else if (character === '[') excess[']'] -= 1;
  }
  let end = address.length;
  for (; end > 0; end -= 1) {
    const last = address[end - 1];
    if ((last === ')' || last === ']') && excess[last] > 0) excess[last] -= 1;
    else if (!/[.,;:!?'*…’”»]/u.test(last)) break;
  }
  return address.slice(0, end);
}

/** Makes plain web addresses clickable for display, except in code. */
export function linkAddresses(parts: readonly MessagePart[]): readonly DisplayPart[] {
  return parts.flatMap((part): DisplayPart[] => {
    if (part.type === 'link' || part.type === 'code') return [part];
    const result: DisplayPart[] = [];
    let cursor = 0;
    for (const match of part.text.matchAll(/(?<![\p{L}\p{N}])https?:\/\/[^\s<>"“”«»]+/giu)) {
      const text = trimAddress(match[0]);
      const href = webLink(text);
      if (!href) continue;
      if (match.index > cursor) result.push({ ...part, text: part.text.slice(cursor, match.index) });
      result.push({ ...part, text, href });
      cursor = match.index + text.length;
    }
    if (cursor < part.text.length) result.push({ ...part, text: part.text.slice(cursor) });
    return result;
  });
}

export interface ImageLink {
  readonly href: string;
  readonly host: string;
  /** Uploaded to this app's own server, which already sees members' addresses. */
  readonly hosted: boolean;
}

const imageExtension = /\.(?:png|jpe?g|gif|webp|avif)$/iu;
const hostedImagePath = /^\/i\/[A-Za-z0-9_-]{22}$/u;
export const maxImageLinks = 4;

/**
 * Images uploaded to this app's server, given its origin, and other HTTPS
 * links whose path ends like an image file, at most a few per message.
 * Guessed from the address alone: asking the server would reveal the reader.
 */
export function imageLinks(parts: readonly DisplayPart[], origin?: string): readonly ImageLink[] {
  const links = new Map<string, ImageLink>();
  for (const part of parts) {
    if (!part.href || part.type === 'code' || links.size >= maxImageLinks) continue;
    const url = new URL(part.href);
    if (url.username || url.password) continue;
    const hosted = url.origin === origin && hostedImagePath.test(url.pathname) && !url.search;
    if (!hosted && (url.protocol !== 'https:' || !imageExtension.test(url.pathname))) continue;
    links.set(url.href, { href: url.href, host: url.hostname, hosted });
  }
  return [...links.values()];
}

/** The text to show around images from this app's server, without their addresses. */
export function withoutHostedImages(
  parts: readonly DisplayPart[],
  links: readonly ImageLink[],
): readonly DisplayPart[] {
  const hosted = new Set(links.filter((link) => link.hosted).map((link) => link.href));
  if (!hosted.size) return parts;
  const kept = parts.filter((part) => !part.href || !hosted.has(new URL(part.href).href));
  const trimmed = kept
    .map((part, index) => {
      let text = part.text;
      if (index === 0) text = text.trimStart();
      if (index === kept.length - 1) text = text.trimEnd();
      return { ...part, text };
    })
    .filter((part) => part.text);
  return trimmed;
}

/** Names up to three people typing, then counts the rest, so a busy room stays on one line. */
export function formatTyping(names: readonly string[]): string {
  if (names.length === 0) return '';
  if (names.length <= 3) return `${names.join(', ')} typing…`;
  return `${names.slice(0, 2).join(', ')} and ${names.length - 2} others typing…`;
}
