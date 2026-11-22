<script lang="ts">
  import { browser } from 'wxt/browser';
  import { untrack } from 'svelte';
  import type { Diagnosis } from '@/lib/messaging';
  import { DEFAULT_SETTINGS, isMultiTenantAlias, signInChanged, signInProblem, type Settings } from '@/lib/settings';
  import { buildJustification } from '@/lib/template';
  import { POPUP_DEFAULT, POPUP_MAX, POPUP_MIN } from '@/lib/popup-size';
  import { app } from '../state.svelte';
  import { notificationHint, shortcutsUrl } from '../format';

  // The stored settings the form matches, to tell the fields edited here from the ones changed elsewhere.
  let base: Settings = { ...app.sync.settings };
  let form = $state<Settings>({ ...base });
  let diagnosis = $state<Diagnosis | null>(null);
  let advanced = $state(false);

  /** Takes a stored value into the form, unless the field holds an unsaved edit. */
  function take<K extends keyof Settings>(key: K, stored: Settings) {
    if (form[key] === base[key]) form[key] = stored[key];
  }

  // Settings can change while this page is open, from another device or another view of the extension.
  // Those changes show up here, except in fields with an unsaved edit, which keep the edit.
  $effect(() => {
    const stored = { ...app.sync.settings };
    untrack(() => {
      for (const key of Object.keys(stored) as (keyof Settings)[]) take(key, stored);
      base = stored;
    });
  });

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

  // An app registration of your own is single tenant unless it was made multi tenant on purpose.
  const needsTenant = $derived(
    form.graphClientId.trim() !== DEFAULT_SETTINGS.graphClientId && isMultiTenantAlias(form.tenant.trim() || DEFAULT_SETTINGS.tenant),
  );

  async function save(e: SubmitEvent) {
    e.preventDefault();
    const problem = signInProblem(form);
    if (problem) {
      // The client fields live in the advanced section.
      if (problem.field !== 'tenant') advanced = true;
      app.flash(problem.message, true);
      return;
    }
    const before = { ...app.sync.settings };
    await app.save('settings', { ...$state.snapshot(form) });
    // Show what was stored, for example the default again for an emptied number field.
    form = { ...app.sync.settings };
    app.flash('Settings saved.');
    // Compare the stored values, so a stray space around the same value does not count as a change.
    // The tokens of the current sign-in stay with the tenant and client they were issued for.
    if (app.account && signInChanged(before, app.sync.settings)) {
      app.flash('Sign-in settings changed. Sign out and sign in again to use them.');
    }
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
        <p class="muted small">{diagnosis.graph}</p>
      {/if}
    {:else}
      <button type="button" class="primary" onclick={() => app.call({ type: 'signIn' }, { success: 'Signed in.' })}>Sign in with Microsoft</button>
    {/if}
    <label>
      Tenant
      <input type="text" bind:value={form.tenant} placeholder="contoso.onmicrosoft.com or tenant id" />
      {#if needsTenant}
        <small class="warn-text">Your own app registration needs your tenant ID or domain here, unless it is multi tenant.</small>
      {:else}
        <small class="muted">Use "organizations" to choose at sign-in.</small>
      {/if}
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
    <div class="row">
      <button type="button" onclick={() => browser.tabs.create({ url: shortcutsUrl() })}>Keyboard shortcuts</button>
      <button type="button" onclick={() => app.save('order', []).then(() => app.flash('Order reset to privilege ranking.'))}
        >Reset custom order</button
      >
    </div>
  </section>

  <section>
    <h3>Notifications</h3>
    <label class="inline">
      <input type="checkbox" bind:checked={form.notifyOnActivation} />
      Notify when an activation starts and finishes
    </label>
    <small class="muted">The extension only shows progress, so this is where the result appears. A failed activation always shows a notification.</small>
    <label>
      Remind before expiry (minutes)
      <input type="number" min="0" max="120" bind:value={form.notifyBeforeMinutes} />
      <small class="muted">Shows a notification with a Reactivate button. 0 turns it off.</small>
    </label>
    <div class="row">
      <button type="button" onclick={() => app.call({ type: 'testNotification' }, { success: 'Test notification sent.' })}
        >Send test notification</button
      >
    </div>
    <small class="muted">{notificationHint()}</small>
  </section>

  <section>
    <h3>Popup size</h3>
    <label>
      Width: {app.popupSize.width} px
      <input
        type="range"
        min={POPUP_MIN.width}
        max={POPUP_MAX.width}
        step="10"
        value={app.popupSize.width}
        oninput={(e) => app.resizePopup({ width: e.currentTarget.valueAsNumber })}
        onchange={() => app.resizePopup({}, true)}
      />
    </label>
    <label>
      Height: {app.popupSize.height} px
      <input
        type="range"
        min={POPUP_MIN.height}
        max={POPUP_MAX.height}
        step="10"
        value={app.popupSize.height}
        oninput={(e) => app.resizePopup({ height: e.currentTarget.valueAsNumber })}
        onchange={() => app.resizePopup({}, true)}
      />
    </label>
    <small class="muted">
      You can also drag the corner of the popup. The browser allows at most {POPUP_MAX.width} x {POPUP_MAX.height}. Saved
      on this device only.
    </small>
    <div class="row">
      <button type="button" onclick={() => app.resizePopup(POPUP_DEFAULT, true)}>Reset size</button>
    </div>
  </section>

  <section>
    <button type="button" class="link" onclick={() => (advanced = !advanced)}>{advanced ? 'Hide' : 'Show'} advanced</button>
    {#if advanced}
      <p class="muted small">
        Change these only to use your own app registration. Register the redirect URI below under Mobile and desktop
        applications, give the app the same delegated permissions, and enter your tenant above. The redirect URI has to be
        on login.microsoftonline.com.
      </p>
      <label>Client id <input type="text" bind:value={form.graphClientId} /></label>
      <label>Redirect URI <input type="text" bind:value={form.graphRedirectUri} /></label>
      <button
        type="button"
        onclick={() =>
          (form = {
            ...form,
            graphClientId: DEFAULT_SETTINGS.graphClientId,
            graphRedirectUri: DEFAULT_SETTINGS.graphRedirectUri,
          })}>Restore Microsoft client</button
      >
    {/if}
  </section>

  <div class="dialog-actions sticky">
    <button type="submit" class="primary">Save settings</button>
  </div>
</form>
