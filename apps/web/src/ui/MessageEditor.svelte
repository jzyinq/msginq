<script lang="ts">
  import { onMount } from 'svelte';
  import { applyShortcut, clearEditor, hasMark, insertPlainText, readEditor, toggleMark, writeEditor, type Mark } from './editor';

  let { value = $bindable(''), hint, canSend, onSubmit, onTyping }: {
    value: string; hint: string; canSend: boolean; onSubmit: () => void; onTyping: (typing: boolean) => void;
  } = $props();
  const marks = [['bold', 'Bold', 'B'], ['italic', 'Italic', 'I'], ['code', 'Code', '<>']] as const;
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
    // Browsers leave a stray line break behind, which would hide the hint.
    if (!value && !root.textContent && root.hasChildNodes()) clearEditor(root);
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

<div class="box">
<!-- Paste and drop never insert foreign HTML, which could load remote images. -->
<div class="editor" contenteditable="true" role="textbox" tabindex="0" aria-multiline="true" aria-label="Message" data-hint={hint} bind:this={root}
  onkeydown={keydown}
  onbeforeinput={(event) => { if (/^format(?!Bold|Italic|FontName)/u.test(event.inputType)) event.preventDefault(); }}
  oninput={input}
  onpaste={(event) => { event.preventDefault(); insertPlainText(event.clipboardData?.getData('text/plain') ?? ''); sync(); }}
  ondrop={(event) => event.preventDefault()}
  onblur={() => onTyping(false)}></div>
  <div class="marks" role="group" aria-label="Message formatting">
    {#each marks as [mark, label, glyph]}
      <button type="button" class="quiet {mark}" aria-label={label} title={label} aria-pressed={active[mark]}
        onmousedown={(event) => event.preventDefault()} onclick={() => edit(() => toggleMark(mark))}>{glyph}</button>
    {/each}
  </div>
  <button type="button" class="send" aria-label="Send message" disabled={!canSend || !value.trim()}
    onmousedown={(event) => event.preventDefault()} onclick={onSubmit}>
    <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 16V4M5 9l5-5 5 5" /></svg>
  </button>
</div>

<style>
  .box { display:flex; align-items:flex-end; gap:4px; padding:6px; border-radius:28px; background:var(--panel); border:1px solid var(--line); transition:border-color .16s; }
  .box:focus-within { border-color:var(--acc); }
  .editor { flex:1; max-height:min(200px,30vh); overflow-y:auto; padding:10px 14px; white-space:pre-wrap; overflow-wrap:anywhere; cursor:text; outline:none; }
  .editor:empty::before { content:attr(data-hint); color:var(--mute); }
  .editor :global(b), .editor :global(strong) { font-weight:700; }
  .editor :global(a) { text-decoration:underline; }
  .editor :global(font[face='monospace']), .editor :global(font[face='monospace'] *) { font-weight:400; font-style:normal; }
  .editor :global(font[face='monospace']) { background:var(--soft); border-radius:5px; padding:1px 5px; }
  .marks { display:flex; flex:none; }
  .marks button { width:40px; color:var(--mute); }
  .marks .bold { font-weight:700; }
  .marks .italic { font-style:italic; }
  .marks .code { font-family:monospace; }
  .marks [aria-pressed='true'] { color:var(--ink); }
  .send { flex:none; width:44px; height:44px; border-radius:50%; background:var(--acc); color:var(--on); display:grid; place-items:center; }
  @media (max-width:600px) { .marks { display:none; } }
</style>
