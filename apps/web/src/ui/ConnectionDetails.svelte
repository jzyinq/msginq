<script lang="ts">
  import { copyText } from './clipboard';

  let { read }: { read: () => string } = $props();
  let open = $state(false);
  let report = $state('');
  let copied = $state(false);

  $effect(() => {
    if (!open) return;
    const update = () => {
      report = read();
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  });
  async function copy() {
    copied = await copyText(Promise.resolve(report));
  }
</script>

<details bind:open>
  <summary>Connection details</summary>
  <pre>{report}</pre>
  <button type="button" class="quiet" onclick={() => void copy()}>{copied ? 'Copied' : 'Copy details'}</button>
</details>

<style>
  details {
    margin-top: 12px;
    font-size: 15px;
    text-align: left;
    max-width: 100%;
  }
  summary {
    min-height: 32px;
    line-height: 32px;
    cursor: pointer;
    color: var(--mute);
  }
  pre {
    margin: 4px 0 8px;
    max-height: 220px;
    overflow: auto;
    padding: 10px 12px;
    border: 1px solid var(--line);
    background: var(--bg);
    font:
      12px/1.6 ui-monospace,
      monospace;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  button {
    width: 100%;
  }
</style>
