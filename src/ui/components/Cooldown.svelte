<script lang="ts">
  import { app } from '../state.svelte';
  import { formatMinutes } from '../format';
  import Spinner from './Spinner.svelte';

  /** Start of the activation. PIM allows ending it 5 minutes later. */
  let { start }: { start: string | null } = $props();

  const left = $derived(app.waitLeft(start));
</script>

{#if left > 0}
  <span class="badge wait" title="PIM allows deactivating and reactivating 5 minutes after activation">
    <Spinner />ready in {formatMinutes(Math.ceil(left / 60_000))}
  </span>
{/if}
