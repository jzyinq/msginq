export type MessagePart =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'strong' | 'em' | 'code'; readonly text: string }
  | { readonly type: 'link'; readonly text: string; readonly href: string };

// This tree contains data only. Render text with Svelte interpolation, never HTML.
export function formatMessage(input: string): readonly MessagePart[] {
  const parts: MessagePart[] = [];
  const links = /(?<!!)\[([^\]\n]+)\]\(([^)\s]+)\)|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|`([^`\n]+)`/gu;
  let cursor = 0;
  for (const match of input.matchAll(links)) {
    let part: MessagePart;
    if (match[1]) {
      try {
        const url = new URL(match[2]);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') continue;
        part = { type: 'link', text: match[1], href: url.href };
      } catch {
        continue;
      }
    } else if (match[3]) part = { type: 'strong', text: match[3] };
    else if (match[4]) part = { type: 'em', text: match[4] };
    else part = { type: 'code', text: match[5] };
    if (match.index > cursor) parts.push({ type: 'text', text: input.slice(cursor, match.index) });
    parts.push(part);
    cursor = match.index + match[0].length;
  }
  if (cursor < input.length) parts.push({ type: 'text', text: input.slice(cursor) });
  return parts;
}
