import { formatMessage, serializeMessage, webLink, type MessagePart } from './format';

// Editing uses the browser's own commands, so undo, selections, and input
// methods keep working. Code is a font face, which browsers can toggle natively.
export type Mark = 'bold' | 'italic' | 'code';
const codeFace = 'monospace';
const plainFace = 'Geist Variable';

/** Characters that messages may not contain, plus invisible editing artifacts. */
const clean = (text: string): string =>
  text.replace(/\r\n?/gu, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/gu, '');

export function readEditor(root: HTMLElement): string {
  const parts: MessagePart[] = [];
  let pendingBreak = false;
  let endsWithBreakElement = false;
  const emit = (part: MessagePart, isBreakElement = false): void => {
    if (pendingBreak) parts.push({ type: 'text', text: '\n' });
    pendingBreak = false;
    parts.push(part);
    endsWithBreakElement = isBreakElement;
  };
  const visit = (node: Node): void => {
    if (node instanceof Text) {
      const parent = node.parentElement!;
      const text = clean(node.data).replaceAll('\u00a0', ' ');
      if (!text) return;
      const href = webLink(parent.closest('a')?.href ?? '');
      if (parent.closest('font[face]')?.getAttribute('face') === codeFace) emit({ type: 'code', text });
      else if (href) emit({ type: 'link', text, href });
      else {
        const style = getComputedStyle(parent);
        const strong = Number(style.fontWeight) >= 600;
        const em = style.fontStyle !== 'normal';
        emit({ type: strong && em ? 'strong-em' : strong ? 'strong' : em ? 'em' : 'text', text });
      }
    } else if (node instanceof HTMLBRElement) {
      emit({ type: 'text', text: '\n' }, true);
    } else if (node instanceof HTMLElement) {
      const block = node instanceof HTMLDivElement || node instanceof HTMLParagraphElement;
      if (block && parts.length) pendingBreak = true;
      node.childNodes.forEach(visit);
      if (block) {
        // A line break that ends a block only gives the line its height.
        if (endsWithBreakElement) parts.pop();
        endsWithBreakElement = false;
        pendingBreak = true;
      }
    }
  };
  root.childNodes.forEach(visit);
  const text = serializeMessage(parts);
  return text.trim() ? text : '';
}

export function writeEditor(root: HTMLElement, value: string): void {
  root.replaceChildren(
    ...formatMessage(value).map((part) => {
      if (part.type === 'text') return document.createTextNode(part.text);
      if (part.type === 'link') {
        const link = document.createElement('a');
        link.href = part.href;
        link.textContent = part.text;
        return link;
      }
      if (part.type === 'code') {
        const code = document.createElement('font');
        code.setAttribute('face', codeFace);
        code.textContent = part.text;
        return code;
      }
      const element = document.createElement(part.type === 'em' ? 'i' : 'b');
      if (part.type === 'strong-em') element.append(document.createElement('i'));
      (element.firstElementChild ?? element).textContent = part.text;
      return element;
    }),
  );
}

/** Empties the editor, including formatting the browser would apply to new text. */
export function clearEditor(root: HTMLElement): void {
  root.replaceChildren();
  if (document.activeElement !== root) return;
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.collapse(root, 0);
}

export function hasMark(mark: Mark): boolean {
  if (mark !== 'code') return document.queryCommandState(mark);
  return document.queryCommandValue('fontName').replace(/["']/gu, '') === codeFace;
}

export function toggleMark(mark: Mark): void {
  document.execCommand('styleWithCSS', false, 'false');
  if (mark !== 'code') {
    // Code is shown and sent without other formatting.
    if (!hasMark('code')) document.execCommand(mark);
    return;
  }
  if (hasMark('code')) {
    // Firefox would nest another font inside the code, which keeps its look.
    document.execCommand('removeFormat');
    if (hasMark('code')) document.execCommand('fontName', false, plainFace);
    return;
  }
  for (const other of ['bold', 'italic'] as const) if (hasMark(other)) document.execCommand(other);
  document.execCommand('fontName', false, codeFace);
}

export function insertPlainText(text: string): void {
  document.execCommand('insertText', false, clean(text));
}

const shortcuts: readonly { readonly pattern: RegExp; readonly marks: readonly Mark[] }[] = [
  { pattern: /(?<!\*)\*\*\*((?!\s)[^*\n]*[^*\s])\*\*\*$/u, marks: ['bold', 'italic'] },
  { pattern: /(?<!\*)\*\*((?!\s)[^*\n]*[^*\s])\*\*$/u, marks: ['bold'] },
  { pattern: /(?<![*\p{L}\p{N}])\*((?!\s)[^*\n]*[^*\s])\*$/u, marks: ['italic'] },
  { pattern: /(?<!`)`([^`\n]+)`$/u, marks: ['code'] },
  { pattern: /(?<!!)\[([^[\]\n]+)\]\(([^)\s]+)\)$/u, marks: [] },
];

/** Turns Markdown that was just completed before the caret into formatting. */
export function applyShortcut(): void {
  const selection = document.getSelection();
  const node = selection?.focusNode;
  if (!selection?.isCollapsed || !(node instanceof Text) || hasMark('code')) return;
  const before = node.data.slice(0, selection.focusOffset).replaceAll('\u00a0', ' ');
  for (const { pattern, marks } of shortcuts) {
    const match = pattern.exec(before);
    if (!match) continue;
    const href = marks.length ? null : webLink(match[2]);
    if (!marks.length && !href) return;
    selection.setBaseAndExtent(node, match.index, node, before.length);
    document.execCommand('insertText', false, match[1]);
    const end = selection.focusNode;
    const offset = selection.focusOffset;
    if (!(end instanceof Text) || offset < match[1].length) return;
    selection.setBaseAndExtent(end, offset - match[1].length, end, offset);
    if (href) document.execCommand('createLink', false, href);
    for (const mark of marks) toggleMark(mark);
    selection.collapseToEnd();
    for (const mark of marks) if (hasMark(mark)) toggleMark(mark);
    return;
  }
}
