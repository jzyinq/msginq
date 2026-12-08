<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import type { RoomView } from '../room/session';
  import { formatMessage, linkAddresses, type DisplayPart } from './format';
  import MessageEditor from './MessageEditor.svelte';
  import type { PresenceNote } from './notes';
  import { formatReceiptSummary, formatRecipientStatus, undeliveredCount } from './receipt-presentation';
  import { observeViews } from './viewed';

  let { view, notes, hint, canSend, draft = $bindable(''), onSend, onTyping, onViewed, children }: {
    view: RoomView | null; notes: readonly PresenceNote[]; hint: string; canSend: boolean; draft: string;
    onSend: (text: string) => Promise<void>; onTyping: (typing: boolean) => void;
    onViewed: (messageId: string, authorId: string) => void; children?: Snippet;
  } = $props();
  let timeline: HTMLElement;
  let sending = $state(false);
  let error = $state('');
  const transcript = $derived(view?.transcript ?? []);
  const lastOwn = $derived(transcript.filter((message) => message.authorId === view?.selfId).at(-1)?.id);
  // Late messages slot in above newer ones, where they are easy to miss.
  let seen = $state.raw<ReadonlySet<string>>(new Set());
  const missed = $derived(transcript.filter((message) =>
    message.late && message.authorId !== view?.selfId && !seen.has(message.id)));
  const showMissed = () => timeline.querySelector(`[data-message-id="${CSS.escape(missed[0].id)}"]`)?.scrollIntoView({ block: 'center' });
  const alias = (memberId: string) => view?.people.find((person) => person.memberId === memberId)?.alias ?? 'Someone';

  // Follow new messages unless the reader has scrolled up to older ones.
  // Measured before each update, because scroll events arrive too late.
  let following = true;
  const scrollToEnd = () => { timeline.scrollTop = timeline.scrollHeight; };
  $effect.pre(() => {
    void [view, notes];
    following = !timeline || timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight < 48;
  });
  $effect(() => {
    void [view, notes];
    if (following) scrollToEnd();
  });
  onMount(() => observeViews(timeline, (id, author) => {
    seen = new Set(seen).add(id);
    onViewed(id, author);
  }));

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
    } finally { sending = false; }
  }
</script>

{#snippet styled(part: DisplayPart)}{#if part.type === 'strong'}<strong>{part.text}</strong>{:else if part.type === 'strong-em'}<strong><em>{part.text}</em></strong>{:else if part.type === 'em'}<em>{part.text}</em>{:else if part.type === 'code'}<code>{part.text}</code>{:else}{part.text}{/if}{/snippet}
{#snippet presence(after: string | undefined)}
  {#each notes.filter((note) => note.after === after) as note (note.id)}<p class="note rise">{note.text}</p>{/each}
{/snippet}

<main class="timeline" bind:this={timeline}>
  <div class="column">
    {@render children?.()}
    <div class="log" role="log" aria-label="Conversation messages" aria-live="polite" aria-relevant="additions">
      {@render presence(undefined)}
      {#each transcript as message, index (message.id)}
        {@const own = message.authorId === view?.selfId}
        {@const follows = transcript[index - 1]?.authorId === message.authorId && !notes.some((note) => note.after === transcript[index - 1].id)}
        <article class="rise" class:own class:follows data-message-id={message.id} data-author-id={message.authorId}>
          {#if !own && !follows}<span class="author">{alias(message.authorId)}</span>{/if}
          <div class="bubble">{#each linkAddresses(formatMessage(message.text)) as part}{#if part.href}<a href={part.href} title={part.href} target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">{@render styled(part)}</a>{:else}{@render styled(part)}{/if}{/each}</div>
          {#if own && message.receipts && (message.id === lastOwn || undeliveredCount(message.receipts) > 0)}
            {#if message.receipts.waiting}
              <span class="status">{formatReceiptSummary(message.receipts)}</span>
            {:else}
              <details class="status"><summary>{formatReceiptSummary(message.receipts)}</summary>
                {#each message.receipts.recipients as recipient}
                  <div>{alias(recipient.peerId)}: {formatRecipientStatus(recipient.status)}</div>
                {/each}
              </details>
            {/if}
          {/if}
        </article>
        {@render presence(message.id)}
      {/each}
    </div>
    <p class="typing" role="status" aria-live="polite" aria-atomic="true">{#if view?.typingMembers.length}{view.typingMembers.map((member) => member.alias).join(', ')} typing…{/if}</p>
  </div>
</main>

<footer>
  <div class="composer">
    {#if missed.length}<button class="missed" type="button" onclick={showMissed}>↑ {missed.length === 1 ? 'An earlier message' : `${missed.length} earlier messages`} just arrived</button>{/if}
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    <MessageEditor bind:value={draft} {hint} canSend={canSend && !sending} onSubmit={() => void send()} {onTyping} />
    <p class="promise">End-to-end encrypted. Nothing is saved, anywhere.</p>
  </div>
</footer>

<style>
  .timeline { flex:1; overflow-y:auto; padding:12px 16px; }
  .column { max-width:720px; min-height:100%; margin:0 auto; display:flex; flex-direction:column; justify-content:flex-end; }
  .log { display:flex; flex-direction:column; }
  article { display:flex; flex-direction:column; align-items:flex-start; margin-top:14px; }
  article.follows { margin-top:4px; }
  article.own { align-items:flex-end; }
  .author { font-size:14px; color:var(--mute); padding:0 16px 3px; }
  .bubble { max-width:min(82%,520px); padding:10px 16px; border-radius:22px; background:var(--panel); white-space:pre-wrap; overflow-wrap:anywhere; }
  .own .bubble { background:var(--acc); color:var(--on); }
  .bubble a { text-decoration:underline; }
  .bubble strong { font-weight:700; }
  .bubble code { font-family:monospace; background:color-mix(in srgb,currentColor 16%,transparent); border-radius:5px; padding:1px 5px; }
  .status { font-size:13px; color:var(--mute); padding:4px 14px 0; text-align:right; }
  summary { cursor:pointer; list-style:none; }
  summary::-webkit-details-marker { display:none; }
  .note { align-self:center; padding:12px 0 0; font-size:14px; color:var(--mute); }
  .typing { min-height:26px; padding:4px 16px 0; font-size:14px; color:var(--mute); }
  footer { flex:none; padding:0 16px max(14px,env(safe-area-inset-bottom)); }
  .composer { position:relative; max-width:720px; margin:0 auto; }
  /* The delay skips late messages that are already in view. */
  .missed { position:absolute; bottom:calc(100% + 8px); left:50%; translate:-50%; white-space:nowrap; padding:8px 16px; border-radius:18px; background:var(--panel); border:1px solid var(--line); color:inherit; font-size:14px; cursor:pointer; animation:appear .5s step-end; }
  @keyframes appear { from { visibility:hidden; } }
  .error { padding:0 16px 8px; font-size:14px; }
  .promise { margin-top:10px; text-align:center; font-size:13px; color:var(--mute); }
</style>
