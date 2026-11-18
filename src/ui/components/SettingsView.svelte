<script lang="ts">
  import { browser } from 'wxt/browser';
  import type { Diagnosis } from '@/lib/messaging';
  import { DEFAULT_SETTINGS, type Settings } from '@/lib/settings';
  import { buildJustification } from '@/lib/template';
  import { app } from '../state.svelte';
  import { shortcutsUrl } from '../format';

  let form = $state<Settings>({ ...app.sync.settings });
  let diagnosis = $state<Diagnosis | null>(null);
  let advanced = $state(false);

  const preview = $derived(
    buildJustification(
      form.template,
      { item: { name: 'Global Administrator', kind: 'entra', detail: 'Directory' }, account: app.account },
      form.marker,
      form.markerPosition,
    ),
  );

  function generateMarker() {
    const bytes = crypto.getRandomValues(new Uint8Array(5));
    form.marker = `[PIMX-${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase()}]`;
  }

  async function save(e: SubmitEvent) {
    e.preventDefault();
    const tenantChanged = form.tenant !== app.sync.settings.tenant;
    await app.save('settings', { ...$state.snapshot(form) });
    app.flash('Settings saved.');
    if (tenantChanged && app.account) app.flash('Tenant changed. Sign out and sign in again to use it.');
  }

  async function diagnose() {
    diagnosis = (await app.call({ type: 'diagnose' })) ?? null;
  }
</script>

<form class="panel settings" onsubmit={save}>
  <section>
    <h3>Account</h3>
    {#if app.account}
      <p>
        Signed in as <strong>{app.account.name || app.account.upn}</strong><br />
        <small class="muted">{app.account.upn} &middot; tenant {app.account.tenantId}</small>
      </p>
      <div class="row">
        <button type="button" onclick={() => app.call({ type: 'signIn' }, { success: 'Signed in.' })}>Switch account</button>
        <button type="button" class="danger" onclick={() => app.call({ type: 'signOut' }, { success: 'Signed out.' })}>Sign out</button>
        <button type="button" onclick={diagnose}>Test token refresh</button>
      </div>
      {#if diagnosis}
        <p class="muted small">Graph: {diagnosis.graph}<br />Azure: {diagnosis.arm}</p>
      {/if}
    {:else}
      <button type="button" class="primary" onclick={() => app.call({ type: 'signIn' }, { success: 'Signed in.' })}>Sign in with Microsoft</button>
    {/if}
    <label>
      Tenant
      <input type="text" bind:value={form.tenant} placeholder="contoso.onmicrosoft.com or tenant id" />
      <small class="muted">Use "organizations" to choose at sign-in.</small>
    </label>
  </section>

  <section>
    <h3>Justification</h3>
    <label>
      Template
      <textarea rows="2" bind:value={form.template}></textarea>
      <small class="muted">Variables: {'{role} {type} {scope} {preset} {date} {time} {user} {upn} {ticket}'}</small>
    </label>
    <label>
      Marker
      <span class="row">
        <input type="text" bind:value={form.marker} placeholder="A fixed string added to every justification" />
        <button type="button" onclick={generateMarker}>Generate</button>
      </span>
      <small class="muted">
        Added to every justification this extension sends. Activations in your audit log without it were made somewhere else.
      </small>
    </label>
    <label>
      Marker position
      <select bind:value={form.markerPosition}>
        <option value="suffix">End of the text</option>
        <option value="prefix">Start of the text</option>
      </select>
    </label>
    <p class="preview"><small class="muted">Preview:</small> {preview}</p>
    <label>
      Ticket system name
      <input type="text" bind:value={form.ticketSystem} placeholder="For example: ServiceNow" />
    </label>
  </section>

  <section>
    <h3>Activation</h3>
    <label>
      Default duration (minutes)
      <input type="number" min="0" max="1440" step="15" bind:value={form.defaultDurationMinutes} />
      <small class="muted">0 uses the policy maximum. Always capped at the policy maximum.</small>
    </label>
    <label>
      Remind before expiry (minutes)
      <input type="number" min="0" max="120" bind:value={form.notifyBeforeMinutes} />
      <small class="muted">Shows a notification with a Renew button. 0 turns it off.</small>
    </label>
    <label class="inline"><input type="checkbox" bind:checked={form.azureEnabled} /> Load Azure resource roles</label>
    <div class="row">
      <button type="button" onclick={() => browser.tabs.create({ url: shortcutsUrl() })}>Keyboard shortcuts</button>
      <button type="button" onclick={() => app.save('order', []).then(() => app.flash('Order reset to privilege ranking.'))}
        >Reset custom order</button
      >
    </div>
  </section>

  <section>
    <button type="button" class="link" onclick={() => (advanced = !advanced)}>{advanced ? 'Hide' : 'Show'} advanced</button>
    {#if advanced}
      <p class="muted small">
        Change these only to use your own app registration. It must be a public client with the redirect URIs below and the
        same delegated permissions.
      </p>
      <label>Graph client id <input type="text" bind:value={form.graphClientId} /></label>
      <label>Graph redirect URI <input type="text" bind:value={form.graphRedirectUri} /></label>
      <label>Azure client id <input type="text" bind:value={form.armClientId} /></label>
      <label>Azure redirect URI <input type="text" bind:value={form.armRedirectUri} /></label>
      <button
        type="button"
        onclick={() =>
          (form = {
            ...form,
            graphClientId: DEFAULT_SETTINGS.graphClientId,
            graphRedirectUri: DEFAULT_SETTINGS.graphRedirectUri,
            armClientId: DEFAULT_SETTINGS.armClientId,
            armRedirectUri: DEFAULT_SETTINGS.armRedirectUri,
          })}>Restore Microsoft clients</button
      >
    {/if}
  </section>

  <div class="dialog-actions sticky">
    <button type="submit" class="primary">Save settings</button>
  </div>
</form>
