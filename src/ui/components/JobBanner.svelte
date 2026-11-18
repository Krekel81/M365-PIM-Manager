<script lang="ts">
  import { app } from '../state.svelte';
  import { formatClock } from '../format';
  import Spinner from './Spinner.svelte';

  let dismissed = $state<string | null>(null);
  const job = $derived(app.job);
  const running = $derived(app.jobRunning);
  const recent = $derived(!!job && (running || app.now - new Date(job.startedAt).getTime() < 10 * 60_000));

  /** What the job is doing. Once every item has a result, it waits for the list to catch up. */
  const progress = $derived.by(() => {
    if (!job) return '';
    if (job.results.length >= job.total) return 'Updating the list...';
    if (job.kind === 'reactivate') return 'Reactivating...';
    return `Working ${job.results.length}/${job.total}...`;
  });

  const LABEL = { activated: 'Activated', pending: 'Waiting for approval', skipped: 'Skipped', failed: 'Failed' } as const;
</script>

{#if job && recent && dismissed !== job.id}
  <section class="job" class:running>
    <div class="job-head">
      <strong>{job.label}</strong>
      {#if running}
        <span class="muted progress" role="status"><Spinner />{progress}</span>
      {:else}
        <span class="muted">Done</span>
        <button class="icon small" aria-label="Dismiss" onclick={() => (dismissed = job.id)}>&#x2715;</button>
      {/if}
    </div>
    {#if running}
      <p class="muted">A sign-in window may open for roles that need MFA or an authentication context.</p>
    {/if}
    <ul>
      {#each job.results as r (r.key)}
        <li class={r.status}>
          <span class="status">{LABEL[r.status]}</span>
          <span>{r.name}</span>
          {#if r.status === 'activated' && r.endDateTime}
            <small class="muted">Until {formatClock(r.endDateTime, app.now)}</small>
          {:else if r.message}
            <small class="muted">{r.message}</small>
          {/if}
        </li>
      {/each}
    </ul>
  </section>
{/if}
