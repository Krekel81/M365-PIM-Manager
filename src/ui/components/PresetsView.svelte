<script lang="ts">
  import { browser } from 'wxt/browser';
  import type { Preset } from '@/lib/model';
  import { app } from '../state.svelte';
  import { shortcutsUrl } from '../format';
  import Spinner from './Spinner.svelte';

  let { selected, onrun }: { selected: string[]; onrun: () => void } = $props();

  let editing = $state<Preset | null>(null);
  /** Keys of the edited preset that are no longer eligible, listed so they can be removed. */
  let stale = $state<string[]>([]);
  let shortcuts = $state<Record<string, string>>({});

  $effect(() => {
    void browser.commands.getAll().then((all) => {
      const map: Record<string, string> = {};
      for (const c of all) if (c.name) map[c.name] = c.shortcut ?? '';
      shortcuts = map;
    });
  });

  const nameOf = (key: string) => app.items.find((i) => i.key === key)?.name ?? 'No longer eligible';

  function newPreset() {
    editing = { id: crypto.randomUUID(), name: '', itemKeys: [...selected], slot: null, template: '' };
    stale = [];
  }

  function edit(p: Preset) {
    editing = { ...p, itemKeys: [...p.itemKeys] };
    stale = p.itemKeys.filter((k) => !app.items.some((i) => i.key === k));
  }

  function usedSlots(except: string): Set<number> {
    return new Set(app.sync.presets.filter((p) => p.id !== except && p.slot).map((p) => p.slot!));
  }

  async function save() {
    if (!editing || !editing.name.trim() || editing.itemKeys.length === 0) return;
    const p = { ...$state.snapshot(editing), name: editing.name.trim() };
    const list = app.sync.presets.filter((x) => x.id !== p.id);
    const idx = app.sync.presets.findIndex((x) => x.id === p.id);
    list.splice(idx < 0 ? list.length : idx, 0, p);
    await app.save('presets', list);
    editing = null;
  }

  async function remove(id: string) {
    await app.save('presets', app.sync.presets.filter((p) => p.id !== id));
  }

  function toggleItem(key: string) {
    if (!editing) return;
    editing.itemKeys = editing.itemKeys.includes(key) ? editing.itemKeys.filter((k) => k !== key) : [...editing.itemKeys, key];
  }

  function run(p: Preset) {
    void app.call({ type: 'runPreset', id: p.id });
    onrun();
  }
</script>

{#if editing}
  <form
    class="panel"
    onsubmit={(e) => {
      e.preventDefault();
      void save();
    }}
  >
    <label>Name <input type="text" bind:value={editing.name} required placeholder="For example: Daily admin" /></label>
    <label>
      Keyboard shortcut slot
      <select bind:value={editing.slot}>
        <option value={null}>None</option>
        {#each Array.from({ length: 10 }, (_, i) => i + 1) as slot (slot)}
          <option value={slot} disabled={usedSlots(editing.id).has(slot)}>
            Slot {slot}{shortcuts[`preset-${slot}`] ? ` (${shortcuts[`preset-${slot}`]})` : ' (no key set)'}
          </option>
        {/each}
      </select>
    </label>
    <label>
      Justification template (optional)
      <textarea rows="2" bind:value={editing.template} placeholder={app.sync.settings.template}></textarea>
      <small class="muted">Leave empty to use the global template. {'{preset}'} inserts the preset name.</small>
    </label>
    <fieldset>
      <legend>Items ({editing.itemKeys.length})</legend>
      <ul class="pick">
        {#each app.items as item (item.key)}
          <li>
            <label class="inline">
              <input type="checkbox" checked={editing.itemKeys.includes(item.key)} onchange={() => toggleItem(item.key)} />
              {item.name} <small class="muted">{item.detail}</small>
            </label>
          </li>
        {/each}
        {#each stale as key (key)}
          <li>
            <label class="inline" title={key}>
              <input type="checkbox" checked={editing.itemKeys.includes(key)} onchange={() => toggleItem(key)} />
              No longer eligible <small class="muted">{key}</small>
            </label>
          </li>
        {/each}
      </ul>
    </fieldset>
    <div class="dialog-actions">
      <button type="button" onclick={() => (editing = null)}>Cancel</button>
      <button type="submit" class="primary" disabled={!editing.name.trim() || editing.itemKeys.length === 0}>Save preset</button>
    </div>
  </form>
{:else}
  <div class="toolbar">
    <button class="primary" onclick={newPreset}>{selected.length ? `New preset from ${selected.length} selected` : 'New preset'}</button>
    <button class="link" onclick={() => browser.tabs.create({ url: shortcutsUrl() })}>Set shortcut keys</button>
  </div>
  {#if app.sync.presets.length === 0}
    <p class="muted center">
      Presets activate a fixed set of roles and groups in one go, from here or with a keyboard shortcut.
    </p>
  {:else}
    <ul class="items">
      {#each app.sync.presets as p (p.id)}
        {@const runningPreset = app.requests.some((r) => r.type === 'runPreset' && r.id === p.id)}
        <li class="item preset">
          <div class="body">
            <div class="name">
              <span class="title">{p.name}</span>
              {#if p.slot}<span class="req" title="Keyboard shortcut">{shortcuts[`preset-${p.slot}`] || `Slot ${p.slot}`}</span>{/if}
            </div>
            <div class="detail"><span>{p.itemKeys.map(nameOf).join(', ')}</span></div>
          </div>
          <div class="state">
            <button class="primary small" disabled={runningPreset} onclick={() => run(p)}
              >{#if runningPreset}<Spinner />Activating...{:else}Auto-elevate{/if}</button
            >
            <button class="small" onclick={() => edit(p)}>Edit</button>
            <button class="icon small danger" aria-label="Delete preset" onclick={() => remove(p.id)}>&#x1f5d1;</button>
          </div>
        </li>
      {/each}
    </ul>
  {/if}
{/if}
