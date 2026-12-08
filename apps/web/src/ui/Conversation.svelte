<script lang="ts">
  import { onMount } from 'svelte';
  import type { RoomSession, RoomView } from '../room/session';
  import { formatMessage } from './format';
  import { observeViews } from './viewed';
  import MessageEditor from './MessageEditor.svelte';
  import { formatReceiptSummary, formatRecipientStatus } from './receipt-presentation';
  let { view, session, draft = $bindable('') }: { view: RoomView; session: RoomSession; draft: string } = $props();
  let timeline: HTMLElement;
  let sending = $state(false);
  let error = $state('');
  // Follow new messages unless the reader has scrolled up to older ones.
  // Measured before each update, because scroll events arrive too late.
  let following = true;
  const scrollToEnd = () => { timeline.scrollTop = timeline.scrollHeight; };
  $effect.pre(() => {
    void view;
    following = !timeline || timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight < 48;
  });
  $effect(() => {
    void view;
    if (following) scrollToEnd();
  });
  onMount(() => observeViews(timeline, (id, author) => session.markViewed(id, author)));
  async function send() {
    if (sending || !draft.trim() || !view.composerAvailable) return;
    const text = draft;
    sending = true;
    scrollToEnd();
    error = '';
    try {
      await session.send(text.trim());
      if (draft === text) draft = '';
    } catch {
      error = 'Message not sent. Your draft is still here.';
    } finally { sending = false; }
  }
</script>

<section class="conversation" aria-label="Conversation">
  <div class="timeline" role="log" aria-label="Conversation messages" aria-live="polite" aria-relevant="additions" bind:this={timeline}>
    {#each view.transcript as message (message.id)}
      <article data-message-id={message.id} data-author-id={message.authorId}>
        <strong>{view.people.find((person) => person.memberId === message.authorId)?.alias ?? 'Participant'}</strong>
        <div class="bubble">{#each formatMessage(message.text) as part}{#if part.type === 'link'}<a href={part.href} target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">{part.text}</a>{:else if part.type === 'strong'}<strong>{part.text}</strong>{:else if part.type === 'strong-em'}<strong><em>{part.text}</em></strong>{:else if part.type === 'em'}<em>{part.text}</em>{:else if part.type === 'code'}<code>{part.text}</code>{:else}{part.text}{/if}{/each}</div>
        {#if message.receipts}
          <details><summary>{formatReceiptSummary(message.receipts)}</summary>
            {#each message.receipts.recipients as recipient}
              <div>{view.people.find((person) => person.memberId === recipient.peerId)?.alias ?? 'Participant'}: {formatRecipientStatus(recipient.status)}</div>
            {/each}
          </details>
        {/if}
      </article>
    {/each}
  </div>
  <p class="typing" role="status" aria-live="polite" aria-atomic="true">{#if view.typingMembers.length}{view.typingMembers.map((member) => member.alias).join(', ')} typing…{/if}</p>
  <form onsubmit={(event) => { event.preventDefault(); void send(); }}>
    <div class="label"><span id="message-label">Message</span> <span class="hint">Enter to send, Shift+Enter for a new line</span></div>
    <MessageEditor bind:value={draft} labelledby="message-label" onSubmit={() => void send()} onTyping={(typing) => session.setTyping(typing)} />
    {#if error}<p role="alert">{error}</p>{/if}
    <button disabled={!view.composerAvailable || sending || !draft.trim()} type="submit">{sending ? 'Sending…' : 'Send message'}</button>
  </form>
</section>

<style>
  .conversation { min-width:0; }
  .timeline { min-height:300px; max-height:55vh; overflow:auto; padding:24px; display:grid; align-content:start; gap:20px; }
  .bubble { white-space:pre-wrap; overflow-wrap:anywhere; border:2px solid var(--line); border-radius:6px; padding:10px 12px; margin-top:4px; }
  .bubble code { font-family:monospace; background:color-mix(in srgb, var(--ink) 12%, transparent); border-radius:4px; padding:1px 4px; }
  details { font-size:.8rem; color:var(--muted); }
  summary { cursor:pointer; }
  .typing { min-height:1.5em; padding:0 24px; color:var(--muted); }
  form { border-top:2px solid var(--line); padding:20px 24px; }
  form > button { margin-top:10px; }
  .label { font-weight:700; margin-bottom:9px; }
  .hint { font-weight:400; font-size:.8rem; color:var(--muted); }
  @media (pointer:coarse) { .hint { display:none; } }
  button:disabled { opacity:.5; cursor:not-allowed; }
</style>
