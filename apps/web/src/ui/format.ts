export type MessagePart =
  | { readonly type: 'text' | 'strong' | 'em' | 'strong-em' | 'code'; readonly text: string }
  | { readonly type: 'link'; readonly text: string; readonly href: string };

// A backslash makes the next special character literal. Each body alternative
// matches a distinct case, which keeps matching untrusted input linear.
const special = '[\\\\*`\\[\\]!]';
const body = (excluded: string): string => `((?:\\\\${special}|\\\\(?!${special})|[^\\\\\\n${excluded}])+)`;
const syntax = new RegExp([
  `\\\\(${special})`,
  `(?<!(?<!\\\\)!)\\[${body('\\[\\]')}\\]\\(([^)\\s]+)\\)`,
  `\\*\\*\\*${body('*')}\\*\\*\\*`,
  `\\*\\*${body('*')}\\*\\*`,
  `\\*${body('*')}\\*`,
  `\`${body('`')}\``,
].join('|'), 'gu');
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
      const same = last?.type === next.type &&
        (last.type !== 'link' || next.type !== 'link' || last.href === next.href);
      if (last && same) merged[merged.length - 1] = { ...last, text: last.text + text };
      else merged.push(next);
    }
  }
  return merged.map((part, index) => {
    const text = part.text.replace(/[\\*`[\]]/gu, '\\$&');
    if (part.type === 'link') return `[${text}](${part.href.replaceAll(')', '%29')})`;
    // "![" is image syntax, which is never a link.
    if (part.type === 'text') return merged[index + 1]?.type === 'link' ? text.replace(/!$/u, '\\!') : text;
    return markers[part.type] + text + markers[part.type];
  }).join('');
}
