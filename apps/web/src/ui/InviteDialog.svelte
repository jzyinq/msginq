<script lang="ts">
  import { Dialog } from 'bits-ui';

  let { open, label, url, onClose }: { open: boolean; label: string; url: string; onClose: () => void } = $props();
  let feedback = $state('');

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      feedback = 'Link copied.';
    } catch {
      feedback = 'Could not copy. Select the link below and copy it manually.';
    }
  }
</script>

<Dialog.Root {open} onOpenChange={(value) => { if (!value) { feedback = ''; onClose(); } }}>
  <Dialog.Portal>
    <Dialog.Overlay class="overlay" />
    <Dialog.Content class="dialog">
      <Dialog.Title>Single-use invite</Dialog.Title>
      <Dialog.Description>Share this link with one person. Their invite label is {label}.</Dialog.Description>
      <label for="invite-url">Invite link</label>
      <textarea id="invite-url" readonly rows="3" value={url} onclick={(event) => event.currentTarget.select()}></textarea>
      <div class="actions">
        <button type="button" onclick={() => void copy()}>Copy link</button>
        <Dialog.Close>Close</Dialog.Close>
      </div>
      <p role="status">{feedback}</p>
    </Dialog.Content>
  </Dialog.Portal>
</Dialog.Root>

<style>
  :global(.overlay) { position:fixed; inset:0; background:#0009; z-index:10; }
  :global(.dialog) { position:fixed; z-index:11; top:50%; left:50%; transform:translate(-50%, -50%); width:min(480px, calc(100% - 32px)); max-height:calc(100vh - 32px); overflow:auto; padding:24px; background:var(--surface); color:var(--ink); border:2px solid var(--line); border-radius:6px; box-shadow:6px 6px 0 var(--shadow); }
  :global(.dialog h2) { font-size:1.5rem; font-weight:900; margin:0 0 12px; }
  :global(.dialog p) { margin:0 0 16px; }
  .actions { display:flex; flex-wrap:wrap; gap:8px; margin-top:12px; }
  .actions button:first-child { background:var(--yellow); color:#171611; border-color:#171611; }
</style>
