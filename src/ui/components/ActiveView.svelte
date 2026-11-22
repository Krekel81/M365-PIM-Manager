<script lang="ts">
  import { ACTION_LABEL, app } from '../state.svelte';
  import { defaultDuration } from '@/lib/duration';
  import { formatMinutes, timeLeft } from '../format';
  import Cooldown from './Cooldown.svelte';
  import Spinner from './Spinner.svelte';

  const rows = $derived(
    app.items
      .map((item) => ({ item, entry: app.activeByKey.get(item.key) }))
      .filter((r): r is { item: typeof r.item; entry: NonNullable<typeof r.entry> } => !!r.entry)
      .sort((a, b) => Number(a.entry.permanent) - Number(b.entry.permanent)),
  );
</script>

{#if rows.length === 0}
  <p class="muted center">Nothing is active right now.</p>
{:else}
  <ul class="items">
    {#each rows as { item, entry } (item.key)}
      {@const doing = app.working(item.key)}
      <li class="item">
        <div class="body">
          <div class="name"><span class="title">{item.name}</span></div>
          <div class="detail"><span>{item.detail}</span></div>
          {#if entry.state === 'active' && !entry.permanent}
            <Cooldown start={entry.startDateTime} />
          {/if}
        </div>
        <div class="state">
          {#if doing}
            <span class="badge busy" role="status"><Spinner />{ACTION_LABEL[doing]}</span>
          {:else if entry.state === 'pending'}
            <span class="badge warn">Waiting for approval</span>
            <button class="small" onclick={() => app.call({ type: 'cancel', key: item.key }, { success: 'Request cancelled.' })}>Cancel</button>
          {:else if entry.permanent}
            <span class="badge" title="Assigned outside of a PIM activation">Assigned</span>
          {:else}
            <span class="badge ok" title={entry.endDateTime ?? ''}>{timeLeft(entry.endDateTime, app.now)}</span>
            <button
              class="small"
              disabled={app.tooSoon(entry.startDateTime)}
              title={app.tooSoon(entry.startDateTime)
                ? 'Reactivating deactivates first, which PIM cannot do in the first 5 minutes after activation'
                : `Start over with your default of ${formatMinutes(defaultDuration(item, app.sync))}`}
              onclick={() => app.reactivate(item)}>Reactivate</button
            >
            <button
              class="small danger"
              disabled={app.tooSoon(entry.startDateTime)}
              title={app.tooSoon(entry.startDateTime) ? 'PIM cannot deactivate in the first 5 minutes after activation' : 'Deactivate now'}
              onclick={() => app.call({ type: 'deactivate', key: item.key }, { success: `${item.name} deactivated.` })}>Deactivate</button
            >
          {/if}
        </div>
      </li>
    {/each}
  </ul>
{/if}
