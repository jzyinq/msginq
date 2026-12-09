<script lang="ts">
  import type { RoomPerson } from '../room/session';
  import { presenceLabel } from './connection';
  import ConnectionDetails from './ConnectionDetails.svelte';

  let { people, colors, selfId, creator, link, readDetails, onReplace, onLeave }: {
    people: readonly RoomPerson[]; colors: ReadonlyMap<string, string>; selfId?: string; creator: boolean; link: string;
    readDetails: () => string;    onReplace: () => void; onLeave: () => void;
  } = $props();
  let confirming = $state(false);
</script>

<div class="menu rise" id="room-menu" role="group" aria-label="Room menu">
  <h2>In this room</h2>
  <ul aria-label="People">
    {#each people as person (person.memberId)}
      <li class="person" class:away={person.presence !== 'online' && person.memberId !== selfId}>
        <span class="dot" style:--tag={person.memberId === selfId ? 'var(--acc)' : colors.get(person.memberId)}></span>
        <span class="name">{person.alias}</span>
        {#if person.memberId === selfId && person.alias !== 'You'}<small>you</small>{/if}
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
      <button type="button" class="quiet" onclick={() => { confirming = false; }}>Stay</button>
      <button type="button" class="primary" onclick={onLeave}>{creator ? 'End room' : 'Leave'}</button>
    </div>
  {:else}
    <button type="button" class="quiet" onclick={() => { confirming = true; }}>{creator ? 'End room for everyone' : 'Leave room'}</button>
  {/if}
  <ConnectionDetails read={readDetails} />
</div>

<style>
  .menu { position:absolute; z-index:5; top:68px; right:0; width:min(304px,100%); max-height:calc(100% - 68px); overflow:auto; padding:18px; background:var(--panel); border:1px solid var(--line); }
  h2, label { display:block; font-size:17px; font-weight:700; margin-bottom:6px; }
  ul { list-style:none; margin:0 0 14px; padding:0; }
  .person { display:flex; align-items:center; gap:10px; padding:4px 0; }
  .dot { width:12px; height:12px; flex:none; border:1px solid var(--tag); background:var(--tag); }
  .away .dot { background:none; border-color:var(--mute); }
  small { color:var(--mute); font-size:15px; }
  input { width:100%; height:44px; padding:0 12px; border:1px solid var(--line); background:var(--bg); color:var(--ink); text-overflow:ellipsis; }
  .menu > .quiet { width:100%; margin-top:8px; }
  p { margin:14px 0 10px; }
  .pair { display:grid; grid-template-columns:1fr 1fr; gap:8px; }
  .pair button { height:44px; padding:0; }
</style>
