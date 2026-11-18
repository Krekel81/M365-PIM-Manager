<script lang="ts">
  import type { ActivationInput, EligibleItem } from '@/lib/model';
  import { defaultDuration } from '@/lib/duration';
  import { buildJustification } from '@/lib/template';
  import { app } from '../state.svelte';
  import { durationOptions, formatMinutes } from '../format';
  import Requirements from './Requirements.svelte';

  let { keys, onclose }: { keys: string[]; onclose: (done: boolean) => void } = $props();

  interface Row {
    item: EligibleItem;
    duration: number;
    options: number[];
    override: boolean;
    justification: string;
    ticket: string;
    remember: boolean;
  }

  const items = app.items.filter((i) => keys.includes(i.key));
  let justification = $state(app.sync.settings.template);
  let ticket = $state('');
  let rows = $state<Row[]>(
    items.map((item) => {
      const duration = defaultDuration(item, app.sync);
      return {
        item,
        duration,
        options: durationOptions(item.requirements.maxDurationMinutes, duration),
        override: false,
        justification: '',
        ticket: '',
        remember: false,
      };
    }),
  );

  const needsTicket = $derived(rows.some((r) => r.item.requirements.ticket));
  const settings = $derived(app.sync.settings);

  /** The item's own ticket when it has one, otherwise the shared ticket. Blank counts as none. */
  function ticketFor(row: Row): string {
    return ((row.override && row.ticket.trim()) || ticket).trim();
  }

  /** The item's own text when it has one, otherwise the shared text. Still with its variables. */
  function textFor(row: Row): string {
    return row.override && row.justification.trim() ? row.justification : justification;
  }

  function render(row: Row): string {
    return buildJustification(textFor(row), { item: row.item, account: app.account, ticket: ticketFor(row) }, settings.marker, settings.markerPosition);
  }

  const missing = $derived(rows.filter((r) => r.item.requirements.ticket && !ticketFor(r)).map((r) => r.item.name));

  /** The marker alone is not a justification. */
  function hasText(row: Row): boolean {
    const marker = settings.marker.trim();
    const text = render(row);
    return !!(marker ? text.split(marker).join('') : text).trim();
  }

  const unjustified = $derived(rows.filter((r) => r.item.requirements.justification && !hasText(r)).map((r) => r.item.name));

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    const inputs: ActivationInput[] = rows.map((r) => {
      const t = ticketFor(r);
      return {
        key: r.item.key,
        justification: render(r),
        // Kept so a reactivation can fill in the variables again, with the date of that day.
        template: textFor(r),
        ticketNumber: t || undefined,
        ticketSystem: settings.ticketSystem || undefined,
        durationMinutes: r.duration,
      };
    });
    const prefs = { ...app.sync.itemPrefs };
    let changed = false;
    for (const r of rows) {
      if (r.remember) {
        prefs[r.item.key] = { ...prefs[r.item.key], durationMinutes: r.duration };
        changed = true;
      }
    }
    if (changed) void app.save('itemPrefs', prefs);
    onclose(true);
    const label = rows.length === 1 ? rows[0].item.name : `${rows.length} items`;
    await app.call({ type: 'activate', inputs, label });
  }
</script>

<svelte:window
  onkeydown={(e) => {
    // Leaves the key alone when a confirmation above this dialog took it, or while an input method is composing.
    if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
    // Marks it as handled, so the browser does not also close the popup.
    e.preventDefault();
    onclose(false);
  }}
/>

<div class="backdrop" role="presentation" onclick={(e) => e.target === e.currentTarget && onclose(false)}>
  <form class="dialog" onsubmit={submit}>
    <h2>Activate {rows.length === 1 ? rows[0].item.name : `${rows.length} items`}</h2>

    <label>
      Justification
      <textarea rows="3" bind:value={justification} maxlength="500"></textarea>
      <small class="muted">Variables: {'{role} {type} {scope} {date} {time} {user} {upn} {ticket}'}</small>
    </label>

    <label>
      Ticket number {needsTicket ? '(required)' : '(optional)'}
      <input type="text" bind:value={ticket} placeholder={settings.ticketSystem || 'Ticket'} />
    </label>

    <ul class="rows">
      {#each rows as row (row.item.key)}
        <li>
          <div class="row-head">
            <strong title={row.item.detail}>{row.item.name}</strong>
            <Requirements req={row.item.requirements} />
          </div>
          <div class="row-controls">
            <select bind:value={row.duration} aria-label="Duration">
              {#each row.options as d (d)}
                <option value={d}>{formatMinutes(d)}</option>
              {/each}
            </select>
            <label class="inline"><input type="checkbox" bind:checked={row.remember} /> Default for this item</label>
            {#if rows.length > 1}
              <label class="inline"><input type="checkbox" bind:checked={row.override} /> Own text</label>
            {/if}
          </div>
          {#if row.override}
            <textarea rows="2" bind:value={row.justification} placeholder="Justification for this item"></textarea>
            <input type="text" bind:value={row.ticket} placeholder="Ticket for this item" />
          {/if}
          <small class="preview" title="What PIM will receive">{render(row)}</small>
        </li>
      {/each}
    </ul>

    {#if missing.length}
      <p class="notice error">Needs a ticket number: {missing.join(', ')}</p>
    {/if}
    {#if unjustified.length}
      <p class="notice error">Needs a justification: {unjustified.join(', ')}</p>
    {/if}

    <div class="dialog-actions">
      <button type="button" onclick={() => onclose(false)}>Cancel</button>
      <button type="submit" class="primary" disabled={missing.length > 0 || unjustified.length > 0}>Activate</button>
    </div>
  </form>
</div>
