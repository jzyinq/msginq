export type MessagePart =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'link'; readonly text: string; readonly href: string };

// This tree contains data only. Render text with Svelte interpolation, never HTML.
export function formatMessage(input: string): readonly MessagePart[] {
  const parts: MessagePart[] = [];
  const links = /(?<!!)\[([^\]\n]+)\]\(([^)\s]+)\)/gu;
  let cursor = 0;
  for (const match of input.matchAll(links)) {
    let url: URL;
    try {
      url = new URL(match[2]);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') continue;
    } catch {
      continue;
    }
    if (match.index > cursor) parts.push({ type: 'text', text: input.slice(cursor, match.index) });
    parts.push({ type: 'link', text: match[1], href: url.href });
    cursor = match.index + match[0].length;
  }
  if (cursor < input.length) parts.push({ type: 'text', text: input.slice(cursor) });
  return parts;
}
