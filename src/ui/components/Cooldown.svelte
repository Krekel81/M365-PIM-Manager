<script lang="ts">
  import { app } from '../state.svelte';
  import { formatMinutes } from '../format';

  /**
   * Start of the activation. PIM refuses to deactivate it, and so to reactivate it, in its first 5 minutes.
   * The line says so in words with a clock, not a spinner, because nothing is loading in the meantime.
   */
  let { start }: { start: string | null } = $props();

  const left = $derived(app.waitLeft(start));
</script>

{#if left > 0}
  <div class="cooldown">
    <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.25" /><path d="M8 4.5V8l2.25 1.5" /></svg>
    PIM cannot deactivate in the first 5 minutes.
    <span class="when">Possible in {formatMinutes(Math.ceil(left / 60_000))}.</span>
  </div>
{/if}
