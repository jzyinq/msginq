<script lang="ts">
  import type { ImageLink } from './format';

  // An outside image is fetched only when the reader asks: its host sees
  // whoever loads it. Images on this app's server load when scrolled into view.
  let { link }: { link: ImageLink } = $props();
  let requested = $state(false);
  let status = $state<'loading' | 'shown' | 'failed'>('loading');
  const active = $derived(link.hosted || requested);
  const alt = $derived(link.hosted ? 'Shared image' : `Image from ${link.host}`);
  let viewer = $state<HTMLDialogElement>();
</script>

<div class="image">
  {#if !active}
    <span class="source" title={link.href}>Image from <b>{link.host}</b></span>
    <button
      type="button"
      class="quiet"
      onclick={() => {
        requested = true;
      }}
    >
      Load image
    </button>
    <span class="warning">Loading shows your IP address to {link.host}.</span>
  {:else if status === 'failed'}
    <span class="source" title={link.href}>
      {#if link.hosted}Image no longer available.{:else}Couldn't load the image from <b>{link.host}</b>.{/if}
    </span>
  {:else}
    <button
      type="button"
      class="open"
      aria-label={`View ${alt.toLowerCase()} larger`}
      onclick={() => viewer?.showModal()}
    >
      <img
        src={link.href}
        {alt}
        loading="lazy"
        referrerpolicy="no-referrer"
        class:loading={status === 'loading'}
        onload={() => {
          status = 'shown';
        }}
        onerror={() => {
          status = 'failed';
        }}
      />
    </button>
    <!-- Clicking the dark area around the image closes it. -->
    <dialog
      bind:this={viewer}
      aria-label={alt}
      onclick={(event) => {
        if (event.target === viewer) viewer?.close();
      }}
    >
      <img src={link.href} {alt} loading="lazy" referrerpolicy="no-referrer" />
      <div class="actions">
        <a href={link.href} target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">Open in new tab</a>
        <button type="button" class="quiet" onclick={() => viewer?.close()}>Close</button>
      </div>
    </dialog>
    {#if status === 'loading'}<span class="source wide">
        {#if link.hosted}Loading image…{:else}Loading image from <b>{link.host}</b>…{/if}
      </span>{/if}
  {/if}
</div>

<style>
  .image {
    display: grid;
    grid-template-columns: auto auto;
    justify-content: start;
    align-items: center;
    gap: 4px 12px;
    max-width: 100%;
    margin-top: 4px;
    padding: 8px 14px;
    background: var(--panel);
    border: 1px dashed var(--line);
  }
  .source {
    overflow-wrap: anywhere;
  }
  .wide,
  .image > .source:only-child {
    grid-column: 1 / -1;
  }
  .quiet {
    padding: 0 14px;
  }
  .warning {
    grid-column: 1 / -1;
    font-size: 14px;
    color: var(--mute);
  }
  .open {
    display: block;
    grid-column: 1 / -1;
    padding: 0;
    cursor: zoom-in;
  }
  .open img {
    display: block;
    max-width: 100%;
    max-height: 320px;
  }
  /* Hidden but laid out: a lazy image with display:none is never fetched. */
  img.loading {
    visibility: hidden;
    width: 1px;
    height: 1px;
  }
  dialog {
    margin: auto;
    max-width: calc(100vw - 32px);
    max-height: calc(100dvh - 32px);
    padding: 12px;
    background: var(--panel);
    color: var(--ink);
    border: 2px solid var(--line);
  }
  dialog::backdrop {
    background: color-mix(in srgb, #000 80%, transparent);
  }
  dialog img {
    display: block;
    max-width: 100%;
    max-height: calc(100dvh - 120px);
    margin: 0 auto;
  }
  .actions {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    padding-top: 10px;
  }
  .actions a {
    text-decoration: underline;
  }
  .actions .quiet {
    padding: 0 16px;
  }
</style>
