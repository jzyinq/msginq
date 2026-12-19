<script lang="ts">
  import { onMount } from 'svelte';
  import {
    applyShortcut,
    clearEditor,
    hasMark,
    insertPlainText,
    readEditor,
    toggleMark,
    writeEditor,
    type Mark,
  } from './editor';
  import { imageFiles } from './image-upload';

  let {
    value = $bindable(''),
    hint,
    canSend,
    onSubmit,
    onTyping,
    onImage,
  }: {
    value: string;
    hint: string;
    canSend: boolean;
    onSubmit: () => void;
    onTyping: (typing: boolean) => void;
    /** Uploads a pasted or dropped image and returns its address, or nothing if it failed. */
    onImage?: (image: File) => Promise<string | undefined>;
  } = $props();
  const marks = [
    ['bold', 'Bold', 'B'],
    ['italic', 'Italic', 'I'],
    ['code', 'Code', '<>'],
  ] as const;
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
  /** Puts each image's address where the caret is, once it has uploaded. */
  async function attach(files: File[]) {
    for (const file of files.slice(0, 4)) {
      const address = await onImage?.(file);
      if (!address) continue;
      edit(() => insertPlainText(`${value && !/\s$/u.test(value) ? '\n' : ''}${address}`));
    }
  }
  function paste(event: ClipboardEvent) {
    event.preventDefault();
    const files = imageFiles(event.clipboardData);
    if (files.length && onImage) {
      void attach(files);
      return;
    }
    insertPlainText(event.clipboardData?.getData('text/plain') ?? '');
    sync();
  }
  function drop(event: DragEvent) {
    event.preventDefault();
    const files = imageFiles(event.dataTransfer);
    if (files.length && onImage) void attach(files);
  }
  function input(event: Event) {
    if (
      event instanceof InputEvent &&
      event.inputType === 'insertText' &&
      !event.isComposing &&
      /[*`)]$/u.test(event.data ?? '')
    )
      applyShortcut();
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
  <span class="caret" aria-hidden="true">&gt;</span>
  <!-- Paste and drop never insert foreign HTML, which could load remote images.
     Pasted or dropped image files are uploaded, and their address is inserted. -->
  <div
    class="editor"
    contenteditable="true"
    role="textbox"
    tabindex="0"
    aria-multiline="true"
    aria-label="Message"
    data-hint={hint}
    bind:this={root}
    onkeydown={keydown}
    onbeforeinput={(event) => {
      if (/^format(?!Bold|Italic|FontName)/u.test(event.inputType)) event.preventDefault();
    }}
    oninput={input}
    onpaste={paste}
    ondrop={drop}
    onblur={() => onTyping(false)}
  ></div>
  <div class="marks" role="group" aria-label="Message formatting">
    {#each marks as [mark, label, glyph] (mark)}
      <button
        type="button"
        class="quiet {mark}"
        aria-label={label}
        title={label}
        aria-pressed={active[mark]}
        onmousedown={(event) => event.preventDefault()}
        onclick={() => edit(() => toggleMark(mark))}
      >
        {glyph}
      </button>
    {/each}
  </div>
  <button
    type="button"
    class="primary send"
    aria-label="Send message"
    disabled={!canSend || !value.trim()}
    onmousedown={(event) => event.preventDefault()}
    onclick={onSubmit}
  >
    Send
  </button>
</div>

<style>
  .box {
    display: flex;
    align-items: flex-end;
    gap: 4px;
    padding: 5px;
    background: var(--panel);
    border: 2px solid var(--line);
  }
  .box:focus-within {
    border-color: var(--acc);
  }
  .caret {
    padding: 9px 0 9px 10px;
    color: var(--acc);
    font-weight: 700;
  }
  .editor {
    flex: 1;
    max-height: min(200px, 30vh);
    overflow-y: auto;
    padding: 9px 8px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    cursor: text;
    outline: none;
    caret-color: var(--acc);
  }
  /* The hint stays on one line, also when the phone enlarges text. */
  .editor:empty {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .editor:empty::before {
    content: attr(data-hint);
    color: var(--mute);
  }
  .editor :global(b),
  .editor :global(strong) {
    font-weight: 700;
  }
  .editor :global(a) {
    text-decoration: underline;
  }
  .editor :global(font[face='monospace']),
  .editor :global(font[face='monospace'] *) {
    font-weight: 400;
    font-style: normal;
  }
  .editor :global(font[face='monospace']) {
    background: var(--soft);
    padding: 1px 5px;
  }
  .marks {
    display: flex;
    flex: none;
    gap: 4px;
  }
  .marks button {
    width: 44px;
  }
  .marks .bold {
    font-weight: 700;
  }
  .marks .italic {
    font-style: italic;
  }
  .marks .code {
    font-family: monospace;
  }
  .send {
    flex: none;
    height: 44px;
    padding: 0 20px;
  }
  @media (max-width: 640px) {
    .marks {
      display: none;
    }
    .caret {
      padding-left: 6px;
    }
    .send {
      padding: 0 14px;
    }
  }
</style>
