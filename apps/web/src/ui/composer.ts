export function insertAtSelection(text: string, start: number, end: number, before: string, after?: string) {
  const selected = after === undefined ? '' : text.slice(start, end);
  const result = text.slice(0, start) + before + selected + (after ?? '') + text.slice(end);
  const selectionStart = start + before.length;
  return { text: result, start: selectionStart, end: selectionStart + selected.length };
}
