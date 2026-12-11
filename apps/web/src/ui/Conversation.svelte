<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import type { RoomView } from '../room/session';
  import { formatMessage, formatTyping, imageLinks, linkAddresses, withoutHostedImages, type DisplayPart } from './format';
  import { prepareImage, uploadProblem } from './image-upload';
  import MessageEditor from './MessageEditor.svelte';
  import NameTab from './NameTab.svelte';
  import type { NicknameProblem } from '../room/nickname';
  import RemoteImage from './RemoteImage.svelte';
  import type { PresenceNote } from './notes';
  import { formatReceiptSummary, formatRecipientStatus, undeliveredCount } from './receipt-presentation';
  import { observeViews } from './viewed';

  let { view, colors, notes, hint, canSend, draft = $bindable(''), selfName, onRename, onSend, onUploadImage, onTyping, onViewed, children }: {
    view: RoomView | null; colors: ReadonlyMap<string, string>; notes: readonly PresenceNote[]; hint: string; canSend: boolean; draft: string;
    onSend: (text: string) => Promise<void>; onUploadImage: (image: Blob) => Promise<string>; onTyping: (typing: boolean) => void;
    onViewed: (messageId: string, authorId: string) => void; children?: Snippet;
    /** The name others see for the reader, shown once they are in a room. */
    selfName?: string; onRename: (name: string) => NicknameProblem | undefined;
  } = $props();
  let timeline: HTMLElement;
  let sending = $state(false);
  let error = $state('');
  let uploading = $state(0);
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

  async function uploadImage(file: File): Promise<string | undefined> {
    if (!canSend) return undefined;
    uploading += 1;
    error = '';
    try {
      return await onUploadImage(await prepareImage(file));
    } catch (problem) {
      error = uploadProblem(problem);
      return undefined;
    } finally { uploading -= 1; }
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
    } finally { sending = false; }
  }
</script>

{#snippet styled(part: DisplayPart)}{#if part.type === 'strong'}<strong>{part.text}</strong>{:else if part.type === 'strong-em'}<strong><em>{part.text}</em></strong>{:else if part.type === 'em'}<em>{part.text}</em>{:else if part.type === 'code'}<code>{part.text}</code>{:else}{part.text}{/if}{/snippet}
{#snippet presence(after: string | undefined)}
  {#each notes.filter((note) => note.after === after) as note (note.id)}<p class="note rise">{note.kind === 'renamed' ? note.text : `${alias(note.memberId)} ${note.kind}`}</p>{/each}
{/snippet}

<main class="timeline" bind:this={timeline}>
  <div class="column">
    {@render children?.()}
    <div class="log" role="log" aria-label="Conversation messages" aria-live="polite" aria-relevant="additions">
      {@render presence(undefined)}
      {#each transcript as message, index (message.id)}
        {@const own = message.authorId === view?.selfId}
        {@const parts = linkAddresses(formatMessage(message.text))}
        {@const images = imageLinks(parts, location.origin)}
        {@const text = withoutHostedImages(parts, images)}
        {@const follows = transcript[index - 1]?.authorId === message.authorId && !notes.some((note) => note.after === transcript[index - 1].id)}
        <article class="rise" class:own class:follows data-message-id={message.id} data-author-id={message.authorId}>
          {#if !follows}<span class="author" style:background={own ? null : colors.get(message.authorId)}>{own ? 'You' : alias(message.authorId)}</span>{/if}
          {#if text.length}<div class="bubble">{#each text as part, index (index)}{#if part.href}<a href={part.href} title={part.href} target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">{@render styled(part)}</a>{:else}{@render styled(part)}{/if}{/each}</div>{/if}
          {#each images as link (link.href)}<div class="images"><RemoteImage {link} /></div>{/each}
          {#if own && message.receipts && (message.id === lastOwn || undeliveredCount(message.receipts) > 0)}
            {#if message.receipts.waiting}
              <span class="status">{formatReceiptSummary(message.receipts)}</span>
            {:else}
              <details class="status"><summary>{formatReceiptSummary(message.receipts)}</summary>
                {#each message.receipts.recipients as recipient (recipient.peerId)}
                  <div>{alias(recipient.peerId)}: {formatRecipientStatus(recipient.status)}</div>
                {/each}
              </details>
            {/if}
          {/if}
        </article>
        {@render presence(message.id)}
      {/each}
    </div>
    <p class="typing" role="status" aria-live="polite" aria-atomic="true">{formatTyping((view?.typingMembers ?? []).map((member) => member.alias))}</p>
  </div>
</main>

<footer>
  <div class="composer">
    {#if missed.length}<button class="missed" type="button" onclick={showMissed}>↑ {missed.length === 1 ? 'An earlier message' : `${missed.length} earlier messages`} just arrived</button>{/if}
    {#if error}<p class="error" role="alert">{error}</p>{:else if uploading}<p class="uploading" role="status">Uploading image…</p>{/if}
    <div class="entry">
      {#if selfName}<NameTab name={selfName} {onRename} />{/if}
      <MessageEditor bind:value={draft} {hint} canSend={canSend && !sending} onSubmit={() => void send()} {onTyping} onImage={uploadImage} />
    </div>
    <p class="promise">Messages are end-to-end encrypted and never saved. Pasted images are not encrypted and stay on the server until the room ends.</p>
  </div>
</footer>

<style>
  .timeline { flex:1; overflow-y:auto; padding:16px; }
  .column { max-width:820px; min-height:100%; margin:0 auto; display:flex; flex-direction:column; justify-content:flex-end; }
  .log { display:flex; flex-direction:column; }
  /* Name tags on the left, everyone's messages in one column beside them. */
  article { display:grid; grid-template-columns:92px minmax(0,1fr); align-items:start; justify-items:start; margin-top:14px; }
  article.follows { margin-top:2px; }
  .author { min-width:80px; max-width:88px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; padding:0 8px; margin-top:8px; font-size:15px; line-height:26px; font-weight:700; color:#14120f; }
  .own .author { background:var(--acc); color:var(--on); }
  .bubble { grid-column:2; max-width:100%; padding:8px 14px; background:var(--panel); white-space:pre-wrap; overflow-wrap:anywhere; }
  .own .bubble { background:var(--soft); }
  .bubble a { text-decoration:underline; }
  .bubble strong { font-weight:700; }
  .bubble code { font-family:monospace; background:color-mix(in srgb,currentColor 16%,transparent); padding:1px 5px; }
  .images { grid-column:2; max-width:100%; }
  .status { grid-column:2; font-size:14px; color:var(--mute); padding-top:3px; }
  summary { cursor:pointer; list-style:none; }
  summary::-webkit-details-marker { display:none; }
  .note { margin:12px 0 0 92px; font-size:15px; color:var(--mute); }
  .typing { min-height:30px; padding:6px 0 0 92px; font-size:15px; color:var(--hot); }
  footer { flex:none; padding:0 16px max(14px,env(safe-area-inset-bottom)); }
  .composer { position:relative; max-width:820px; margin:0 auto; }
  /* The name tab and the message box read as one control: focus in either lights both. */
  .entry:focus-within :global(.box), .entry:focus-within :global(.tab) { border-color:var(--acc); }
  .entry:focus-within :global(.tab) { border-bottom-color:var(--panel); }
  /* The delay skips late messages that are already in view. */
  .missed { position:absolute; bottom:calc(100% + 8px); left:50%; translate:-50%; white-space:nowrap; min-height:40px; padding:0 16px; background:var(--panel); border:2px solid var(--hot); font-size:15px; animation:appear .5s step-end; }
  @keyframes appear { from { visibility:hidden; } }
  .error { padding-bottom:8px; font-size:15px; color:var(--hot); }
  .uploading { padding-bottom:8px; font-size:15px; color:var(--mute); }
  .promise { margin-top:8px; font-size:14px; color:var(--mute); }
  @media (max-width:640px) {
    article { grid-template-columns:minmax(0,1fr); }
    .author { margin-top:0; }
    .bubble, .images, .status { grid-column:1; }
    .note { margin-left:0; }
    .typing { padding-left:0; }
  }
</style>
