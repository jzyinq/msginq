<script lang="ts">
  import { onMount } from 'svelte';
  import { decodeInvite, type Invite } from '@msginq/protocol';
  import { createRoomSession, type RoomSession, type RoomView } from './room/session';
  import { createWebSocketSignaling } from './rtc/signaling';
  import Conversation from './ui/Conversation.svelte';
  import People from './ui/People.svelte';
  import InviteDialog from './ui/InviteDialog.svelte';
  import { entryFailure, openingMessageError } from './ui/entry-state';
  import { takeFragment } from './ui/fragment';

  let { consumeFragment }: { consumeFragment: () => string } = $props();
  let draft = $state('');
  let messageDraft = $state('');
  let entering = $state(false);
  let view = $state<RoomView | null>(null);
  let session = $state<RoomSession | null>(null);
  let invalidInvite = $state(false);
  let decoding = $state(true);
  let theme = $state<'light' | 'dark' | 'system'>('system');
  let unsubscribe: (() => void) | undefined;
  let mounted = false;
  let attempt = 0;
  let pendingInvite = $state<Invite | null>(null);
  let guestLaunch = $state(false);
  let admitted = $state(false);
  let launchError = $state(false);
  let inviteOpen = $state(false);
  let invite = $state({ label: '', url: '' });
  let inviteError = $state('');
  let openingError = $state('');

  function openInvite() {
    if (!session || inviteOpen) return;
    try {
      invite = session.invite();
      inviteError = '';
      inviteOpen = true;
    } catch (error) {
      inviteError = error instanceof Error && error.message === 'Invitation capacity reached (256 per room).'
        ? error.message : 'Unable to create an invitation.';
    }
  }

  function setTheme(value: 'light' | 'dark' | 'system') {
    theme = value;
    if (value === 'system') {
      document.documentElement.removeAttribute('data-theme');
      try { localStorage.removeItem('theme'); } catch { /* storage is optional */ }
    } else {
      document.documentElement.dataset.theme = value;
      try { localStorage.setItem('theme', value); } catch { /* storage is optional */ }
    }
  }
  async function enter(nextInvite: Invite | null) {
    if (entering || !mounted) return;
    openingError = nextInvite ? '' : openingMessageError(draft);
    if (openingError) return;
    entering = true;
    const owner = ++attempt;
    const previous = session;
    unsubscribe?.();
    unsubscribe = undefined;
    session = null;
    if (previous) void previous.leave().catch(() => {});
    launchError = false;
    admitted = false;
    try {
      const url = new URL('/signal', window.location.href);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      const current = createRoomSession({
        signaling: createWebSocketSignaling({ url: url.href }),
        baseUrl: new URL('/', window.location.href).href,
        openingMessage: nextInvite ? '' : draft,
      });
      session = current;
      unsubscribe = current.subscribe((next) => {
        if (!mounted || owner !== attempt) return;
        view = next;
        if ((next.role === 'creator' && (next.state === 'waiting' || next.state === 'connected')) ||
            (next.role === 'guest' && next.state === 'connected')) {
          admitted = true;
          if (next.role === 'creator') draft = '';
          else pendingInvite = null;
        }
        if (next.state === 'no-conversation' || next.error === 'invite-used' || next.error === 'guest-key-used') {
          pendingInvite = null;
        }
        if (next.state === 'ended') {
          if (admitted) draft = '';
          messageDraft = '';
          pendingInvite = null;
          inviteOpen = false;
          invite = { label: '', url: '' };
          inviteError = '';
          openingError = '';
        }
        // Guest enter may already have returned, and a failed creator entry
        // may remain pending. A new attempt will dispose this session.
        if (!admitted && (next.state === 'offline' || next.state === 'error' ||
            next.state === 'full' || next.state === 'no-conversation')) entering = false;
      });
      await current.enter(nextInvite);
    } catch {
      if (mounted && owner === attempt) {
        unsubscribe?.();
        unsubscribe = undefined;
        const failed = session;
        session = null;
        view = null;
        launchError = true;
        if (failed) void failed.leave().catch(() => {});
      }
    } finally {
      if (mounted && owner === attempt) entering = false;
    }
  }
  async function join(fragment: string) {
    const owner = ++attempt;
    guestLaunch = true;
    decoding = true;
    try {
      const parsed = await decodeInvite(fragment);
      if (!mounted || owner !== attempt) return;
      if (!parsed) invalidInvite = true;
      else {
        pendingInvite = parsed;
        decoding = false;
        await enter(parsed);
      }
    } catch {
      if (mounted && owner === attempt) launchError = true;
    } finally {
      if (mounted && owner === attempt) decoding = false;
    }
  }
  // Opening an invite in a tab that already shows the app changes only the
  // fragment, so the browser does not load the page again.
  function openInviteFromAddressBar() {
    const fragment = takeFragment(window.location, window.history);
    if (!fragment) return;
    const inRoom = admitted && view && ['waiting', 'connected', 'reconnecting'].includes(view.state);
    if (inRoom && !window.confirm(view?.role === 'creator'
      ? 'Open this invitation? Your current conversation will end for everyone.'
      : 'Open this invitation? You will leave your current conversation.')) return;
    unsubscribe?.();
    unsubscribe = undefined;
    if (session) void session.leave().catch(() => {});
    session = null;
    view = null;
    entering = false;
    admitted = false;
    invalidInvite = false;
    launchError = false;
    pendingInvite = null;
    messageDraft = '';
    inviteOpen = false;
    invite = { label: '', url: '' };
    inviteError = '';
    openingError = '';
    void join(fragment);
  }
  onMount(() => {
    mounted = true;
    const fragment = consumeFragment();
    try {
      const saved = localStorage.getItem('theme');
      if (saved === 'light' || saved === 'dark') setTheme(saved);
    } catch { /* storage is optional */ }
    if (fragment) void join(fragment);
    else decoding = false;
    window.addEventListener('hashchange', openInviteFromAddressBar);
    return () => {
      window.removeEventListener('hashchange', openInviteFromAddressBar);
      mounted = false;
      attempt++;
      unsubscribe?.();
      if (session) void session.leave().catch(() => {});
    };
  });
</script>

<svelte:head><meta name="description" content="A private, temporary conversation." /></svelte:head>
<div class="frame">
  <div class="theme-controls" role="group" aria-label="Color theme">
    {#each ['system', 'light', 'dark'] as choice}
      <button aria-pressed={theme === choice} onclick={() => setTheme(choice as 'system' | 'light' | 'dark')}>{choice}</button>
    {/each}
  </div>
  <main class="app">
    <header><span class="wordmark"><span class="mark">✳</span> msg.inq.pm</span><span class="eyebrow">a temporary conversation</span></header>
    {#if invalidInvite}
      <section class="panel" role="alert"><h1>Invalid invitation</h1><p>This invitation link is malformed.</p></section>
    {:else if launchError || (view && (view.state === 'offline' || view.state === 'error' || view.state === 'full' || view.state === 'no-conversation'))}
      {@const failure = entryFailure(view?.state ?? 'error', view?.error)}
      <section class="panel" role="alert">
        <h1>{failure.title}</h1><p>{failure.message}</p>
        {#if failure.retry && !admitted && (!guestLaunch || pendingInvite)}
          {#if !guestLaunch}
            <label for="retry-opening">Opening message <span>(optional)</span></label>
            <textarea id="retry-opening" bind:value={draft} rows="5"></textarea>
            {#if openingError}<p role="alert">{openingError}</p>{/if}
          {/if}
          <button type="button" disabled={entering} onclick={() => void enter(pendingInvite)}>Try again</button>
        {/if}
      </section>
    {:else if !view}
      {#if decoding}
        <section class="panel" aria-live="polite"><h1>Joining…</h1></section>
      {:else}
        <section class="welcome"><div><p class="eyebrow">Private by design</p><h1>A little space to talk.</h1><p>Start a temporary conversation. Your messages stay in this room.</p></div>
          <form class="create-form" onsubmit={(event) => { event.preventDefault(); void enter(null); }}>
            <label for="opening">Opening message <span>(optional)</span></label>
            <textarea id="opening" bind:value={draft} rows="5" placeholder="What would you like to say?"></textarea>
            {#if openingError}<p role="alert">{openingError}</p>{/if}
            <button class="primary" type="submit">Create conversation</button>
          </form>
        </section>
      {/if}
    {:else if view.state === 'idle' || view.state === 'creating' || view.state === 'joining' || (view.state === 'reconnecting' && !admitted)}
      <section class="panel" role="status"><h1>{view.state === 'creating' ? 'Creating…' : view.state === 'joining' || guestLaunch ? 'Joining…' : 'Starting…'}</h1></section>
    {:else if view.state === 'ended'}
      <section class="panel" role="status"><h1>Conversation ended</h1><p>This conversation is no longer available.</p></section>
    {:else}
      <section class="room"><div class="room-heading"><h1>Conversation</h1><p role="status">{view.state === 'waiting' ? 'Waiting for someone to join' : view.state === 'reconnecting' ? 'Reconnecting…' : view.state}</p>
        <div class="room-actions" role="group" aria-label="Conversation actions">
          {#if session && view.role === 'creator'}<button type="button" onclick={openInvite}>New single-use invite</button>{/if}
          {#if session}<button onclick={() => { if (window.confirm(messageDraft.trim() ? 'Discard your draft and leave this conversation?' : 'Leave this conversation?')) void session?.leave(); }}>{view.role === 'creator' ? 'End conversation' : 'Leave conversation'}</button>{/if}
        </div>
        {#if inviteError}<p role="alert">{inviteError}</p>{/if}
        </div>
        {#if session}<div class="room-grid"><Conversation {view} {session} bind:draft={messageDraft} /><People {view} /></div>{/if}
      </section>
      {#if view.role === 'creator'}<InviteDialog open={inviteOpen} label={invite.label} url={invite.url} onClose={() => { inviteOpen = false; invite = { label: '', url: '' }; }} />{/if}
    {/if}
  </main>
</div>

<style>
  .room-heading { padding:24px; }
  .room-heading h1 { font-size:1.55rem; }
  .room-actions { display:flex; flex-wrap:wrap; gap:8px; }
  .room-grid { display:grid; grid-template-columns:minmax(0,1fr) 248px; border-top:2px solid var(--line); }
  @media(max-width:700px) { .room-grid { grid-template-columns:1fr; } }
</style>
