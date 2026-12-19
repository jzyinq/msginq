<script lang="ts">
  import { onMount } from 'svelte';
  import { decodeInvite, maxRoomSize, type InviteLink } from '@msginq/protocol';
  import {
    createRoomSession,
    type RoomDiagnostics,
    type RoomSession,
    type RoomView,
    type SavedRoom,
  } from './room/session';
  import { createWebSocketSignaling } from './rtc/signaling';
  import { avatarColors } from './ui/avatar';
  import { copyText } from './ui/clipboard';
  import { connectionTrouble, formatDiagnostics } from './ui/connection';
  import ConnectionDetails from './ui/ConnectionDetails.svelte';
  import Conversation from './ui/Conversation.svelte';
  import { entryFailure, type EntryFailure } from './ui/entry-state';
  import { createPresenceNotes, type PresenceNote } from './ui/notes';
  import RoomMenu from './ui/RoomMenu.svelte';
  import { claimRoom, loadRoom, saveRoom } from './ui/saved-room';
  import { canShareLinks, shareLink } from './ui/share';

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
  let shared = $state(false);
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
  const me = $derived(people.find((person) => person.memberId === view?.selfId));
  const selfName = $derived(me?.alias);
  const rename = (name: string) => session?.setNickname(name);
  const creator = $derived(screen === 'home');
  const inRoom = $derived(screen === 'joined' || (creator && started));
  const alone = $derived(creator && others.length === 0);
  const full = $derived(people.length >= maxRoomSize);
  // You come first, as on the intro, so narrow screens that show only the
  // first few people always show you.
  const seated = $derived([
    ...people.filter((person) => person.memberId === view?.selfId),
    ...people.filter((person) => person.memberId !== view?.selfId),
  ]);
  const colors = $derived(
    avatarColors(
      (view?.people ?? []).filter((person) => person.memberId !== view?.selfId).map((person) => person.memberId),
    ),
  );
  // Once someone has joined, a message needs someone there to receive it.
  const deserted = $derived(alone && view !== null && !view.composerAvailable && notes.length > 0);
  const hint = $derived(deserted ? 'Everyone has left' : alone ? 'Leave a first message…' : 'Message');

  const currentTrouble = $derived(inRoom ? connectionTrouble(view) : '');
  const troubled = $derived(currentTrouble !== '');
  $effect(() => {
    if (!troubled) {
      trouble = '';
      return;
    }
    const timer = setTimeout(() => {
      trouble = currentTrouble;
    }, 3000);
    return () => clearTimeout(timer);
  });
  $effect(() => {
    if (trouble && currentTrouble) trouble = currentTrouble;
  });
  const readDetails = () => {
    const details = session?.diagnostics() ?? lastDetails;
    return details ? formatDiagnostics(details) : 'No connection was made.';
  };

  function notify(message: string) {
    clearTimeout(toastTimer);
    toast = message;
    toastTimer = setTimeout(() => {
      toast = '';
    }, 3200);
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
    started = copied = shared = opening = menuOpen = hostAway = false;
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
    if (!(await claimRoom(saved)) || owner !== attempt) return false;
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

  async function shareInvite() {
    try {
      await openRoom();
    } catch {
      notify('Couldn’t open a room. Check your connection and try again.');
      return;
    }
    const sharing = shareLink(link);
    started = true;
    const result = await sharing;
    if (result === 'shared') shared = true;
    // Opening the room can outlast the tap's permission to share. The link exists now, so a second tap works.
    else if (result === 'expired') notify('Your link is ready. Tap share again.');
    else if (result === 'failed') notify('Couldn’t share. Copy the link instead.');
  }

  async function send(text: string) {
    const room = creator ? await openRoom() : session;
    if (!room) throw new Error('no room');
    started = true;
    await room.send(text);
  }

  // Pasting an image on the start page opens the room, as sending does.
  async function uploadImage(image: Blob) {
    const room = creator ? await openRoom() : session;
    if (!room) throw new Error('no room');
    return room.uploadImage(image);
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
    else
      fail({
        title: 'This link doesn’t work',
        message: 'Part of it may be missing. Copy the whole link and try again.',
        retry: false,
      });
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
    if (
      inRoom &&
      !window.confirm(
        creator
          ? 'Open this invitation? Your current room will end for everyone.'
          : 'Open this invitation? You will leave your current room.',
      )
    ) {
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
    document.addEventListener(
      'visibilitychange',
      () => {
        if (!document.hidden) session?.wake();
      },
      { signal },
    );
    window.addEventListener('online', () => session?.wake(), { signal });
    // A page restored from the back/forward cache has lost its connections.
    window.addEventListener(
      'pageshow',
      (event) => {
        if (event.persisted) location.reload();
      },
      { signal },
    );
    window.addEventListener(
      'pointerdown',
      (event) => {
        if (menuOpen && !menuArea?.contains(event.target as Node)) menuOpen = false;
      },
      { signal },
    );
    window.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Escape') menuOpen = false;
      },
      { signal },
    );
    return () => {
      listeners.abort();
      disposeSession();
    };
  });
</script>

<svelte:head>
  <meta name="description" content="Private chat for up to twelve people. No accounts, and nothing left behind." />
</svelte:head>

{#snippet shareButton(size: number)}
  {#if canShareLinks}
    <button
      type="button"
      class="quiet share"
      aria-label="Share invite link"
      disabled={opening || full}
      onclick={() => void shareInvite()}
    >
      <svg aria-hidden="true" width={size} height={size} viewBox="0 0 20 20" fill="currentColor">
        <path d="M13 1h5v5h-5zM2 7.5h5v5H2zM13 14h5v5h-5z" />
        <path d="M6 9l8-5M6 11l8 5" stroke="currentColor" stroke-width="2" />
      </svg>
    </button>
  {/if}
{/snippet}

<div class="app">
  <header class:open={inRoom} class:sharing={canShareLinks && creator && !alone}>
    {#if inRoom}
      <div class="people" role="group" aria-label="{people.length} of {maxRoomSize} people in this room">
        {#each seated as person, index (person.memberId)}
          {@const self = person.memberId === view?.selfId}
          <span
            class="avatar seat"
            class:self
            class:away={!self && person.presence !== 'online'}
            title={`${self ? 'You' : person.alias}${person.role === 'creator' ? ' (host)' : ''}`}
            class:past3={index >= 3}
            class:past6={index >= 6}
            style:--tag={self ? null : colors.get(person.memberId)}
          >
            {self ? 'Y' : person.alias[0]}{#if person.role === 'creator'}<span class="host" aria-hidden="true">
                host
              </span>{/if}
          </span>
        {/each}
        {#each { length: Math.max(0, maxRoomSize - people.length) }}<span class="seat free" aria-hidden="true"
          ></span>{/each}
        <span class="count">{people.length} of {maxRoomSize}</span>
      </div>
      <div class="tools" bind:this={menuArea}>
        {#if creator && !alone}
          <button type="button" class="primary copy" disabled={full} onclick={() => void copyInvite()}>
            {#if full}Full{:else}Copy<span class="wide">&nbsp;link</span>{/if}
          </button>
          {@render shareButton(20)}
        {/if}
        <button
          type="button"
          class="quiet more"
          aria-label="Room menu"
          aria-expanded={menuOpen}
          aria-controls="room-menu"
          onclick={() => {
            menuOpen = !menuOpen;
          }}
        >
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" fill="currentColor">
            <path d="M2 4h16v2H2zM2 9h16v2H2zM2 14h16v2H2z" />
          </svg>
        </button>
        {#if menuOpen}
          <RoomMenu
            {people}
            {colors}
            selfId={view?.selfId}
            {creator}
            {link}
            {readDetails}
            onRename={rename}
            onReplace={() => void copyInvite(true)}
            onLeave={() => finish(creator ? 'ended' : 'left')}
          />
        {/if}
      </div>
    {/if}
  </header>
  {#if trouble}<p class="trouble rise" role="status"><span></span>{trouble}</p>{/if}

  {#if screen === 'joining'}
    <main class="center" role="status">
      <span class="cursor" aria-hidden="true"></span>
      <h1 class="display">{returning ? 'Back to your room' : hostAway ? 'Waiting for the host' : 'Taking you in'}</h1>
      <p>
        {returning
          ? 'One moment.'
          : hostAway
            ? 'They’ve stepped away. You’ll join as soon as they’re back.'
            : 'No account, no name needed.'}
      </p>
    </main>
  {:else if screen === 'failed' && failure}
    <main class="center rise" role="alert">
      <h1 class="display">{failure.title}</h1>
      <p>{failure.message}</p>
      {#if failure.retry && invite}<button
          type="button"
          class="primary"
          onclick={() => {
            if (invite) void join(invite);
          }}
        >
          Try again
        </button>{/if}
      <button type="button" class={failure.retry ? 'quiet alternative' : 'primary'} onclick={goHome}>
        Open your own room
      </button>
      {#if failure.retry}<ConnectionDetails read={readDetails} />{/if}
    </main>
  {:else if screen === 'over'}
    <main class="center rise" role="status">
      <h1 class="display">
        {ending === 'left' ? 'You’ve left.' : ending === 'lost' ? 'Connection lost' : 'All gone.'}
      </h1>
      <p>
        {ending === 'left'
          ? 'Your copy of the conversation is gone too.'
          : ending === 'lost'
            ? 'You were away too long, so the messages on this device were cleared.'
            : 'The room is closed, and every message in it has disappeared.'}
      </p>
      {#if ending === 'lost' && invite}<button
          type="button"
          class="primary"
          onclick={() => {
            if (invite) void join(invite);
          }}
        >
          Join again
        </button>{/if}
      <button type="button" class={ending === 'lost' && invite ? 'quiet alternative' : 'primary'} onclick={goHome}>
        Open a new room
      </button>
      {#if ending === 'lost'}<ConnectionDetails read={readDetails} />{/if}
    </main>
  {:else}
    <Conversation
      {view}
      {colors}
      {notes}
      {hint}
      {selfName}
      onRename={rename}
      canSend={!opening && (view ? view.composerAvailable : creator)}
      bind:draft
      onSend={send}
      onUploadImage={uploadImage}
      onReact={async (id, emoji, on) => session?.react(id, emoji, on)}
      onTyping={(typing) => session?.setTyping(typing)}
      onViewed={(id, author) => session?.markViewed(id, author)}
    >
      {#if started && alone}
        <section class="prompt rise">
          <h2 class="display">{deserted ? 'Everyone has left.' : copied ? 'Now send it.' : 'Your room is open.'}</h2>
          <p>
            {copied || shared
              ? 'Same link for everyone. They’ll appear here when they open it.'
              : 'Copy the link, send it to your people, and talk.'}
          </p>
          <div class="actions">
            <button type="button" class="primary" onclick={() => void copyInvite()}>
              {copied ? 'Copy link again' : 'Copy invite link'}
            </button>
            {@render shareButton(20)}
          </div>
        </section>
      {/if}
    </Conversation>
    <section class="intro" class:gone={!creator || started} inert={!creator || started}>
      <h1>msg.inq.pm</h1>
      <p>Private chat for up to twelve people. No accounts, and nothing left behind when you’re done.</p>
      <div class="sockets" role="img" aria-label="Twelve seats. The first one is yours.">
        <span class="yours">You</span>
        {#each { length: maxRoomSize - 1 }}<span>free</span>{/each}
      </div>
      <div class="actions">
        <button type="button" class="primary" disabled={opening} onclick={() => void copyInvite()}>
          Copy invite link
        </button>
        {@render shareButton(24)}
      </div>
    </section>
  {/if}

  <div class="toasts" role="status" aria-live="polite">
    {#if toast}<div class="toast rise">{toast}</div>{/if}
  </div>
</div>

<style>
  .app {
    position: relative;
    height: 100dvh;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  header {
    flex: none;
    min-height: 69px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 24px;
  }
  .open {
    border-bottom: 1px solid var(--line);
  }
  .people {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
  }
  .seat {
    flex: none;
    width: 28px;
    height: 28px;
    display: grid;
    place-items: center;
    border: 1px solid var(--tag);
    background: var(--tag);
    color: #14120f;
    font-size: 16px;
    font-weight: 700;
    animation: load 0.4s steps(4);
  }
  .self {
    --tag: var(--acc);
    color: var(--on);
  }
  .seat {
    position: relative;
  }
  .seat .host {
    position: absolute;
    right: -3px;
    top: -6px;
    padding: 0 2px;
    background: var(--ink);
    color: var(--bg);
    font-size: 8px;
    line-height: 10px;
    font-weight: 700;
    letter-spacing: 0.04em;
  }
  .away {
    background: none;
    border-color: var(--mute);
    color: var(--ink);
  }
  .free {
    background: none;
    border: 1px dashed var(--line);
    animation: none;
  }
  .count {
    margin-left: 10px;
    font-size: 15px;
    color: var(--mute);
    white-space: nowrap;
  }
  .tools {
    display: flex;
    gap: 8px;
  }
  .copy {
    height: 44px;
    padding: 0 20px;
  }
  .more {
    width: 44px;
    display: grid;
    place-items: center;
  }
  .actions {
    display: flex;
    gap: 8px;
  }
  .share {
    flex: none;
    width: 44px;
    display: grid;
    place-items: center;
    color: var(--acc);
  }
  .trouble {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    padding: 8px 16px;
    background: var(--panel);
    border-bottom: 1px solid var(--line);
    font-size: 15px;
    line-height: 1.35;
  }
  .trouble span {
    flex: none;
    width: 10px;
    height: 10px;
    background: var(--hot);
    animation: blink 1.1s steps(1) infinite;
  }
  .center {
    flex: 1;
    display: grid;
    place-content: center;
    justify-items: start;
    gap: 16px;
    padding: 24px 24px 92px;
  }
  .center p {
    max-width: 38ch;
    color: var(--mute);
  }
  .center h1 {
    max-width: 14em;
  }
  .alternative {
    padding: 0 20px;
  }
  .cursor {
    width: 34px;
    height: 56px;
    background: var(--acc);
    animation: blink 1.1s steps(1) infinite;
  }
  .prompt {
    margin-bottom: auto;
    padding: 24px 0;
    display: grid;
    justify-items: start;
    gap: 10px;
  }
  .prompt p {
    color: var(--mute);
  }
  .prompt .actions {
    margin-top: 8px;
  }
  .prompt .share {
    width: 48px;
  }
  .intro {
    position: absolute;
    inset: 0 0 auto;
    /* svh, so that nothing moves when a phone's browser bar hides or returns. */
    height: calc(100svh - 118px);
    container-type: size;
    display: grid;
    place-content: center;
    justify-items: start;
    gap: clamp(18px, 3.8svh, 26px);
    padding: 24px;
    transition:
      opacity 0.3s steps(4),
      visibility 0.3s;
  }
  .intro.gone {
    opacity: 0;
    visibility: hidden;
  }
  .intro h1 {
    font: 400 clamp(40px, 15.5vw, 150px)/1 var(--display);
    color: var(--acc);
    white-space: nowrap;
  }
  .intro p {
    max-width: 40ch;
    font-size: 20px;
    line-height: 1.45;
  }
  .sockets {
    display: grid;
    grid-template-columns: repeat(6, auto);
    gap: clamp(5px, 1.5vw, 10px);
  }
  .sockets span {
    width: clamp(36px, 12vw, 64px);
    height: clamp(36px, 12vw, 64px);
    padding: 5px 6px;
    display: flex;
    align-items: flex-end;
    border: 2px dashed var(--line);
    color: var(--mute);
    font-size: 15px;
    line-height: 1.2;
    font-weight: 700;
  }
  .sockets .yours {
    border: 2px solid var(--acc);
    background: var(--acc);
    color: var(--on);
  }
  .intro .primary {
    height: 64px;
    padding: 0 36px;
    font-size: 21px;
  }
  .intro .share {
    width: 64px;
  }
  .toasts {
    position: absolute;
    z-index: 6;
    top: 80px;
    left: 16px;
    right: 16px;
    display: grid;
    justify-items: center;
    pointer-events: none;
  }
  .toast {
    padding: 10px 18px;
    background: var(--ink);
    color: var(--bg);
    font-weight: 700;
  }
  /* Twelve seats no longer fit beside the tools: show who is here, then the count. */
  @media (max-width: 760px) {
    .free,
    .past6 {
      display: none;
    }
  }
  @media (max-width: 640px) {
    header {
      padding-inline: 12px;
    }
    .people {
      gap: 3px;
    }
    .seat {
      width: 24px;
      height: 30px;
      font-size: 14px;
    }
    .count {
      margin-left: 6px;
      font-size: 14px;
    }
    .intro p {
      font-size: 18px;
    }
  }
  /* The share button takes the room of two more seats. */
  @media (max-width: 500px) {
    .sharing .past3 {
      display: none;
    }
  }
  @media (max-width: 420px) {
    .past3,
    .sharing .wide {
      display: none;
    }
  }
  /* Too short for everything: a smaller title, and no seats. Narrow screens need less height. */
  @container (max-height: 514px) {
    .intro h1 {
      font-size: clamp(40px, min(15.5vw, 14svh), 90px);
    }
  }
  @container (max-height: 514px) and (min-width: 560px) {
    .sockets {
      display: none;
    }
  }
  @container (max-height: 431px) {
    .sockets {
      display: none;
    }
  }
</style>
