<script lang="ts">
  import { onMount } from 'svelte';
  import { decodeInvite, type InviteLink } from '@msginq/protocol';
  import { createRoomSession, type RoomDiagnostics, type RoomSession, type RoomView, type SavedRoom } from './room/session';
  import { createWebSocketSignaling } from './rtc/signaling';
  import { avatarColor } from './ui/avatar';
  import { copyText } from './ui/clipboard';
  import { connectionTrouble, formatDiagnostics } from './ui/connection';
  import ConnectionDetails from './ui/ConnectionDetails.svelte';
  import Conversation from './ui/Conversation.svelte';
  import { entryFailure, type EntryFailure } from './ui/entry-state';
  import { createPresenceNotes, type PresenceNote } from './ui/notes';
  import RoomMenu from './ui/RoomMenu.svelte';
  import { claimRoom, loadRoom, saveRoom } from './ui/saved-room';

  // home: nothing opened yet, or the creator's own room. A room is opened on
  // the first copy or message, so that visits alone create nothing.
  type Screen = 'home' | 'joining' | 'joined' | 'failed' | 'over';

  let screen = $state<Screen>(location.hash || loadRoom() ? 'joining' : 'home');
  let session = $state.raw<RoomSession | null>(null);
  let view = $state.raw<RoomView | null>(null);
  let notes = $state.raw<readonly PresenceNote[]>([]);
  let failure = $state.raw<EntryFailure | null>(null);
  let ending = $state<'left' | 'ended' | 'lost'>('ended');
  let started = $state(false);
  let copied = $state(false);
  let opening = $state(false);
  let link = $state('');
  let draft = $state('');
  let menuOpen = $state(false);
  let toast = $state('');
  let menuArea = $state<HTMLElement>();
  // Connections take a moment to come up, so only lasting trouble is shown.
  let trouble = $state('');
  let lastDetails: RoomDiagnostics | undefined;
  let returning = $state(loadRoom() !== null);
  let hostAway = $state(false);
  let invite = $state.raw<InviteLink | null>(null);
  let inviteHash = '';
  let attempt = 0;
  let unsubscribe: (() => void) | undefined;
  let roomReady: Promise<RoomSession> | undefined;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;

  const people = $derived((view?.people ?? []).filter((person) => !person.left));
  const others = $derived(people.filter((person) => person.memberId !== view?.selfId));
  const creator = $derived(screen === 'home');
  const inRoom = $derived(screen === 'joined' || (creator && started));
  const alone = $derived(creator && others.length === 0);
  const full = $derived(people.length >= 6);
  // Once someone has joined, a message needs someone there to receive it.
  const deserted = $derived(alone && view !== null && !view.composerAvailable && notes.length > 0);
  const hint = $derived(
    deserted ? 'Everyone has left'
      : alone ? 'Leave a first message…' : 'Message');

  const currentTrouble = $derived(inRoom ? connectionTrouble(view) : '');
  const troubled = $derived(currentTrouble !== '');
  $effect(() => {
    if (!troubled) {
      trouble = '';
      return;
    }
    const timer = setTimeout(() => { trouble = currentTrouble; }, 3000);
    return () => clearTimeout(timer);
  });
  $effect(() => { if (trouble && currentTrouble) trouble = currentTrouble; });
  const readDetails = () => {
    const details = session?.diagnostics() ?? lastDetails;
    return details ? formatDiagnostics(details) : 'No connection was made.';
  };

  function notify(message: string) {
    clearTimeout(toastTimer);
    toast = message;
    toastTimer = setTimeout(() => { toast = ''; }, 3200);
  }

  // A guest's link stays in the address bar, so that a refresh joins again.
  function keepHash(hash: string) {
    inviteHash = hash;
    history.replaceState(null, '', location.pathname + location.search + hash);
  }

  function disposeSession() {
    attempt++;
    unsubscribe?.();
    unsubscribe = undefined;
    if (session) void session.leave().catch(() => {});
    session = null;
    roomReady = undefined;
    view = null;
    notes = [];
    started = copied = opening = menuOpen = hostAway = false;
    link = '';
  }

  function finish(kind: typeof ending) {
    disposeSession();
    draft = '';
    ending = kind;
    if (kind !== 'lost') keepHash('');
    screen = 'over';
  }

  function goHome() {
    disposeSession();
    keepHash('');
    invite = null;
    screen = 'home';
  }

  function connect(onChange: (next: RoomView) => void, restored = false): RoomSession {
    disposeSession();
    const owner = attempt;
    let claimed = restored;
    const url = new URL('/signal', location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const created = createRoomSession({
      signaling: createWebSocketSignaling({ url: url.href }),
      baseUrl: new URL('/', location.href).href,
      onSave: (saved) => {
        if (saved && !claimed) {
          claimed = true;
          void claimRoom(saved);
        }
        saveRoom(saved, saved?.role === 'guest' ? inviteHash : '');
      },
    });
    const trackPresence = createPresenceNotes(restored);
    session = created;
    unsubscribe = created.subscribe((next) => {
      if (owner !== attempt) return;
      view = next;
      // Kept for the failure screens, because an ended room clears itself.
      if (next.state !== 'ended') lastDetails = created.diagnostics();
      notes = trackPresence(next);
      onChange(next);
    });
    return created;
  }

  const broken = (next: RoomView) => ['offline', 'error', 'full', 'no-conversation'].includes(next.state);

  function hostChanged(next: RoomView) {
    if (next.state === 'ended' || next.state === 'no-conversation') finish('ended');
    else if (broken(next)) finish('lost');
  }

  function guestChanged(current: RoomView) {
    if (current.state === 'connected') screen = 'joined';
    hostAway = current.error === 'host-away';
    if (screen === 'joined') {
      if (current.error === 'connection-lost') finish('lost');
      else if (current.state === 'ended' || current.state === 'no-conversation') finish('ended');
      else if (broken(current)) finish('lost');
    } else if (current.state === 'ended' || broken(current)) {
      fail(entryFailure(current.state, current.error));
    }
  }

  /** Returns to the room this tab was in before a refresh. */
  async function returnToRoom(saved: SavedRoom, hash: string): Promise<boolean> {
    const owner = attempt;
    const next = hash ? await decodeInvite(hash) : null;
    if (!await claimRoom(saved) || owner !== attempt) return false;
    const host = saved.role === 'creator';
    if (hash) keepHash(hash);
    invite = next;
    const room = connect(host ? hostChanged : guestChanged, true);
    try {
      await room.restore(saved, next);
    } catch {
      disposeSession();
      return false;
    }
    if (session !== room) return true;
    if (host) {
      roomReady = Promise.resolve(room);
      link = saved.link ?? '';
      started = copied = true;
      screen = 'home';
    } else {
      screen = 'joined';
    }
    return true;
  }

  function openRoom(): Promise<RoomSession> {
    roomReady ??= (async () => {
      let admitted = false;
      const created = connect((next) => {
        if (next.state === 'waiting') admitted = true;
        if (admitted) hostChanged(next);
      });
      opening = true;
      const owner = attempt;
      try {
        await created.enter(null);
        if (owner !== attempt || created.view().state !== 'waiting') throw new Error('room did not open');
        link = created.invite().url;
        return created;
      } catch (error) {
        if (owner === attempt) disposeSession();
        throw error;
      } finally {
        if (owner === attempt) opening = false;
      }
    })();
    return roomReady;
  }

  async function copyInvite(replace = false) {
    const url = openRoom().then(async (room) => {
      if (replace) link = (await room.replaceInvite()).url;
      return link;
    });
    const done = copyText(url);
    try {
      await url;
    } catch {
      notify('Couldn’t open a room. Check your connection and try again.');
      return;
    }
    started = true;
    if (await done) {
      copied = true;
      menuOpen = false;
      notify(replace ? 'New link copied. The old one no longer works.' : 'Link copied. Anyone who has it can join.');
    } else {
      menuOpen = true;
      notify('Couldn’t copy. Select the link in the menu instead.');
    }
  }

  async function send(text: string) {
    const room = creator ? await openRoom() : session;
    if (!room) throw new Error('no room');
    started = true;
    await room.send(text);
  }

  function fail(reason: EntryFailure) {
    disposeSession();
    if (!reason.retry) keepHash('');
    failure = reason;
    screen = 'failed';
  }

  // Long enough for the server to notice that the host's phone has gone quiet.
  const joinTimeoutMs = 35_000;

  async function join(next: InviteLink) {
    invite = next;
    screen = 'joining';
    const room = connect(guestChanged);
    const owner = attempt;
    let remaining = joinTimeoutMs;
    const timer = setInterval(() => {
      if (owner !== attempt || screen !== 'joining') clearInterval(timer);
      // Waiting for an absent host is fine. Getting no answer is not.
      else if (hostAway) remaining = joinTimeoutMs;
      else if ((remaining -= 1_000) <= 0) fail(entryFailure('offline'));
    }, 1_000);
    try {
      await room.enter(next);
    } catch {
      if (owner === attempt) fail(entryFailure('error'));
    }
  }

  async function openHash(hash: string) {
    disposeSession();
    keepHash(hash);
    screen = 'joining';
    const owner = attempt;
    const decoded = await Promise.resolve(decodeInvite(hash)).catch(() => null);
    if (owner !== attempt) return;
    if (decoded) await join(decoded);
    else fail({ title: 'This link doesn’t work', message: 'Part of it may be missing. Copy the whole link and try again.', retry: false });
  }

  // Opening an invite in a tab that already shows the app changes only the
  // fragment, so the browser does not load the page again.
  function hashChanged() {
    const hash = location.hash;
    if (!hash || hash === inviteHash) return;
    if (link && hash === new URL(link).hash) {
      keepHash('');
      notify('That’s the link to this room. Send it to someone else.');
      return;
    }
    if (inRoom && !window.confirm(creator
      ? 'Open this invitation? Your current room will end for everyone.'
      : 'Open this invitation? You will leave your current room.')) {
      keepHash(inviteHash);
      return;
    }
    draft = '';
    void openHash(hash);
  }

  onMount(() => {
    void (async () => {
      const stored = loadRoom();
      const hash = location.hash;
      if (stored && (!hash || hash === stored.hash)) {
        screen = 'joining';
        returning = true;
        const returned = await returnToRoom(stored.room, stored.hash);
        returning = false;
        if (returned) return;
      }
      saveRoom(null, '');
      if (hash) void openHash(hash);
      else screen = 'home';
    })();
    const listeners = new AbortController();
    const { signal } = listeners;
    window.addEventListener('hashchange', hashChanged, { signal });
    window.addEventListener('pagehide', () => session?.closing(), { signal });
    // Firefox drops messages sent any later than this.
    window.addEventListener('beforeunload', () => session?.closing(), { signal });
    // Phones pause pages in the background, and the connections die unnoticed.
    document.addEventListener('visibilitychange', () => { if (!document.hidden) session?.wake(); }, { signal });
    window.addEventListener('online', () => session?.wake(), { signal });
    // A page restored from the back/forward cache has lost its connections.
    window.addEventListener('pageshow', (event) => { if (event.persisted) location.reload(); }, { signal });
    window.addEventListener('pointerdown', (event) => {
      if (menuOpen && !menuArea?.contains(event.target as Node)) menuOpen = false;
    }, { signal });
    window.addEventListener('keydown', (event) => { if (event.key === 'Escape') menuOpen = false; }, { signal });
    return () => {
      listeners.abort();
      disposeSession();
    };
  });
</script>

<svelte:head><meta name="description" content="Private chat for up to six people. No accounts, and nothing left behind." /></svelte:head>

<div class="app">
  <header>
    {#if inRoom}
      <div class="people" role="group" aria-label="{people.length} of 6 people in this room">
        {#each people as person (person.memberId)}
          {@const self = person.memberId === view?.selfId}
          <span class="avatar" class:self class:away={!self && person.presence !== 'online'} title={self ? 'You' : person.alias}
            style:background={self ? null : avatarColor(person.memberId)}>{self ? 'Y' : person.alias[0]}</span>
        {/each}
        <span class="count">{people.length} of 6</span>
      </div>
      {#if creator && !alone}
        <button type="button" class="primary copy" disabled={full} onclick={() => void copyInvite()}>{full ? 'Full' : 'Copy link'}</button>
      {/if}
      <div bind:this={menuArea}>
        <button type="button" class="quiet more" aria-label="Room menu" aria-expanded={menuOpen} aria-controls="room-menu" onclick={() => { menuOpen = !menuOpen; }}>
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" fill="currentColor"><circle cx="4" cy="10" r="1.8" /><circle cx="10" cy="10" r="1.8" /><circle cx="16" cy="10" r="1.8" /></svg>
        </button>
        {#if menuOpen}
          <RoomMenu {people} selfId={view?.selfId} {creator} {link} {readDetails} onReplace={() => void copyInvite(true)} onLeave={() => finish(creator ? 'ended' : 'left')} />
        {/if}
      </div>
    {/if}
  </header>
  {#if trouble}<p class="trouble rise" role="status"><span></span>{trouble}</p>{/if}

  {#if screen === 'joining'}
    <main class="center" role="status">
      <span class="ring"></span>
      <h1>{returning ? 'Back to your room' : hostAway ? 'Waiting for the host' : 'Taking you in'}</h1>
      <p>{returning ? 'One moment.' : hostAway ? 'They’ve stepped away. You’ll join as soon as they’re back.' : 'No account, no name needed.'}</p>
    </main>
  {:else if screen === 'failed' && failure}
    <main class="center rise" role="alert">
      <h1>{failure.title}</h1>
      <p>{failure.message}</p>
      {#if failure.retry && invite}<button type="button" class="primary" onclick={() => { if (invite) void join(invite); }}>Try again</button>{/if}
      <button type="button" class={failure.retry ? 'quiet alternative' : 'primary'} onclick={goHome}>Open your own room</button>
      {#if failure.retry}<ConnectionDetails read={readDetails} />{/if}
    </main>
  {:else if screen === 'over'}
    <main class="center rise" role="status">
      <h1>{ending === 'left' ? 'You’ve left.' : ending === 'lost' ? 'Connection lost' : 'All gone.'}</h1>
      <p>{ending === 'left' ? 'Your copy of the conversation is gone too.' : ending === 'lost' ? 'You were away too long, so the messages on this device were cleared.' : 'The room is closed, and every message in it has disappeared.'}</p>
      {#if ending === 'lost' && invite}<button type="button" class="primary" onclick={() => { if (invite) void join(invite); }}>Join again</button>{/if}
      <button type="button" class={ending === 'lost' && invite ? 'quiet alternative' : 'primary'} onclick={goHome}>Open a new room</button>
      {#if ending === 'lost'}<ConnectionDetails read={readDetails} />{/if}
    </main>
  {:else}
    <Conversation {view} {notes} {hint} canSend={!opening && (view ? view.composerAvailable : creator)} bind:draft
      onSend={send} onTyping={(typing) => session?.setTyping(typing)} onViewed={(id, author) => session?.markViewed(id, author)}>
      {#if started && alone}
        <section class="prompt rise">
          <h2>{deserted ? 'Everyone has left.' : copied ? 'Now send it.' : 'Your room is open.'}</h2>
          <p>{copied ? 'Same link for everyone. They’ll appear here when they open it.' : 'Copy the link, send it to your people, and talk.'}</p>
          <button type="button" class="primary" onclick={() => void copyInvite()}>{copied ? 'Copy link again' : 'Copy invite link'}</button>
        </section>
      {/if}
    </Conversation>
    <section class="intro" class:gone={!creator || started} inert={!creator || started}>
      <h1>
        <svg aria-hidden="true" viewBox="0 0 26 26"><path d="M13 2a11 11 0 1 1-5.6 20.5L2.6 24l1.3-5A11 11 0 0 1 13 2Z" fill="var(--acc)" /><circle cx="13" cy="11.5" r="2.6" fill="var(--on)" /><path d="M11.8 12h2.4l1 5.5h-4.4Z" fill="var(--on)" /></svg>
        msg.inq.pm
      </h1>
      <p>Private chat for up to six people. No accounts, and nothing left behind when you’re done.</p>
      <button type="button" class="primary" disabled={opening} onclick={() => void copyInvite()}>
        <svg aria-hidden="true" width="22" height="22" viewBox="0 0 22 22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 13a4 4 0 0 0 5.7 0l3.5-3.5a4 4 0 0 0-5.7-5.7L11.3 5" /><path d="M13 9a4 4 0 0 0-5.7 0l-3.5 3.5a4 4 0 0 0 5.7 5.7L10.7 17" /></svg>
        Copy invite link
      </button>
    </section>
  {/if}

  <div class="toasts" role="status" aria-live="polite">{#if toast}<div class="toast rise">{toast}</div>{/if}</div>
</div>

<style>
  .app { position:relative; height:100dvh; display:flex; flex-direction:column; overflow:hidden; }
  header { flex:none; min-height:68px; display:flex; align-items:center; justify-content:flex-end; gap:8px; padding:12px 24px; }
  .people { display:flex; align-items:center; }
  .avatar { width:34px; height:34px; margin-left:-6px; border-radius:50%; border:2px solid var(--bg); display:grid; place-items:center; font-size:14px; font-weight:600; color:#1c211e; animation:pop .36s cubic-bezier(.2,1.4,.4,1); transition:opacity .2s; }
  .self { background:var(--acc); color:var(--on); }
  .away { opacity:.45; }
  .count { margin:0 8px 0 12px; font-size:14px; color:var(--mute); white-space:nowrap; }
  .copy { height:44px; padding:0 18px; }
  .more { width:44px; border-radius:50%; display:grid; place-items:center; }
  .trouble { flex:none; align-self:center; max-width:calc(100% - 32px); display:flex; align-items:center; gap:10px; padding:8px 16px; border-radius:18px; background:var(--panel); border:1px solid var(--line); font-size:14px; }
  .trouble span { flex:none; width:8px; height:8px; border-radius:50%; background:#e0a030; animation:breathe 1.8s infinite; }
  .center { flex:1; display:grid; place-content:center; justify-items:center; gap:16px; padding:24px 24px 92px; text-align:center; }
  .center h1 { font-size:36px; line-height:1.1; font-weight:600; letter-spacing:-.03em; text-wrap:balance; }
  .center p { max-width:38ch; color:var(--mute); text-wrap:balance; }
  .alternative { padding:0 20px; }
  .ring { width:72px; height:72px; border-radius:50%; border:3px dashed var(--acc); animation:breathe 1.8s infinite; }
  .prompt { margin-bottom:auto; padding:20px 0; display:grid; justify-items:center; gap:8px; text-align:center; }
  .prompt h2 { font-size:28px; line-height:1.15; font-weight:600; letter-spacing:-.025em; }
  .prompt p { color:var(--mute); text-wrap:balance; }
  .prompt button { margin-top:8px; }
  .intro { position:absolute; inset:68px 16px 110px; display:grid; place-content:center; justify-items:center; gap:24px; text-align:center; transition:opacity .45s ease,translate .6s var(--ease),visibility .6s; }
  .intro.gone { opacity:0; visibility:hidden; translate:0 -56px; }
  .intro h1 { display:flex; align-items:center; gap:.3em; font-size:clamp(38px,8vw,58px); line-height:1.1; font-weight:600; letter-spacing:-.03em; }
  .intro h1 svg { width:1.55em; height:1.55em; flex:none; }
  .intro p { max-width:34ch; font-size:18px; color:var(--mute); text-wrap:balance; }
  .intro button { height:64px; padding:0 34px; border-radius:32px; font-size:19px; display:flex; align-items:center; gap:12px; }
  .toasts { position:absolute; z-index:6; top:72px; left:16px; right:16px; display:grid; justify-items:center; pointer-events:none; }
  .toast { padding:10px 20px; border-radius:22px; background:var(--ink); color:var(--bg); font-weight:500; text-align:center; }
  @media (max-width:600px) { header { padding-inline:12px; } .count { display:none; } }
</style>
