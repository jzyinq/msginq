<script lang="ts">
  import { maxNicknameLength, validateNickname } from '@msginq/protocol';
  import { tick } from 'svelte';
  import { nicknameRefusals, type NicknameProblem } from '../room/nickname';

  let { name, onRename }: { name: string; onRename: (name: string) => NicknameProblem | undefined } = $props();
  // The name being typed, while the reader is renaming themself.
  let draft = $state<string | null>(null);
  let refusal = $state('');
  let pencil = $state<HTMLButtonElement>();
  const valid = (input: string) => {
    try {
      validateNickname(input);
      return true;
    } catch {
      return false;
    }
  };

  /** Puts the current name in the field, selected, so typing replaces it. */
  function selectAll(input: HTMLInputElement) {
    input.focus();
    input.select();
  }
  async function close() {
    draft = null;
    refusal = '';
    await tick();
    pencil?.focus();
  }
  function save() {
    if (draft === null || !valid(draft)) return;
    if (draft.trim() === name) {
      void close();
      return;
    }
    const problem = onRename(draft);
    if (problem) refusal = nicknameRefusals[problem];
    else void close();
  }
  function keydown(event: KeyboardEvent) {
    // Enter also confirms input method suggestions; keyCode 229 covers Safari.
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      save();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      void close();
    }
  }
</script>

<div class="row">
  {#if draft === null}
    <button
      type="button"
      class="tab"
      bind:this={pencil}
      aria-label="Change name, now {name}"
      title="Change name"
      onclick={() => {
        draft = name;
        refusal = '';
      }}
    >
      <span class="mark" aria-hidden="true"></span>
      <span class="as">as</span>
      <span class="name">{name}</span>
      <svg
        aria-hidden="true"
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.2"
        stroke-linecap="square"
      >
        <path d="M4 20v-4L15 5l4 4L8 20z" /><path d="M12.5 7.5l4 4" />
      </svg>
    </button>
  {:else}
    <form
      class="tab editing"
      aria-label="Change name"
      onsubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <span class="mark" aria-hidden="true"></span>
      <input
        aria-label="Your name"
        maxlength={maxNicknameLength}
        autocomplete="off"
        spellcheck="false"
        bind:value={draft}
        {@attach selectAll}
        aria-invalid={refusal !== ''}
        aria-describedby={refusal ? 'name-refusal' : undefined}
        oninput={() => {
          refusal = '';
        }}
        onkeydown={keydown}
      />
      <button type="button" class="icon" aria-label="Cancel" title="Cancel (Esc)" onclick={() => void close()}>
        <svg
          aria-hidden="true"
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2.4"
          stroke-linecap="square"
        >
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>
      <button type="submit" class="icon save" aria-label="Save name" title="Save (Enter)" disabled={!valid(draft)}>
        <svg
          aria-hidden="true"
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2.6"
          stroke-linecap="square"
        >
          <path d="M5 12.5l4.5 4.5L19 7" />
        </svg>
      </button>
    </form>
    {#if refusal}<p id="name-refusal" class="refusal" role="alert">{refusal}</p>{/if}
  {/if}
</div>

<style>
  /* The tab sits on the message box's top edge. A refusal wraps above it, so the tab never moves. */
  .row {
    display: flex;
    flex-wrap: wrap-reverse;
    align-items: flex-start;
    column-gap: 12px;
  }
  .tab {
    position: relative;
    z-index: 1;
    margin-bottom: -2px;
    display: flex;
    align-items: center;
    gap: 8px;
    max-width: 100%;
    height: 34px;
    padding: 0 10px 0 12px;
    background: var(--panel);
    color: var(--ink);
    border: 2px solid var(--line);
    border-bottom-color: var(--panel);
    font-size: 15px;
  }
  button.tab:hover .name {
    text-decoration: underline;
  }
  .editing {
    gap: 4px;
    height: auto;
    padding: 3px 3px 5px 12px;
  }
  .mark {
    flex: none;
    width: 10px;
    height: 10px;
    background: var(--acc);
  }
  .editing .mark {
    margin-right: 4px;
  }
  .as {
    color: var(--mute);
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 16em;
    font-weight: 700;
  }
  svg {
    flex: none;
  }
  input {
    width: 13em;
    height: 30px;
    padding: 0 8px;
    border: 1px solid var(--line);
    background: var(--bg);
    color: var(--ink);
    font-size: 15px;
  }
  input[aria-invalid='true'] {
    border-color: var(--hot);
  }
  .icon {
    flex: none;
    width: 32px;
    height: 30px;
    display: grid;
    place-items: center;
    padding: 0;
    border: 1px solid var(--line);
    color: var(--ink);
  }
  .icon:hover:enabled {
    background: var(--soft);
    border-color: var(--acc);
  }
  .save {
    background: var(--acc);
    border-color: var(--acc);
    color: var(--on);
  }
  .save:hover:enabled {
    background: var(--ink);
    border-color: var(--ink);
    color: var(--bg);
  }
  .refusal {
    flex: 1 1 14em;
    padding-bottom: 6px;
    font-size: 15px;
    line-height: 1.35;
    color: var(--hot);
  }
  @media (max-width: 640px) {
    input {
      width: auto;
      flex: 1;
    }
    .editing {
      flex: 1;
    }
  }
</style>
