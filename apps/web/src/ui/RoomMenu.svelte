<script lang="ts">
  import { maxNicknameLength, validateNickname } from '@msginq/protocol';
  import { nicknameRefusals, type NicknameProblem } from '../room/nickname';
  import type { RoomPerson } from '../room/session';
  import { presenceLabel } from './connection';
  import ConnectionDetails from './ConnectionDetails.svelte';

  let {
    people,
    colors,
    selfId,
    creator,
    link,
    readDetails,
    onRename,
    onReplace,
    onLeave,
  }: {
    people: readonly RoomPerson[];
    colors: ReadonlyMap<string, string>;
    selfId?: string;
    creator: boolean;
    link: string;
    readDetails: () => string;
    onRename: (name: string) => NicknameProblem | undefined;
    onReplace: () => void;
    onLeave: () => void;
  } = $props();
  let confirming = $state(false);
  // The name being typed, while the reader is renaming themself.
  let renaming = $state<string | null>(null);
  let refusal = $state('');
  const valid = (name: string) => {
    try {
      validateNickname(name);
      return true;
    } catch {
      return false;
    }
  };
  function rename(event: SubmitEvent) {
    event.preventDefault();
    if (renaming === null || !valid(renaming)) return;
    const current = people.find((person) => person.memberId === selfId);
    // Keeping the name you have is no rename.
    if (current && renaming.trim() === current.alias) {
      renaming = null;
      return;
    }
    const problem = onRename(renaming);
    if (problem) {
      refusal = nicknameRefusals[problem];
      return;
    }
    renaming = null;
  }
</script>

<div class="menu rise" id="room-menu" role="group" aria-label="Room menu">
  <h2>In this room</h2>
  <ul aria-label="People">
    {#each people as person (person.memberId)}
      <li class="person" class:away={person.presence !== 'online' && person.memberId !== selfId}>
        <span class="dot" style:--tag={person.memberId === selfId ? 'var(--acc)' : colors.get(person.memberId)}></span>
        {#if person.memberId === selfId && renaming !== null}
          <form class="rename" onsubmit={rename}>
            <!-- svelte-ignore a11y_autofocus -->
            <input
              aria-label="Your name"
              maxlength={maxNicknameLength}
              autocomplete="off"
              autofocus
              bind:value={renaming}
              aria-invalid={refusal !== ''}
              aria-describedby={refusal ? 'rename-refusal' : undefined}
              oninput={() => {
                refusal = '';
              }}
              onkeydown={(event) => {
                if (event.key === 'Escape') {
                  event.stopPropagation();
                  renaming = null;
                }
              }}
            />
            <button type="submit" class="quiet" disabled={!valid(renaming)}>Save</button>
            {#if refusal}<p id="rename-refusal" class="refusal" role="alert">{refusal}</p>{/if}
          </form>
        {:else}
          <span class="name">{person.alias}</span>
          {#if person.role === 'creator'}<small>host</small>{/if}
          {#if person.memberId === selfId}
            <small>you</small>
            <button
              type="button"
              class="edit quiet"
              onclick={() => {
                renaming = person.alias;
                refusal = '';
              }}
            >
              Rename
            </button>
          {/if}
        {/if}
        {#if person.memberId !== selfId && person.presence !== 'online'}<small>{presenceLabel(person)}</small>{/if}
      </li>
    {/each}
  </ul>
  {#if creator}
    <label for="invite-link">Invite link</label>
    <input id="invite-link" readonly value={link} onfocus={(event) => event.currentTarget.select()} />
    <button type="button" class="quiet" onclick={onReplace}>Replace invite link</button>
  {/if}
  {#if confirming}
    <p>{creator ? 'End it for everyone? All messages disappear.' : 'Leave? Your copy of the messages disappears.'}</p>
    <div class="pair">
      <button
        type="button"
        class="quiet"
        onclick={() => {
          confirming = false;
        }}
      >
        Stay
      </button>
      <button type="button" class="primary" onclick={onLeave}>{creator ? 'End room' : 'Leave'}</button>
    </div>
  {:else}
    <button
      type="button"
      class="quiet"
      onclick={() => {
        confirming = true;
      }}
    >
      {creator ? 'End room for everyone' : 'Leave room'}
    </button>
  {/if}
  <ConnectionDetails read={readDetails} />
</div>

<style>
  .menu {
    position: absolute;
    z-index: 5;
    top: 68px;
    right: 0;
    width: min(304px, 100%);
    max-height: calc(100% - 68px);
    overflow: auto;
    padding: 18px;
    background: var(--panel);
    border: 1px solid var(--line);
  }
  h2,
  label {
    display: block;
    font-size: 17px;
    font-weight: 700;
    margin-bottom: 6px;
  }
  ul {
    list-style: none;
    margin: 0 0 14px;
    padding: 0;
  }
  .person {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 4px 0;
  }
  .dot {
    width: 12px;
    height: 12px;
    flex: none;
    border: 1px solid var(--tag);
    background: var(--tag);
  }
  .away .dot {
    background: none;
    border-color: var(--mute);
  }
  small {
    color: var(--mute);
    font-size: 15px;
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .edit {
    margin-left: auto;
    height: 32px;
    padding: 0 10px;
    font-size: 15px;
  }
  .rename {
    display: flex;
    flex: 1;
    flex-wrap: wrap;
    gap: 6px;
    min-width: 0;
  }
  .rename input {
    flex: 1;
  }
  .refusal {
    flex-basis: 100%;
    margin: 0;
    font-size: 15px;
    color: var(--hot);
  }
  .rename input {
    height: 32px;
    min-width: 0;
  }
  .rename button {
    height: 32px;
    padding: 0 10px;
    font-size: 15px;
  }
  input {
    width: 100%;
    height: 44px;
    padding: 0 12px;
    border: 1px solid var(--line);
    background: var(--bg);
    color: var(--ink);
    text-overflow: ellipsis;
  }
  .menu > .quiet {
    width: 100%;
    margin-top: 8px;
  }
  p {
    margin: 14px 0 10px;
  }
  .pair {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  .pair button {
    height: 44px;
    padding: 0;
  }
</style>
