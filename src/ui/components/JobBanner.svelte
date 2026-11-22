<script lang="ts">
  import { app } from '../state.svelte';
  import { formatClock } from '../format';
  import Spinner from './Spinner.svelte';

  // Only while a job runs. Once it ends, the list shows what is active and the desktop notification
  // gives the result: always for a failure, and for the rest when turned on in Settings.
  const job = $derived(app.jobRunning ? app.job : null);

  /** What the job is doing. Once every item has a result, it waits for the list to catch up. */
  const progress = $derived.by(() => {
    if (!job) return '';
    if (job.results.length >= job.total) return 'Updating the list...';
    if (job.kind === 'reactivate') return 'Reactivating...';
    return `Working ${job.results.length}/${job.total}...`;
  });

  const LABEL = { activated: 'Activated', pending: 'Waiting for approval', skipped: 'Skipped', failed: 'Failed' } as const;
</script>

{#if job}
  <section class="job">
    <div class="job-head">
      <strong>{job.label}</strong>
      <span class="muted progress" role="status"><Spinner />{progress}</span>
    </div>
    <p class="muted">A sign-in window may open for roles that need MFA or an authentication context.</p>
    {#if job.results.length > 0}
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
    {/if}
  </section>
{/if}
