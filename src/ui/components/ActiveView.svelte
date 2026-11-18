<script lang="ts">
  import { app } from '../state.svelte';
  import { timeLeft } from '../format';

  const rows = $derived(
    app.items
      .map((item) => ({ item, entry: app.activeByKey.get(item.key) }))
      .filter((r): r is { item: typeof r.item; entry: NonNullable<typeof r.entry> } => !!r.entry)
      .sort((a, b) => Number(a.entry.permanent) - Number(b.entry.permanent)),
  );

  function tooSoon(start: string | null): boolean {
    return !!start && app.now - new Date(start).getTime() < 5 * 60_000;
  }
</script>

{#if rows.length === 0}
  <p class="muted center">Nothing is active right now.</p>
{:else}
  <ul class="items">
    {#each rows as { item, entry } (item.key)}
      <li class="item">
        <div class="body">
          <div class="name"><span class="title">{item.name}</span></div>
          <div class="detail"><span>{item.detail}</span></div>
        </div>
        <div class="state">
          {#if entry.state === 'pending'}
            <span class="badge warn">Waiting for approval</span>
            <button class="small" disabled={app.busy} onclick={() => app.call({ type: 'cancel', key: item.key }, { success: 'Request cancelled.' })}
              >Cancel</button
            >
          {:else if entry.permanent}
            <span class="badge" title="Assigned outside of a PIM activation">Assigned</span>
          {:else}
            <span class="badge ok" title={entry.endDateTime ?? ''}>{timeLeft(entry.endDateTime, app.now)}</span>
            <button
              class="small"
              disabled={app.busy || tooSoon(entry.startDateTime)}
              title={tooSoon(entry.startDateTime) ? 'PIM allows renewing 5 minutes after activation' : 'Deactivate and activate again'}
              onclick={() => app.call({ type: 'renew', key: item.key })}>Renew</button
            >
            <button
              class="small danger"
              disabled={app.busy || tooSoon(entry.startDateTime)}
              title={tooSoon(entry.startDateTime) ? 'PIM allows deactivation 5 minutes after activation' : 'Deactivate now'}
              onclick={() => app.call({ type: 'deactivate', key: item.key }, { success: `${item.name} deactivated.` })}>Deactivate</button
            >
          {/if}
        </div>
      </li>
    {/each}
  </ul>
{/if}
