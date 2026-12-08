<script lang="ts">
  import { onMount } from 'svelte';
  import { applyShortcut, hasMark, insertPlainText, readEditor, toggleMark, writeEditor, type Mark } from './editor';

  let { value = $bindable(''), labelledby, onSubmit, onTyping }: {
    value: string; labelledby: string; onSubmit: () => void; onTyping: (typing: boolean) => void;
  } = $props();
  let root: HTMLElement;
  let lastRange: Range | undefined;
  let written = '';
  let active = $state<Record<Mark, boolean>>({ bold: false, italic: false, code: false });

  $effect(() => {
    if (value === written) return;
    written = value;
    writeEditor(root, value);
  });
  onMount(() => {
    const update = () => {
      const selection = document.getSelection();
      if (!selection?.rangeCount || !root.contains(selection.focusNode)) return;
      lastRange = selection.getRangeAt(0).cloneRange();
      updateActive();
    };
    document.addEventListener('selectionchange', update);
    return () => document.removeEventListener('selectionchange', update);
  });
  function updateActive() {
    active = { bold: hasMark('bold'), italic: hasMark('italic'), code: hasMark('code') };
  }
  function sync() {
    written = value = readEditor(root);
    onTyping(!!value);
  }
  function edit(action: () => void) {
    root.focus();
    const selection = document.getSelection();
    if (lastRange && !root.contains(selection?.focusNode ?? null)) {
      selection?.removeAllRanges();
      selection?.addRange(lastRange);
    }
    action();
    updateActive();
    sync();
  }
  function input(event: Event) {
    if (event instanceof InputEvent && event.inputType === 'insertText' && !event.isComposing &&
        /[*`)]$/u.test(event.data ?? '')) applyShortcut();
    sync();
  }
  function keydown(event: KeyboardEvent) {
    // Enter also confirms input method suggestions; keyCode 229 covers Safari.
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter' && !event.shiftKey) {
      // Touch keyboards have no practical Shift+Enter, so Enter adds a line there.
      if (window.matchMedia('(pointer: coarse)').matches) return;
      event.preventDefault();
      if (!event.repeat) onSubmit();
    } else if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
      const mark = ({ b: 'bold', i: 'italic' } as const)[event.key.toLowerCase()];
      if (!mark) return;
      event.preventDefault();
      edit(() => toggleMark(mark));
    }
  }
</script>

<div class="toolbar" role="group" aria-label="Message formatting">
  <button type="button" aria-label="Bold" aria-pressed={active.bold} onmousedown={(event) => event.preventDefault()} onclick={() => edit(() => toggleMark('bold'))}><strong>B</strong></button>
  <button type="button" aria-label="Emphasis" aria-pressed={active.italic} onmousedown={(event) => event.preventDefault()} onclick={() => edit(() => toggleMark('italic'))}><em>I</em></button>
  <button type="button" aria-label="Code" aria-pressed={active.code} onmousedown={(event) => event.preventDefault()} onclick={() => edit(() => toggleMark('code'))}>Code</button>
  <button type="button" aria-label="Insert smile emoji" onmousedown={(event) => event.preventDefault()} onclick={() => edit(() => insertPlainText('🙂'))}>🙂</button>
  <button type="button" aria-label="Insert heart emoji" onmousedown={(event) => event.preventDefault()} onclick={() => edit(() => insertPlainText('❤️'))}>❤️</button>
</div>
<!-- Paste and drop never insert foreign HTML, which could load remote images. -->
<div class="editor" contenteditable="true" role="textbox" tabindex="0" aria-multiline="true" aria-labelledby={labelledby} bind:this={root}
  onkeydown={keydown}
  onbeforeinput={(event) => { if (/^format(?!Bold|Italic|FontName)/u.test(event.inputType)) event.preventDefault(); }}
  oninput={input}
  onpaste={(event) => { event.preventDefault(); insertPlainText(event.clipboardData?.getData('text/plain') ?? ''); sync(); }}
  ondrop={(event) => event.preventDefault()}
  onblur={() => onTyping(false)}></div>

<style>
  .toolbar { display:flex; flex-wrap:wrap; gap:6px; margin-bottom:8px; }
  .toolbar button { padding:4px 10px; }
  .toolbar [aria-pressed='true'] { background:var(--yellow); color:#171611; border-color:#171611; }
  .editor { min-height:5.5em; max-height:30vh; overflow:auto; padding:11px; border:2px solid var(--line); border-radius:6px; background:var(--surface); color:var(--ink); white-space:pre-wrap; overflow-wrap:anywhere; cursor:text; }
  .editor:focus-visible { outline:3px dashed var(--ink); outline-offset:4px; }
  .editor :global(b), .editor :global(strong) { font-weight:700; }
  .editor :global(a) { text-decoration:underline; }
  .editor :global(font[face='monospace']), .editor :global(font[face='monospace'] *) { font-weight:400; font-style:normal; }
  .editor :global(font[face='monospace']) { background:color-mix(in srgb, var(--ink) 12%, transparent); border-radius:4px; padding:1px 4px; }
</style>
