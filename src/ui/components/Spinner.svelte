<script lang="ts">
  /** Read out by screen readers. Leave it out when the text next to the spinner already says what is loading. */
  let { label }: { label?: string } = $props();
</script>

{#if label}
  <span class="spinner" role="img" aria-label={label}></span>
{:else}
  <span class="spinner" aria-hidden="true"></span>
{/if}
