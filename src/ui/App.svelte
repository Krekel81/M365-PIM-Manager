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
  import Spinner from './components/Spinner.svelte';
  import type { EligibleItem } from '@/lib/model';
  import { send } from '@/lib/messaging';
  import { POPUP_DEFAULT } from '@/lib/popup-size';

  let { mode }: { mode: 'popup' | 'sidepanel' | 'tab' } = $props();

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
    windowId = (await browser.windows.getCurrent().catch(() => undefined))?.id;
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

  // Drops selected items once they are active or no longer eligible, the same items the list does not
  // let you select. A pending request stays selectable.
  $effect(() => {
    const keep = selected.filter((key) => app.items.some((i) => i.key === key) && app.activeByKey.get(key)?.state !== 'active');
    if (keep.length !== selected.length) selected = keep;
  });

  function openSidePanel() {
    if (windowId === undefined) return;
    // Must run synchronously inside the click, or the browser rejects it as not user initiated.
    void browser.sidePanel.open({ windowId }).then(
      () => window.close(),
      (e: unknown) => app.flash(e instanceof Error ? e.message : String(e), true),
    );
  }

  /** Closes the popup only once the tab is open, so a failure stays visible. */
  async function openTab() {
    try {
      await send({ type: 'openTab' });
    } catch (e) {
      app.flash(e instanceof Error ? e.message : String(e), true);
      return;
    }
    if (mode === 'popup') window.close();
  }

  function quick(keys: string[], label: string) {
    void app.call({ type: 'quickActivate', keys, label });
    selected = [];
  }

  async function signIn() {
    await app.call({ type: 'signIn' }, { success: 'Signed in.' });
  }

  // Resize grip in the bottom left corner: dragging left widens, dragging down makes it taller.
  // Uses screen coordinates, because the popup window itself moves when it grows.
  let drag: { x: number; y: number; width: number; height: number } | null = null;

  function gripDown(e: PointerEvent) {
    if (e.button !== 0) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag = { x: e.screenX, y: e.screenY, ...app.popupSize };
  }

  function gripMove(e: PointerEvent) {
    if (!drag) return;
    app.resizePopup({ width: drag.width - (e.screenX - drag.x), height: drag.height + e.screenY - drag.y });
  }

  function gripUp() {
    if (!drag) return;
    drag = null;
    app.resizePopup({}, true);
  }

  function gripKey(e: KeyboardEvent) {
    const step = e.shiftKey ? 50 : 20;
    const delta: Record<string, [number, number]> = {
      ArrowLeft: [step, 0],
      ArrowRight: [-step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const d = delta[e.key];
    if (!d) return;
    e.preventDefault();
    app.resizePopup({ width: app.popupSize.width + d[0], height: app.popupSize.height + d[1] }, true);
  }
</script>

<svelte:window
  onkeydown={(e) => {
    if (e.key !== 'Escape' || !app.confirmation) return;
    // Marks the key as handled, so the Activate dialog underneath stays open.
    e.preventDefault();
    app.answer(false);
  }}
/>

<div
  class="app"
  class:full={mode !== 'popup'}
  class:tab={mode === 'tab'}
  style:width={mode === 'popup' ? `${app.popupSize.width}px` : undefined}
  style:height={mode === 'popup' ? `${app.popupSize.height}px` : undefined}
>
  <header>
    <div class="brand">
      <img src="/icon/32.png" alt="" width="20" height="20" />
      <strong>M365 PIM Manager</strong>
    </div>
    <div class="header-actions">
      {#if app.account}
        <button
          class="icon"
          title={app.sending('refresh') ? 'Refreshing...' : 'Refresh'}
          aria-label="Refresh"
          disabled={app.sending('refresh')}
          onclick={() => app.call({ type: 'refresh', force: true })}
          >{#if app.sending('refresh')}<Spinner label="Refreshing" />{:else}&#x21bb;{/if}</button
        >
      {/if}
      {#if mode === 'popup'}
        <button class="icon" title="Open in side panel" aria-label="Open in side panel" onclick={openSidePanel}>&#x25eb;</button>
      {/if}
      {#if mode !== 'tab'}
        <button class="icon" title="Open in a browser tab" aria-label="Open in tab" onclick={openTab}>&#x29c9;</button>
      {/if}
      <button
        class="icon"
        class:on={tab === 'settings'}
        title="Settings"
        aria-label="Settings"
        onclick={() => (tab = 'settings')}>&#x2699;</button
      >
    </div>
    <!-- Runs while this window waits for the background, or a job runs there. -->
    <div class="loading" class:on={app.loading} aria-hidden="true"></div>
  </header>

  {#if !app.ready}
    <p class="muted center"><Spinner /> Loading...</p>
  {:else if !app.account && tab !== 'settings'}
    <section class="signin">
      <h2>Sign in to your tenant</h2>
      <p class="muted">
        Sign in with the account that holds your PIM eligibilities. The first sign-in may ask an administrator to consent to
        the PIM permissions.
      </p>
      <button class="primary" disabled={app.busy} onclick={signIn}
        >{#if app.sending('signIn')}<Spinner /> Signing in...{:else}Sign in with Microsoft{/if}</button
      >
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
    {#each errors as [kind, message] (kind)}
      <div class="notice error">
        <strong>{kind === 'entra' ? 'Entra roles' : 'Groups'}:</strong>
        {message}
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
          <p class="muted center"><Spinner /> Loading your eligible roles and groups...</p>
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

  {#if app.confirmation}
    <div class="backdrop" role="presentation" onclick={(e) => e.target === e.currentTarget && app.answer(false)}>
      <div class="dialog confirm" role="alertdialog" aria-modal="true" aria-labelledby="confirm-text">
        <p id="confirm-text">{app.confirmation.text}</p>
        <div class="dialog-actions">
          <button type="button" onclick={() => app.answer(false)}>Cancel</button>
          <button type="button" class="primary" onclick={() => app.answer(true)}>{app.confirmation.confirmLabel}</button>
        </div>
      </div>
    </div>
  {/if}

  {#if app.toast}
    <div class="toast" class:error={app.toast.error} role="status">{app.toast.text}</div>
  {/if}

  {#if mode === 'popup'}
    <div
      class="grip"
      role="slider"
      tabindex="0"
      aria-label="Popup size"
      aria-valuetext="{app.popupSize.width} by {app.popupSize.height} pixels"
      aria-valuenow={app.popupSize.width}
      title="Drag to resize ({app.popupSize.width} x {app.popupSize.height}). Double-click to reset."
      onpointerdown={gripDown}
      onpointermove={gripMove}
      onpointerup={gripUp}
      onpointercancel={gripUp}
      ondblclick={() => app.resizePopup(POPUP_DEFAULT, true)}
      onkeydown={gripKey}
    ></div>
  {/if}
</div>
