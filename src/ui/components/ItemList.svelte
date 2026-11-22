<script lang="ts">
  import type { EligibleItem } from '@/lib/model';
  import { defaultDuration } from '@/lib/duration';
  import { moveKey } from '@/lib/sorting';
  import { ACTION_LABEL, app } from '../state.svelte';
  import { formatMinutes, timeLeft } from '../format';
  import Cooldown from './Cooldown.svelte';
  import Requirements from './Requirements.svelte';
  import Spinner from './Spinner.svelte';

  let {
    items,
    selected = $bindable(),
    reorder,
    onactivate,
    onquick,
  }: {
    items: EligibleItem[];
    selected: string[];
    reorder: boolean;
    onactivate: (key: string) => void;
    onquick: (item: EligibleItem) => void;
  } = $props();

  let dragKey = $state<string | null>(null);
  let overKey = $state<string | null>(null);

  const KIND = { entra: 'Entra', group: 'Group' } as const;

  function toggle(key: string) {
    selected = selected.includes(key) ? selected.filter((k) => k !== key) : [...selected, key];
  }

  function drop(target: string) {
    if (!dragKey || dragKey === target) return;
    const full = app.items.map((i) => i.key);
    const next = moveKey(full, full.indexOf(dragKey), full.indexOf(target));
    void app.save('order', next);
    dragKey = overKey = null;
  }

  function move(key: string, delta: number) {
    const idx = items.findIndex((i) => i.key === key);
    const target = items[idx + delta];
    if (!target) return;
    const full = app.items.map((i) => i.key);
    void app.save('order', moveKey(full, full.indexOf(key), full.indexOf(target.key)));
  }
</script>

<ul class="items">
  {#each items as item (item.key)}
    {@const active = app.activeByKey.get(item.key)}
    {@const doing = app.working(item.key)}
    <li
      class="item"
      class:selected={selected.includes(item.key)}
      class:over={overKey === item.key}
      draggable={reorder}
      ondragstart={(e) => {
        dragKey = item.key;
        e.dataTransfer?.setData('text/plain', item.key);
      }}
      ondragover={(e) => {
        if (!reorder) return;
        e.preventDefault();
        overKey = item.key;
      }}
      ondragleave={() => overKey === item.key && (overKey = null)}
      ondrop={(e) => {
        e.preventDefault();
        drop(item.key);
      }}
      ondragend={() => (dragKey = overKey = null)}
    >
      {#if reorder}
        <span class="handle" title="Drag to reorder" aria-hidden="true">&#x2630;</span>
        <span class="move">
          <button class="icon small" aria-label="Move up" onclick={() => move(item.key, -1)}>&#x25b2;</button>
          <button class="icon small" aria-label="Move down" onclick={() => move(item.key, 1)}>&#x25bc;</button>
        </span>
      {:else}
        <input
          type="checkbox"
          aria-label={`Select ${item.name}`}
          checked={selected.includes(item.key)}
          disabled={active?.state === 'active' || !!doing}
          onchange={() => toggle(item.key)}
        />
      {/if}
      <button
        class="star"
        class:on={app.isFavourite(item.key)}
        aria-label={app.isFavourite(item.key) ? 'Remove from favourites' : 'Add to favourites'}
        onclick={() => app.toggleFavourite(item.key)}>{app.isFavourite(item.key) ? '★' : '☆'}</button
      >
      <div class="body">
        <div class="name">
          <span class="kind {item.kind}">{KIND[item.kind]}</span>
          <span class="title" title={item.name}>{item.name}</span>
        </div>
        <div class="detail">
          <span title={item.detail}>{item.detail}</span>
          <Requirements req={item.requirements} />
          <span class="muted">max {formatMinutes(item.requirements.maxDurationMinutes)}</span>
        </div>
        {#if active?.state === 'active' && !active.permanent && !reorder}
          <Cooldown start={active.startDateTime} />
        {/if}
      </div>
      <div class="state">
        {#if doing}
          <span class="badge busy" role="status"><Spinner />{ACTION_LABEL[doing]}</span>
        {:else if active?.state === 'active'}
          <span class="badge ok" title={active.endDateTime ?? 'Permanent'}>{timeLeft(active.endDateTime, app.now)}</span>
          {#if !active.permanent && !reorder}
            <button
              class="small"
              disabled={app.tooSoon(active.startDateTime)}
              title={app.tooSoon(active.startDateTime)
                ? 'Reactivating deactivates first, which PIM cannot do in the first 5 minutes after activation'
                : `Start over with your default of ${formatMinutes(defaultDuration(item, app.sync))}`}
              onclick={() => app.reactivate(item)}>Reactivate</button
            >
          {/if}
        {:else if active?.state === 'pending'}
          <span class="badge warn">Pending</span>
        {:else if !reorder}
          <button class="icon bolt" title="Auto-elevate with the default justification" aria-label="Auto-elevate" onclick={() => onquick(item)}
            >&#x26a1;</button
          >
          <button class="small" onclick={() => onactivate(item.key)}>Activate</button>
        {/if}
      </div>
    </li>
  {/each}
</ul>
