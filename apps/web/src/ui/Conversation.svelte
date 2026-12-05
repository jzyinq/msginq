<script lang="ts">
  import { onMount } from 'svelte';
  import type { RoomSession, RoomView } from '../room/session';
  import { formatMessage } from './format';
  import { observeViews } from './viewed';
  let { view, session, draft = $bindable('') }: { view: RoomView; session: RoomSession; draft: string } = $props();
  let timeline: HTMLElement;
  let sending = $state(false);
  let error = $state('');
  onMount(() => observeViews(timeline, (id, author) => session.markViewed(id, author)));
  async function send() {
    if (sending || !draft.trim() || !view.composerAvailable) return;
    const text = draft;
    sending = true;
    error = '';
    try {
      await session.send(text);
      if (draft === text) draft = '';
    } catch {
      error = 'Message not sent. Your draft is still here.';
    } finally { sending = false; }
  }
</script>

<section class="conversation" aria-label="Conversation">
  <div class="timeline" bind:this={timeline}>
    {#each view.transcript as message (message.id)}
      <article data-message-id={message.id} data-author-id={message.authorId}>
        <strong>{view.people.find((person) => person.memberId === message.authorId)?.alias ?? 'Participant'}</strong>
        <div class="bubble">{#each formatMessage(message.text) as part}{#if part.type === 'link'}<a href={part.href} target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">{part.text}</a>{:else if part.type === 'strong'}<strong>{part.text}</strong>{:else if part.type === 'em'}<em>{part.text}</em>{:else if part.type === 'code'}<code>{part.text}</code>{:else}{part.text}{/if}{/each}</div>
        {#if message.receipts}
          <details><summary>Viewed {message.receipts.viewed}/{message.receipts.total} · Delivered {message.receipts.delivered}/{message.receipts.total}</summary>
            {#each message.receipts.recipients as recipient}
              <div>{view.people.find((person) => person.memberId === recipient.peerId)?.alias ?? 'Participant'}: {recipient.status}</div>
            {/each}
          </details>
        {/if}
      </article>
    {/each}
  </div>
  {#if view.typingMembers.length}<p class="typing">{view.typingMembers.map((member) => member.alias).join(', ')} typing…</p>{/if}
  <form onsubmit={(event) => { event.preventDefault(); void send(); }}>
    <label for="message">Message</label>
    <textarea id="message" rows="3" bind:value={draft} oninput={() => session.setTyping(!!draft.trim())} onblur={() => session.setTyping(false)}></textarea>
    {#if error}<p role="alert">{error}</p>{/if}
    <button disabled={!view.composerAvailable || sending || !draft.trim()} type="submit">{sending ? 'Sending…' : 'Send message'}</button>
  </form>
</section>

<style>
  .conversation { min-width:0; }
  .timeline { min-height:300px; max-height:55vh; overflow:auto; padding:24px; display:grid; align-content:start; gap:20px; }
  .bubble { white-space:pre-wrap; overflow-wrap:anywhere; border:2px solid var(--line); border-radius:6px; padding:10px 12px; margin-top:4px; }
  details { font-size:.8rem; color:var(--muted); }
  summary { cursor:pointer; }
  .typing { padding:0 24px; color:var(--muted); }
  form { border-top:2px solid var(--line); padding:20px 24px; }
  form button { margin-top:10px; }
  button:disabled { opacity:.5; cursor:not-allowed; }
</style>
