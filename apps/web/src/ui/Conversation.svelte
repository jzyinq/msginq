<script lang="ts">
  import { onMount, tick } from 'svelte';
  import type { RoomSession, RoomView } from '../room/session';
  import { formatMessage } from './format';
  import { observeViews } from './viewed';
  import { insertAtSelection } from './composer';
  import { formatReceiptSummary, formatRecipientStatus } from './receipt-presentation';
  let { view, session, draft = $bindable('') }: { view: RoomView; session: RoomSession; draft: string } = $props();
  let timeline: HTMLElement;
  let composer: HTMLTextAreaElement;
  let sending = $state(false);
  let error = $state('');
  onMount(() => observeViews(timeline, (id, author) => session.markViewed(id, author)));
  async function insert(before: string, after?: string) {
    const result = insertAtSelection(draft, composer.selectionStart, composer.selectionEnd, before, after);
    draft = result.text;
    session.setTyping(!!draft.trim());
    await tick();
    composer.focus();
    composer.setSelectionRange(result.start, result.end);
  }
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
  <div class="timeline" role="log" aria-label="Conversation messages" aria-live="polite" aria-relevant="additions" bind:this={timeline}>
    {#each view.transcript as message (message.id)}
      <article data-message-id={message.id} data-author-id={message.authorId}>
        <strong>{view.people.find((person) => person.memberId === message.authorId)?.alias ?? 'Participant'}</strong>
        <div class="bubble">{#each formatMessage(message.text) as part}{#if part.type === 'link'}<a href={part.href} target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">{part.text}</a>{:else if part.type === 'strong'}<strong>{part.text}</strong>{:else if part.type === 'em'}<em>{part.text}</em>{:else if part.type === 'code'}<code>{part.text}</code>{:else}{part.text}{/if}{/each}</div>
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
    <label for="message">Message</label>
    <div class="toolbar" role="group" aria-label="Message formatting">
      <button type="button" aria-label="Bold" onmousedown={(event) => event.preventDefault()} onclick={() => void insert('**', '**')}><strong>B</strong></button>
      <button type="button" aria-label="Emphasis" onmousedown={(event) => event.preventDefault()} onclick={() => void insert('*', '*')}><em>I</em></button>
      <button type="button" aria-label="Code" onmousedown={(event) => event.preventDefault()} onclick={() => void insert('`', '`')}>Code</button>
      <button type="button" aria-label="Insert smile emoji" onmousedown={(event) => event.preventDefault()} onclick={() => void insert('🙂')}>🙂</button>
      <button type="button" aria-label="Insert heart emoji" onmousedown={(event) => event.preventDefault()} onclick={() => void insert('❤️')}>❤️</button>
    </div>
    <textarea id="message" rows="3" bind:this={composer} bind:value={draft} oninput={() => session.setTyping(!!draft.trim())} onblur={() => session.setTyping(false)}></textarea>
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
  .typing { min-height:1.5em; padding:0 24px; color:var(--muted); }
  form { border-top:2px solid var(--line); padding:20px 24px; }
  form button { margin-top:10px; }
  .toolbar { display:flex; flex-wrap:wrap; gap:6px; margin-bottom:8px; }
  .toolbar button { margin:0; padding:4px 10px; }
  button:disabled { opacity:.5; cursor:not-allowed; }
</style>
