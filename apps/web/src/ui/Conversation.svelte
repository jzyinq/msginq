<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import type { RoomView } from '../room/session';
  import {
    formatMessage,
    formatTyping,
    imageLinks,
    linkAddresses,
    withoutHostedImages,
    type DisplayPart,
  } from './format';
  import { prepareImage, uploadProblem } from './image-upload';
  import MessageEditor from './MessageEditor.svelte';
  import NameTab from './NameTab.svelte';
  import type { NicknameProblem } from '../room/nickname';
  import RemoteImage from './RemoteImage.svelte';
  import type { PresenceNote } from './notes';
  import { formatReceiptSummary, formatRecipientStatus, undeliveredCount } from './receipt-presentation';
  import { maxReactionKinds } from '@msginq/protocol';
  import type { ReactionProblem } from '../room/reactions';
  import ReactionPicker from './ReactionPicker.svelte';
  import { formatReactionProblem, formatReactors, quickReactions } from './reaction-presentation';
  import { observeViews } from './viewed';

  let {
    view,
    colors,
    notes,
    hint,
    canSend,
    draft = $bindable(''),
    selfName,
    onRename,
    onSend,
    onUploadImage,
    onTyping,
    onViewed,
    onReact,
    children,
  }: {
    view: RoomView | null;
    colors: ReadonlyMap<string, string>;
    notes: readonly PresenceNote[];
    hint: string;
    canSend: boolean;
    draft: string;
    onSend: (text: string) => Promise<void>;
    onUploadImage: (image: Blob) => Promise<string>;
    onTyping: (typing: boolean) => void;
    onViewed: (messageId: string, authorId: string) => void;
    children?: Snippet;
    onReact: (messageId: string, emoji: string, on: boolean) => Promise<ReactionProblem | undefined>;
    /** The name others see for the reader, shown once they are in a room. */
    selfName?: string;
    onRename: (name: string) => NicknameProblem | undefined;
  } = $props();
  let timeline: HTMLElement;
  let sending = $state(false);
  let error = $state('');
  let uploading = $state(0);
  const transcript = $derived(view?.transcript ?? []);
  const lastOwn = $derived(transcript.filter((message) => message.authorId === view?.selfId).at(-1)?.id);
  // Late messages slot in above newer ones, where they are easy to miss.
  let seen = $state.raw<ReadonlySet<string>>(new Set());
  const missed = $derived(
    transcript.filter((message) => message.late && message.authorId !== view?.selfId && !seen.has(message.id)),
  );
  const showMissed = () =>
    timeline.querySelector(`[data-message-id="${CSS.escape(missed[0].id)}"]`)?.scrollIntoView({ block: 'center' });
  const alias = (memberId: string) => view?.people.find((person) => person.memberId === memberId)?.alias ?? 'Someone';
  const hosts = (memberId: string) => view?.people.find((person) => person.memberId === memberId)?.role === 'creator';
  // What is shown as one message and takes its own reactions: each message, and
  // each message in the opening, which joins everything written before anyone came.
  const items = $derived(
    transcript.flatMap((entry) => {
      if (!entry.parts)
        return [{ key: entry.id, entry, text: entry.text, reactions: entry.reactions, first: true, last: true }];
      const shown = entry.parts.filter((part) => part.text.trim());
      return shown.map((part, index) => ({
        key: part.id,
        entry,
        text: part.text,
        reactions: part.reactions,
        first: index === 0,
        last: index === shown.length - 1,
      }));
    }),
  );

  // Reactions. The bar shows on the message under the pointer or holding focus,
  // or after a long press on a phone.
  const canReact = $derived(!!view?.selfId && ['waiting', 'connected', 'reconnecting'].includes(view.state));
  let active = $state<string | null>(null);
  let pickerFor = $state<string | null>(null);
  let pickerPlacement = $state<'above' | 'below'>('above');
  const bars = new Map<string, HTMLElement>();
  const barOf = (node: HTMLElement, id: string) => {
    bars.set(id, node);
    return {
      destroy: () => {
        if (bars.get(id) === node) bars.delete(id);
      },
    };
  };
  const mineOf = (message: { reactions?: readonly { emoji: string; memberIds: readonly string[] }[] }) =>
    new Set(
      (message.reactions ?? [])
        .filter(({ memberIds }) => view?.selfId && memberIds.includes(view.selfId))
        .map(({ emoji }) => emoji),
    );

  async function react(messageId: string, emoji: string, on: boolean) {
    pickerFor = null;
    const problem = await onReact(messageId, emoji, on);
    error = problem ? formatReactionProblem(problem) : '';
  }
  function openPicker(messageId: string) {
    if (pickerFor === messageId) {
      closePicker(false);
      return;
    }
    const article = bars.get(messageId)?.closest('article');
    // Open downwards when there is no room above the message in the timeline.
    pickerPlacement =
      article && article.getBoundingClientRect().top - timeline.getBoundingClientRect().top < 380 ? 'below' : 'above';
    active = messageId;
    pickerFor = messageId;
  }
  function closePicker(refocus: boolean) {
    const id = pickerFor;
    pickerFor = null;
    if (!id) return;
    if (refocus) bars.get(id)?.querySelector<HTMLElement>('.more')?.focus();
    else if (!bars.get(id)?.closest('article')?.matches(':hover')) active = null;
  }
  function leave(messageId: string, event: FocusEvent | PointerEvent) {
    const article = event.currentTarget as HTMLElement;
    if (event instanceof FocusEvent && article.contains(event.relatedTarget as Node | null)) return;
    if (active === messageId && pickerFor !== messageId) active = null;
  }
  let pressTimer: ReturnType<typeof setTimeout> | undefined;
  let pressStart: { x: number; y: number } | undefined;
  function press(messageId: string, event: PointerEvent) {
    if (event.pointerType !== 'touch' || !canReact) return;
    clearTimeout(pressTimer);
    pressStart = { x: event.clientX, y: event.clientY };
    pressTimer = setTimeout(() => {
      active = messageId;
    }, 450);
  }
  function release(event?: PointerEvent) {
    if (
      event?.type === 'pointermove' &&
      pressStart &&
      Math.hypot(event.clientX - pressStart.x, event.clientY - pressStart.y) < 10
    )
      return;
    clearTimeout(pressTimer);
    pressStart = undefined;
  }
  // A tap elsewhere hides a bar opened by a long press.
  function tapAway(event: PointerEvent) {
    if (!active || pickerFor) return;
    if (!(event.target as Element).closest?.(`article[data-reaction-key="${CSS.escape(active)}"]`)) active = null;
  }

  // Follow new messages unless the reader has scrolled up to older ones.
  // Measured before each update, because scroll events arrive too late.
  let following = true;
  const scrollToEnd = () => {
    timeline.scrollTop = timeline.scrollHeight;
  };
  $effect.pre(() => {
    void [view, notes];
    following = !timeline || timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight < 48;
  });
  $effect(() => {
    void [view, notes];
    if (following) scrollToEnd();
  });
  onMount(() =>
    observeViews(timeline, (id, author) => {
      seen = new Set(seen).add(id);
      onViewed(id, author);
    }),
  );

  async function uploadImage(file: File): Promise<string | undefined> {
    if (!canSend) return undefined;
    uploading += 1;
    error = '';
    try {
      return await onUploadImage(await prepareImage(file));
    } catch (problem) {
      error = uploadProblem(problem);
      return undefined;
    } finally {
      uploading -= 1;
    }
  }

  async function send() {
    if (sending || !draft.trim() || !canSend) return;
    const text = draft;
    sending = true;
    scrollToEnd();
    error = '';
    try {
      await onSend(text.trim());
      if (draft === text) draft = '';
    } catch {
      error = 'Message not sent. Your draft is still here.';
    } finally {
      sending = false;
    }
  }
</script>

{#snippet styled(part: DisplayPart)}{#if part.type === 'strong'}<strong>
      {part.text}
    </strong>{:else if part.type === 'strong-em'}<strong><em>{part.text}</em></strong>{:else if part.type === 'em'}<em>
      {part.text}
    </em>{:else if part.type === 'code'}<code>{part.text}</code>{:else}{part.text}{/if}{/snippet}
{#snippet presence(after: string | undefined)}
  {#each notes.filter((note) => note.after === after) as note (note.id)}<p class="note rise">
      {note.kind === 'renamed' ? note.text : `${alias(note.memberId)} ${note.kind}`}
    </p>{/each}
{/snippet}

<svelte:window onpointerdown={tapAway} />

<main class="timeline" bind:this={timeline}>
  <div class="column">
    {@render children?.()}
    <div class="log" role="log" aria-label="Conversation messages" aria-live="polite" aria-relevant="additions">
      {@render presence(undefined)}
      {#each items as item, index (item.key)}
        {@const message = item.entry}
        {@const key = item.key}
        {@const own = message.authorId === view?.selfId}
        {@const parts = linkAddresses(formatMessage(item.text))}
        {@const images = imageLinks(parts, location.origin)}
        {@const text = withoutHostedImages(parts, images)}
        {@const previous = items[index - 1]?.entry}
        {@const follows =
          !item.first || (previous?.authorId === message.authorId && !notes.some((note) => note.after === previous.id))}
        {@const shown = canReact && (active === key || pickerFor === key)}
        <article
          class="rise"
          class:own
          class:follows
          class:active={shown}
          data-message-id={message.id}
          data-author-id={message.authorId}
          data-reaction-key={key}
          onpointerenter={(event) => {
            if (event.pointerType !== 'touch' && !pickerFor) active = key;
          }}
          onpointerleave={(event) => {
            if (event.pointerType !== 'touch') leave(key, event);
          }}
          onfocusin={() => {
            if (!pickerFor || pickerFor === key) active = key;
          }}
          onfocusout={(event) => leave(key, event)}
          onpointerdown={(event) => press(key, event)}
          onpointerup={() => release()}
          onpointercancel={() => release()}
          onpointermove={(event) => {
            if (pressTimer) release(event);
          }}
        >
          {#if !follows}<span class="byline">
              <span class="author" style:background={own ? null : colors.get(message.authorId)}>
                {own ? 'You' : alias(message.authorId)}
              </span>{#if hosts(message.authorId)}<span
                  class="host"
                  title="Host: admits new people, and the room ends when they leave"
                >
                  host
                </span>{/if}
            </span>{/if}
          {#if text.length}<div class="bubble">
              {#each text as part, index (index)}{#if part.href}<a
                    href={part.href}
                    title={part.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    referrerpolicy="no-referrer"
                  >
                    {@render styled(part)}
                  </a>{:else}{@render styled(part)}{/if}{/each}
            </div>{/if}
          {#each images as link (link.href)}<div class="images"><RemoteImage {link} /></div>{/each}
          {#if item.reactions?.length}
            {@const mine = mineOf(item)}
            <div class="reactions">
              {#each item.reactions as reaction, index (reaction.emoji)}
                <span class="reaction">
                  <button
                    type="button"
                    class="chip"
                    aria-pressed={mine.has(reaction.emoji)}
                    aria-describedby="who-{key}-{index}"
                    disabled={!canReact}
                    onclick={() => void react(key, reaction.emoji, !mine.has(reaction.emoji))}
                  >
                    <span class="glyph">{reaction.emoji}</span><span class="count">{reaction.memberIds.length}</span>
                  </button>
                  <span class="who" role="tooltip" id="who-{key}-{index}">
                    {formatReactors(reaction.memberIds, view?.selfId, alias)}
                  </span>
                </span>
              {/each}
              {#if canReact && item.reactions.length < maxReactionKinds}
                <button
                  type="button"
                  class="chip add"
                  aria-label="Add reaction"
                  title="Add reaction"
                  onclick={() => openPicker(key)}
                >
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="square"
                    aria-hidden="true"
                  >
                    <circle cx="10" cy="12" r="7" /><path
                      d="M7.5 14.5c1.4 1.4 3.6 1.4 5 0M8 9.5h.01M12 9.5h.01M19 3v6M16 6h6"
                    />
                  </svg>
                </button>
              {/if}
            </div>
          {/if}
          {#if item.last && own && message.receipts && (message.id === lastOwn || undeliveredCount(message.receipts) > 0)}
            {#if message.receipts.waiting}
              <span class="status">{formatReceiptSummary(message.receipts)}</span>
            {:else}
              <details class="status">
                <summary>{formatReceiptSummary(message.receipts)}</summary>
                {#each message.receipts.recipients as recipient (recipient.peerId)}
                  <div>{alias(recipient.peerId)}: {formatRecipientStatus(recipient.status)}</div>
                {/each}
              </details>
            {/if}
          {/if}
          {#if canReact}
            {@const mine = mineOf(item)}
            <div class="bar" class:shown role="toolbar" aria-label="React to this message" use:barOf={key}>
              {#if shown}
                {#each quickReactions as emoji (emoji)}
                  <button
                    type="button"
                    class="quick"
                    aria-pressed={mine.has(emoji)}
                    onclick={() => void react(key, emoji, !mine.has(emoji))}
                  >
                    {emoji}
                  </button>
                {/each}
                <span class="divider" aria-hidden="true"></span>
              {/if}
              <button
                type="button"
                class="more"
                aria-label="Add reaction"
                title="Add reaction"
                aria-haspopup="dialog"
                aria-expanded={pickerFor === key}
                onclick={() => openPicker(key)}
              >
                <svg
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="square"
                  aria-hidden="true"
                >
                  <circle cx="10" cy="12" r="7" /><path
                    d="M7.5 14.5c1.4 1.4 3.6 1.4 5 0M8 9.5h.01M12 9.5h.01M19 3v6M16 6h6"
                  />
                </svg>
              </button>
            </div>
            {#if pickerFor === key}
              <ReactionPicker
                placement={pickerPlacement}
                chosen={mine}
                ignore={bars.get(key)}
                onPick={(emoji) => void react(key, emoji, !mine.has(emoji))}
                onClose={closePicker}
              />
            {/if}
          {/if}
        </article>
        {#if item.last}{@render presence(message.id)}{/if}
      {/each}
    </div>
    <p class="typing" role="status" aria-live="polite" aria-atomic="true">
      {formatTyping((view?.typingMembers ?? []).map((member) => member.alias))}
    </p>
  </div>
</main>

<footer>
  <div class="composer">
    {#if missed.length}<button class="missed" type="button" onclick={showMissed}>
        ↑ {missed.length === 1 ? 'An earlier message' : `${missed.length} earlier messages`} just arrived
      </button>{/if}
    {#if error}<p class="error" role="alert">{error}</p>{:else if uploading}<p class="uploading" role="status">
        Uploading image…
      </p>{/if}
    <div class="entry">
      {#if selfName}<NameTab name={selfName} {onRename} />{/if}
      <MessageEditor
        bind:value={draft}
        {hint}
        canSend={canSend && !sending}
        onSubmit={() => void send()}
        {onTyping}
        onImage={uploadImage}
      />
    </div>
    <p class="promise">
      Messages are end-to-end encrypted and never saved. Pasted images are not encrypted and stay on the server until
      the room ends.
    </p>
  </div>
</footer>

<style>
  .timeline {
    flex: 1;
    overflow-y: auto;
    padding: 16px;
  }
  .column {
    max-width: 820px;
    min-height: 100%;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
  }
  .log {
    display: flex;
    flex-direction: column;
  }
  /* Name tags on the left, everyone's messages in one column beside them. */
  article {
    position: relative;
    display: grid;
    grid-template-columns: 92px minmax(0, 1fr);
    align-items: start;
    justify-items: start;
    margin-top: 14px;
  }
  article.active {
    z-index: 2;
  }
  /* A slight tint marks the message a reaction would go to. Your own messages keep their colour and get a ring. */
  article.active:not(.own) .bubble {
    background: color-mix(in srgb, var(--panel) 90%, var(--ink));
  }
  article.own.active .bubble {
    box-shadow: inset 0 0 0 1px var(--acc);
  }
  article.follows {
    margin-top: 2px;
  }
  .author {
    min-width: 80px;
    max-width: 88px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding: 0 8px;
    font-size: 15px;
    line-height: 26px;
    font-weight: 700;
    color: #14120f;
  }
  .own .author {
    background: var(--acc);
    color: var(--on);
  }
  /* The host's name tag carries a small label on its upper right corner. */
  .byline {
    position: relative;
    display: flex;
    margin-top: 8px;
  }
  .host {
    position: absolute;
    right: -4px;
    top: -7px;
    padding: 0 3px;
    background: var(--ink);
    color: var(--bg);
    font-size: 10px;
    line-height: 13px;
    font-weight: 700;
    letter-spacing: 0.04em;
    pointer-events: none;
  }
  .bubble {
    grid-column: 2;
    max-width: 100%;
    padding: 8px 14px;
    background: var(--panel);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .own .bubble {
    background: var(--soft);
  }
  .bubble a {
    text-decoration: underline;
  }
  .bubble strong {
    font-weight: 700;
  }
  .bubble code {
    font-family: monospace;
    background: color-mix(in srgb, currentColor 16%, transparent);
    padding: 1px 5px;
  }
  .images {
    grid-column: 2;
    max-width: 100%;
  }
  .status {
    grid-column: 2;
    font-size: 14px;
    color: var(--mute);
    padding-top: 3px;
  }
  summary {
    cursor: pointer;
    list-style: none;
  }
  summary::-webkit-details-marker {
    display: none;
  }
  .reactions {
    grid-column: 2;
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding-top: 6px;
  }
  .reaction {
    position: relative;
    display: flex;
  }
  .chip {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-width: 36px;
    height: 32px;
    padding: 0 10px 0 8px;
    border: 1px solid var(--line);
    background: var(--panel);
    color: var(--ink);
    font-size: 15px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }
  .chip:hover:enabled {
    border-color: var(--acc);
  }
  .chip[aria-pressed='true'] {
    background: var(--soft);
    border-color: var(--acc);
  }
  .chip.add {
    padding: 0;
    border-style: dashed;
    background: transparent;
    color: var(--mute);
  }
  .glyph {
    font-size: 17px;
    line-height: 1;
  }
  /* Only names: the chip already shows the emoji. Below it, so the message stays readable. */
  .who {
    position: absolute;
    top: calc(100% + 6px);
    left: 0;
    z-index: 3;
    display: none;
    width: max-content;
    max-width: 280px;
    padding: 4px 8px;
    background: var(--ink);
    color: var(--bg);
    font-size: 14px;
    line-height: 1.35;
    pointer-events: none;
  }
  .reaction:hover .who,
  .reaction:focus-within .who {
    display: block;
  }
  .bar {
    position: absolute;
    top: -18px;
    right: 0;
    z-index: 4;
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 3px;
    background: var(--panel);
    border: 2px solid var(--line);
  }
  /* Hidden until wanted, but the + stays reachable with Tab, which shows the rest. */
  .bar:not(.shown) {
    opacity: 0;
    pointer-events: none;
  }
  .bar button {
    width: 36px;
    height: 34px;
    padding: 0;
    display: grid;
    place-items: center;
    font-size: 19px;
    line-height: 1;
    color: var(--ink);
  }
  .bar button:hover,
  .bar button[aria-pressed='true'],
  .bar button[aria-expanded='true'] {
    background: var(--soft);
  }
  .divider {
    width: 1px;
    height: 22px;
    margin: 0 3px;
    background: var(--line);
  }
  .note {
    margin: 12px 0 0 92px;
    font-size: 15px;
    color: var(--mute);
  }
  .typing {
    min-height: 30px;
    padding: 6px 0 0 92px;
    font-size: 15px;
    color: var(--hot);
  }
  footer {
    flex: none;
    padding: 0 16px max(14px, env(safe-area-inset-bottom));
  }
  .composer {
    position: relative;
    max-width: 820px;
    margin: 0 auto;
  }
  /* The name tab and the message box read as one control: focus in either lights both. */
  .entry:focus-within :global(.box),
  .entry:focus-within :global(.tab) {
    border-color: var(--acc);
  }
  .entry:focus-within :global(.tab) {
    border-bottom-color: var(--panel);
  }
  /* The delay skips late messages that are already in view. */
  .missed {
    position: absolute;
    bottom: calc(100% + 8px);
    left: 50%;
    translate: -50%;
    white-space: nowrap;
    min-height: 40px;
    padding: 0 16px;
    background: var(--panel);
    border: 2px solid var(--hot);
    font-size: 15px;
    animation: appear 0.5s step-end;
  }
  @keyframes appear {
    from {
      visibility: hidden;
    }
  }
  .error {
    padding-bottom: 8px;
    font-size: 15px;
    color: var(--hot);
  }
  .uploading {
    padding-bottom: 8px;
    font-size: 15px;
    color: var(--mute);
  }
  .promise {
    margin-top: 8px;
    font-size: 14px;
    color: var(--mute);
  }
  @media (max-width: 640px) {
    article {
      grid-template-columns: minmax(0, 1fr);
    }
    .byline {
      margin-top: 0;
    }
    .bubble,
    .images,
    .status,
    .reactions {
      grid-column: 1;
    }
    .bar button {
      width: 40px;
      height: 40px;
    }
    .note {
      margin-left: 0;
    }
    .typing {
      padding-left: 0;
    }
  }
</style>
