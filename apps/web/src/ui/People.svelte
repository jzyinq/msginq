<script lang="ts">
  import type { RoomView } from '../room/session';
  let { view }: { view: RoomView } = $props();
</script>

<aside class="people" aria-label="People">
  <h2>People</h2>
  {#each view.people as person (person.memberId)}
    <div class="person">
      <span class:online={person.presence === 'online'} class="presence" aria-hidden="true"></span>
      <span><strong>{person.alias}</strong>
        {#if person.role === 'creator'}<small>Creator</small>{/if}
        {#if view.role === 'creator' && person.role === 'guest' && person.inviteLabel}<small>{person.inviteLabel}</small>{/if}
        <small>{person.presence}</small>
      </span>
    </div>
  {/each}
</aside>

<style>
  .people { padding:24px; border-left:2px solid var(--line); }
  h2 { font-size:1rem; margin:0 0 20px; }
  .person { display:flex; gap:10px; align-items:start; margin-bottom:16px; }
  .presence { width:13px; height:13px; border:2px solid var(--ink); border-radius:50%; margin-top:5px; flex:none; }
  .presence.online { background:var(--ink); }
  small { display:block; color:var(--muted); }
  @media(max-width:700px) { .people { border-left:0; border-top:2px solid var(--line); } }
</style>
