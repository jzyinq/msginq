<script lang="ts">
  import type { ImageLink } from './format';

  // Nothing is fetched until the reader asks: the host sees whoever loads it.
  let { link }: { link: ImageLink } = $props();
  let status = $state<'idle' | 'loading' | 'shown' | 'failed'>('idle');
</script>

<div class="image">
  {#if status === 'idle'}
    <span class="source" title={link.href}>Image from <b>{link.host}</b></span>
    <button type="button" class="quiet" onclick={() => { status = 'loading'; }}>Load image</button>
    <span class="warning">Loading shows your IP address to {link.host}.</span>
  {:else if status === 'failed'}
    <span class="source" title={link.href}>Couldn't load the image from <b>{link.host}</b>.</span>
  {:else}
    <a href={link.href} title={link.href} target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">
      <img src={link.href} alt={`Image from ${link.host}`} referrerpolicy="no-referrer" class:loading={status === 'loading'}
        onload={() => { status = 'shown'; }} onerror={() => { status = 'failed'; }} />
    </a>
    {#if status === 'loading'}<span class="source wide">Loading image from <b>{link.host}</b>…</span>{/if}
  {/if}
</div>

<style>
  .image { display:grid; grid-template-columns:auto auto; justify-content:start; align-items:center; gap:4px 12px; max-width:100%; margin-top:4px; padding:8px 14px; background:var(--panel); border:1px dashed var(--line); }
  .source { overflow-wrap:anywhere; }
  .wide, .image > .source:only-child { grid-column:1 / -1; }
  .quiet { padding:0 14px; }
  .warning { grid-column:1 / -1; font-size:14px; color:var(--mute); }
  a { display:block; grid-column:1 / -1; }
  img { display:block; max-width:100%; max-height:320px; }
  img.loading { display:none; }
</style>
