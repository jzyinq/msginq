<script lang="ts">
  import { onMount } from 'svelte';
  import { searchEmoji } from './reaction-presentation';

  let {
    placement,
    chosen,
    ignore,
    onPick,
    onClose,
  }: {
    /** Where it opens from the reaction bar. Phones get a sheet along the bottom instead. */
    placement: 'above' | 'below';
    /** The reader's own reactions on this message, shown pressed. */
    chosen: ReadonlySet<string>;
    /** Pressing here does not close the picker: the button that opened it. */
    ignore?: HTMLElement | undefined;
    onPick: (emoji: string) => void;
    /** `refocus`: the picker had focus, so it goes back to the opener. */
    onClose: (refocus: boolean) => void;
  } = $props();

  const columns = 8;
  let root: HTMLElement;
  let grid = $state<HTMLElement>();
  let input: HTMLInputElement;
  let query = $state('');
  let highlighted = $state(0);
  const results = $derived(searchEmoji(query));
  const current = $derived(results[Math.min(highlighted, results.length - 1)]);
  const id = `picker-${Math.random().toString(36).slice(2)}`;

  function move(by: number) {
    if (!results.length) return;
    highlighted = Math.max(0, Math.min(results.length - 1, highlighted + by));
    grid?.querySelector<HTMLElement>(`[data-index="${highlighted}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  function keydown(event: KeyboardEvent) {
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns }[event.key];
    // Left and right move the caret once something is typed.
    if (step !== undefined && (event.key === 'ArrowDown' || event.key === 'ArrowUp' || query === '')) {
      event.preventDefault();
      move(step);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (current) onPick(current.emoji);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
    }
  }

  onMount(() => {
    input.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!root.contains(target) && !ignore?.contains(target)) onClose(false);
    };
    window.addEventListener('pointerdown', outside, true);
    return () => window.removeEventListener('pointerdown', outside, true);
  });
</script>

<div class="picker {placement}" role="dialog" aria-label="Pick a reaction" bind:this={root}>
  <label class="search">
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2.2"
      stroke-linecap="square"
      aria-hidden="true"
    >
      <circle cx="10" cy="10" r="6.5" /><path d="M15 15l6 6" />
    </svg>
    <input
      bind:this={input}
      bind:value={query}
      oninput={() => {
        highlighted = 0;
      }}
      onkeydown={keydown}
      type="search"
      placeholder="Search emoji"
      aria-label="Search emoji"
      aria-controls={id}
      aria-activedescendant={current ? `${id}-${highlighted}` : undefined}
      autocomplete="off"
      spellcheck="false"
    />
  </label>
  <p class="label" aria-live="polite">
    {query.trim() ? `${results.length} ${results.length === 1 ? 'match' : 'matches'}` : 'All reactions'}
  </p>
  <div class="scroll">
    {#if results.length}
      <div class="grid" {id} role="listbox" aria-label="Emoji" bind:this={grid}>
        {#each results as choice, index (choice.emoji)}
          <button
            type="button"
            role="option"
            tabindex="-1"
            id="{id}-{index}"
            data-index={index}
            aria-selected={index === highlighted}
            aria-label={choice.name}
            title={choice.name}
            class:mine={chosen.has(choice.emoji)}
            onpointerenter={() => {
              highlighted = index;
            }}
            onclick={() => onPick(choice.emoji)}
          >
            {choice.emoji}
          </button>
        {/each}
      </div>
    {:else}
      <p class="none">No emoji match “{query.trim()}”. Try a word like heart, party or yes.</p>
    {/if}
  </div>
  <p class="preview" aria-hidden="true">
    {#if current}<span class="glyph">{current.emoji}</span><span class="name">{current.name}</span>{/if}
  </p>
</div>

<style>
  .picker {
    position: absolute;
    right: 0;
    z-index: 5;
    width: 360px;
    display: flex;
    flex-direction: column;
    background: var(--panel);
    border: 2px solid var(--acc);
    box-shadow: 6px 6px 0 color-mix(in srgb, var(--ink) 18%, transparent);
  }
  .above {
    bottom: calc(100% + 26px);
  }
  .below {
    top: 24px;
  }
  .search {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 10px 10px 0;
    padding: 0 10px;
    height: 40px;
    border: 1px solid var(--line);
    background: var(--bg);
    color: var(--mute);
  }
  .search:focus-within {
    border-color: var(--acc);
  }
  input {
    flex: 1;
    height: 38px;
    border: 0;
    padding: 0;
    background: transparent;
    color: var(--ink);
    font: inherit;
    font-size: 15px;
    outline: none;
  }
  input::placeholder {
    color: var(--mute);
  }
  input::-webkit-search-cancel-button {
    display: none;
  }
  .label {
    margin: 10px 12px 4px;
    font-size: 13px;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--mute);
  }
  .scroll {
    height: 212px;
    overflow-y: auto;
    padding: 0 8px 8px;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(8, minmax(0, 1fr));
    gap: 2px;
  }
  .grid button {
    height: 40px;
    padding: 0;
    font-size: 22px;
    line-height: 1;
    background: transparent;
    border: 1px solid transparent;
  }
  .grid button[aria-selected='true'] {
    background: var(--soft);
  }
  .grid button.mine {
    border-color: var(--acc);
  }
  .none {
    margin: 24px 4px;
    font-size: 15px;
    color: var(--mute);
  }
  .preview {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 46px;
    padding: 0 12px;
    border-top: 1px solid var(--line);
    font-size: 15px;
    font-weight: 700;
  }
  .glyph {
    font-size: 24px;
    line-height: 1;
  }
  .name {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  @media (max-width: 640px) {
    .picker {
      position: fixed;
      left: 0;
      right: 0;
      bottom: 0;
      top: auto;
      width: auto;
      border-width: 2px 0 0;
      padding-bottom: env(safe-area-inset-bottom);
    }
    .scroll {
      height: min(260px, 40vh);
    }
  }
</style>
