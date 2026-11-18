<script lang="ts">
  import { browser } from 'wxt/browser';
  import { onMount } from 'svelte';
  import { app } from './state.svelte';
  import ItemList from './components/ItemList.svelte';
  import ActivateDialog from './components/ActivateDialog.svelte';
  import ActiveView from './components/ActiveView.svelte';
  import PresetsView from './components/PresetsView.svelte';
  import SettingsView from './components/SettingsView.svelte';
  import JobBanner from './components/JobBanner.svelte';
  import type { EligibleItem } from '@/lib/model';

  let { mode }: { mode: 'popup' | 'sidepanel' } = $props();

  type Tab = 'favourites' | 'all' | 'roles' | 'groups' | 'active' | 'presets' | 'settings';
  const listTabs: { id: Tab; label: string }[] = [
    { id: 'favourites', label: 'Favourites' },
    { id: 'all', label: 'All' },
    { id: 'roles', label: 'Roles' },
    { id: 'groups', label: 'Groups' },
  ];

  let tab = $state<Tab>('favourites');
  let search = $state('');
  let selected = $state<string[]>([]);
  let reorder = $state(false);
  let dialogKeys = $state<string[] | null>(null);
  let windowId: number | undefined;

  onMount(async () => {
    await app.init();
    if (app.sync.favourites.length === 0) tab = 'all';
    windowId = (await browser.windows.getCurrent()).id;
  });

  const visible = $derived.by(() => {
    const q = search.trim().toLowerCase();
    let list: EligibleItem[] = app.items;
    if (tab === 'favourites') list = list.filter((i) => app.sync.favourites.includes(i.key));
    else if (tab === 'roles') list = list.filter((i) => i.kind !== 'group');
    else if (tab === 'groups') list = list.filter((i) => i.kind === 'group');
    if (q) list = list.filter((i) => `${i.name} ${i.detail}`.toLowerCase().includes(q));
    return list;
  });

  const activeCount = $derived([...app.activeByKey.values()].filter((a) => !a.permanent).length);
  const errors = $derived(Object.entries(app.snapshot?.errors ?? {}));

  function openSidePanel() {
    if (windowId === undefined) return;
    // Must run synchronously inside the click, or the browser rejects it as not user initiated.
    void browser.sidePanel.open({ windowId }).then(() => window.close());
  }

  function quick(keys: string[], label: string) {
    void app.call({ type: 'quickActivate', keys, label });
    selected = [];
  }

  async function signIn() {
    await app.call({ type: 'signIn' }, { success: 'Signed in.' });
  }
</script>

<div class="app" class:sidepanel={mode === 'sidepanel'}>
  <header>
    <div class="brand">
      <img src="/icon/32.png" alt="" width="20" height="20" />
      <strong>PIM Manager</strong>
    </div>
    <div class="header-actions">
      {#if app.account}
        <button
          class="icon"
          title="Refresh"
          aria-label="Refresh"
          disabled={app.busy}
          onclick={() => app.call({ type: 'refresh', force: true })}>&#x21bb;</button
        >
      {/if}
      {#if mode === 'popup'}
        <button class="icon" title="Open in side panel" aria-label="Open in side panel" onclick={openSidePanel}>&#x25eb;</button>
      {/if}
      <button
        class="icon"
        class:on={tab === 'settings'}
        title="Settings"
        aria-label="Settings"
        onclick={() => (tab = 'settings')}>&#x2699;</button
      >
    </div>
  </header>

  {#if !app.ready}
    <p class="muted center">Loading...</p>
  {:else if !app.account && tab !== 'settings'}
    <section class="signin">
      <h2>Sign in to your tenant</h2>
      <p class="muted">
        Sign in with the account that holds your PIM eligibilities. The first sign-in may ask an administrator to consent to
        the PIM permissions.
      </p>
      <button class="primary" disabled={app.busy} onclick={signIn}>Sign in with Microsoft</button>
    </section>
  {:else}
    <nav class="tabs">
      {#each listTabs as t (t.id)}
        <button class:on={tab === t.id} onclick={() => (tab = t.id)}>{t.label}</button>
      {/each}
      <button class:on={tab === 'active'} onclick={() => (tab = 'active')}
        >Active{#if activeCount}<span class="count">{activeCount}</span>{/if}</button
      >
      <button class:on={tab === 'presets'} onclick={() => (tab = 'presets')}>Presets</button>
    </nav>

    <JobBanner />

    {#if app.snapshot?.needsSignIn}
      <div class="notice">
        Your session expired. <button class="link" onclick={signIn}>Sign in again</button>
      </div>
    {/if}
    {#if app.snapshot?.azureNeedsConnect && app.sync.settings.azureEnabled}
      <div class="notice info">
        Azure resource roles need a one-time sign-in.
        <button class="link" disabled={app.busy} onclick={() => app.call({ type: 'connectAzure' }, { success: 'Azure connected.' })}
          >Connect Azure</button
        >
        or
        <button class="link" onclick={() => app.save('settings', { ...app.sync.settings, azureEnabled: false })}>hide Azure</button>
      </div>
    {/if}
    {#each errors as [kind, message] (kind)}
      <div class="notice error">
        <strong>{kind === 'entra' ? 'Entra roles' : kind === 'group' ? 'Groups' : 'Azure roles'}:</strong>
        {message}
        {#if kind === 'azure'}
          <button class="link" onclick={() => app.call({ type: 'connectAzure' })}>Connect Azure</button>
        {/if}
      </div>
    {/each}

    <main>
      {#if tab === 'active'}
        <ActiveView />
      {:else if tab === 'presets'}
        <PresetsView {selected} onrun={() => (selected = [])} />
      {:else if tab === 'settings'}
        <SettingsView />
      {:else}
        <div class="toolbar">
          <input type="search" placeholder="Search" bind:value={search} />
          <button class:on={reorder} title="Drag items to change the order" onclick={() => (reorder = !reorder)}
            >{reorder ? 'Done' : 'Reorder'}</button
          >
        </div>
        {#if !app.snapshot}
          <p class="muted center">Loading your eligible roles and groups...</p>
        {:else if visible.length === 0}
          <p class="muted center">
            {#if tab === 'favourites'}
              No favourites yet. Star items in the All tab to pin them here.
            {:else if search}
              Nothing matches "{search}".
            {:else}
              Nothing eligible here.
            {/if}
          </p>
        {:else}
          <ItemList items={visible} bind:selected {reorder} onactivate={(key) => (dialogKeys = [key])} onquick={(item) => quick([item.key], item.name)} />
        {/if}
      {/if}
    </main>

    {#if selected.length > 0 && tab !== 'presets' && tab !== 'settings'}
      <footer class="selection">
        <span>{selected.length} selected</span>
        <button onclick={() => (selected = [])}>Clear</button>
        <button title="Activate with the default justification" onclick={() => quick(selected, `${selected.length} items`)}
          >Auto-elevate</button
        >
        <button class="primary" onclick={() => (dialogKeys = [...selected])}>Activate...</button>
      </footer>
    {/if}
  {/if}

  {#if dialogKeys}
    <ActivateDialog
      keys={dialogKeys}
      onclose={(done) => {
        dialogKeys = null;
        if (done) selected = [];
      }}
    />
  {/if}

  {#if app.toast}
    <div class="toast" class:error={app.toast.error} role="status">{app.toast.text}</div>
  {/if}
</div>
