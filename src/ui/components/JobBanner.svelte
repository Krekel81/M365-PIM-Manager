<script lang="ts">
  import { app } from '../state.svelte';
  import { formatClock } from '../format';

  let dismissed = $state<string | null>(null);
  const job = $derived(app.job);
  const recent = $derived(!!job && (job.running || app.now - new Date(job.startedAt).getTime() < 10 * 60_000));

  const LABEL = { activated: 'Activated', pending: 'Waiting for approval', skipped: 'Skipped', failed: 'Failed' } as const;
</script>

{#if job && recent && dismissed !== job.id}
  <section class="job" class:running={job.running}>
    <div class="job-head">
      <strong>{job.label}</strong>
      <span class="muted">{job.running ? `Working ${job.results.length}/${job.total}...` : 'Done'}</span>
      {#if !job.running}
        <button class="icon small" aria-label="Dismiss" onclick={() => (dismissed = job.id)}>&#x2715;</button>
      {/if}
    </div>
    {#if job.running}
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
