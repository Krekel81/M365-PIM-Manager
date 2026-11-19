import { describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import {
  DEFAULT_SETTINGS,
  GRAPH_POWERSHELL_CLIENT_ID,
  isClientId,
  isLoginRedirect,
  isMultiTenantAlias,
  isTenant,
  loadSettings,
  loadSyncState,
  NATIVE_CLIENT_REDIRECT,
  normalizeSyncValue,
  onSyncChanged,
  sanitizeSettings,
  saveSync,
  SIGN_IN_FIELDS,
  signInChanged,
  signInProblem,
  type Settings,
} from '@/lib/settings';

const OWN_CLIENT = '6f1b8a52-93d4-4c7e-b0a1-5d2e9c3f7a48';

describe('sign-in values', () => {
  it('accepts tenant IDs, domains and the aliases as a tenant', () => {
    for (const tenant of ['72f988bf-86f1-41af-91ab-2d7cd011db47', 'contoso.onmicrosoft.com', 'contoso.com', 'organizations', 'common', 'a']) {
      expect(isTenant(tenant)).toBe(true);
    }
  });

  it('refuses anything that could change the sign-in URL as a tenant', () => {
    for (const tenant of ['', ' contoso.com', 'contoso.com/', '../common', 'contoso.com?x=1', 'contoso.com#x', 'contoso com', 'https://contoso.com', '-contoso', 'contoso-', 'a'.repeat(254), 'conto%73o']) {
      expect(isTenant(tenant)).toBe(false);
    }
  });

  it('accepts only a GUID as the client id', () => {
    expect(isClientId(GRAPH_POWERSHELL_CLIENT_ID)).toBe(true);
    expect(isClientId(OWN_CLIENT.toUpperCase())).toBe(true);
    for (const id of ['', 'my-client', `${OWN_CLIENT}x`, ` ${OWN_CLIENT}`, OWN_CLIENT.replace(/-/g, ''), '6f1b8a52-93d4-4c7e-b0a1-5d2e9c3f7a4g']) {
      expect(isClientId(id)).toBe(false);
    }
  });

  it('accepts a redirect URI only on the Microsoft sign-in host over HTTPS', () => {
    expect(isLoginRedirect(NATIVE_CLIENT_REDIRECT)).toBe(true);
    expect(isLoginRedirect('https://login.microsoftonline.com/organizations/oauth2/nativeclient')).toBe(true);
    expect(isLoginRedirect('https://LOGIN.microsoftonline.com/common/oauth2/nativeclient')).toBe(true);
    for (const uri of [
      '',
      'nativeclient',
      'http://login.microsoftonline.com/common/oauth2/nativeclient',
      'https://login.microsoftonline.com:8443/common/oauth2/nativeclient',
      'https://login.microsoftonline.com.evil.example/common/oauth2/nativeclient',
      'https://evil.example/login.microsoftonline.com',
      'https://user@login.microsoftonline.com/common/oauth2/nativeclient',
      'https://user:pass@login.microsoftonline.com/common/oauth2/nativeclient',
      'chrome-extension://abc/callback.html',
      'urn:ietf:wg:oauth:2.0:oob',
    ]) {
      expect(isLoginRedirect(uri)).toBe(false);
    }
  });

  it('knows the tenant values that pick the organization at sign-in', () => {
    for (const alias of ['organizations', 'common', ' Common ', 'ORGANIZATIONS']) expect(isMultiTenantAlias(alias)).toBe(true);
    for (const tenant of ['consumers', 'contoso.com', '72f988bf-86f1-41af-91ab-2d7cd011db47', '']) expect(isMultiTenantAlias(tenant)).toBe(false);
  });

  it('names the first sign-in value that cannot be used', () => {
    const fine = { tenant: 'contoso.com', graphClientId: OWN_CLIENT, graphRedirectUri: NATIVE_CLIENT_REDIRECT };
    expect(signInProblem(fine)).toBeNull();
    expect(signInProblem(DEFAULT_SETTINGS)).toBeNull();
    expect(signInProblem({ tenant: ' ', graphClientId: '', graphRedirectUri: '  ' })).toBeNull();
    expect(signInProblem({ ...fine, tenant: ' contoso.com ', graphClientId: ` ${OWN_CLIENT} ` })).toBeNull();
    expect(signInProblem({ ...fine, tenant: 'contoso.com/x', graphClientId: 'bad' })).toEqual({
      field: 'tenant',
      message: 'Tenant must be a tenant ID, a domain such as contoso.onmicrosoft.com, or "organizations".',
    });
    expect(signInProblem({ ...fine, graphClientId: 'bad', graphRedirectUri: 'bad' })).toEqual({
      field: 'graphClientId',
      message: 'Client id must be the application (client) ID of the app registration, a GUID.',
    });
    expect(signInProblem({ ...fine, graphRedirectUri: 'https://example.test/callback' })).toEqual({
      field: 'graphRedirectUri',
      message: `Redirect URI must be on https://login.microsoftonline.com, such as ${NATIVE_CLIENT_REDIRECT}.`,
    });
  });

  it('tells when settings sign in differently', () => {
    expect(SIGN_IN_FIELDS).toEqual(['tenant', 'graphClientId', 'graphRedirectUri']);
    expect(signInChanged(DEFAULT_SETTINGS, { ...DEFAULT_SETTINGS })).toBe(false);
    const otherText: Settings = { ...DEFAULT_SETTINGS, template: 'Other', marker: '[X]', notifyOnActivation: false };
    expect(signInChanged(DEFAULT_SETTINGS, otherText)).toBe(false);
    expect(signInChanged(DEFAULT_SETTINGS, { ...DEFAULT_SETTINGS, tenant: 'contoso.com' })).toBe(true);
    expect(signInChanged(DEFAULT_SETTINGS, { ...DEFAULT_SETTINGS, graphClientId: OWN_CLIENT })).toBe(true);
    expect(
      signInChanged(DEFAULT_SETTINGS, { ...DEFAULT_SETTINGS, graphRedirectUri: 'https://login.microsoftonline.com/organizations/oauth2/nativeclient' }),
    ).toBe(true);
  });
});

const broken = (values: Record<string, unknown>) => values as unknown as Partial<Settings>;

describe('DEFAULT_SETTINGS', () => {
  it('signs in with the Microsoft Graph PowerShell client and notifies by default', () => {
    expect(DEFAULT_SETTINGS.graphClientId).toBe(GRAPH_POWERSHELL_CLIENT_ID);
    expect(DEFAULT_SETTINGS.graphRedirectUri).toBe(NATIVE_CLIENT_REDIRECT);
    expect(DEFAULT_SETTINGS.tenant).toBe('organizations');
    expect(DEFAULT_SETTINGS.notifyOnActivation).toBe(true);
    expect(DEFAULT_SETTINGS.notifyBeforeMinutes).toBe(10);
    expect(DEFAULT_SETTINGS.defaultDurationMinutes).toBe(0);
  });
});

describe('sanitizeSettings', () => {
  it('fills in defaults', () => {
    expect(sanitizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings({ tenant: 'contoso.com' })).toEqual({ ...DEFAULT_SETTINGS, tenant: 'contoso.com' });
  });

  it('settings from an older version get the new notification setting', () => {
    const old = broken({ ...DEFAULT_SETTINGS, notifyOnActivation: undefined });
    expect(sanitizeSettings(old).notifyOnActivation).toBe(true);
  });

  it('trims sign-in values and restores them when emptied', () => {
    const s = sanitizeSettings({ tenant: '  contoso.com ', graphClientId: '   ', graphRedirectUri: '' });
    expect(s.tenant).toBe('contoso.com');
    expect(s.graphClientId).toBe(GRAPH_POWERSHELL_CLIENT_ID);
    expect(s.graphRedirectUri).toBe(NATIVE_CLIENT_REDIRECT);
    expect(sanitizeSettings({ tenant: ' ' }).tenant).toBe('organizations');
  });

  it('falls back to the defaults for sign-in values that are not valid', () => {
    const s = sanitizeSettings({
      tenant: 'contoso.com/../evil',
      graphClientId: 'my-client',
      graphRedirectUri: 'https://evil.example/callback',
    });
    expect(s.tenant).toBe('organizations');
    expect(s.graphClientId).toBe(GRAPH_POWERSHELL_CLIENT_ID);
    expect(s.graphRedirectUri).toBe(NATIVE_CLIENT_REDIRECT);
  });

  it('keeps valid sign-in values of an own app registration', () => {
    const own = { tenant: 'contoso.onmicrosoft.com', graphClientId: OWN_CLIENT, graphRedirectUri: 'https://login.microsoftonline.com/organizations/oauth2/nativeclient' };
    expect(sanitizeSettings(own)).toMatchObject(own);
  });

  it('replaces values of the wrong type', () => {
    const s = sanitizeSettings(
      broken({ tenant: 42, template: null, marker: 7, ticketSystem: {}, notifyOnActivation: 'yes', markerPosition: 'middle' }),
    );
    expect(s.tenant).toBe('organizations');
    expect(s.template).toBe(DEFAULT_SETTINGS.template);
    expect(s.marker).toBe('');
    expect(s.ticketSystem).toBe('');
    expect(s.notifyOnActivation).toBe(true);
    expect(s.markerPosition).toBe('suffix');
  });

  it('keeps an intentionally empty template and an explicit choice', () => {
    const s = sanitizeSettings({ template: '', markerPosition: 'prefix', notifyOnActivation: false, marker: '[PIM]' });
    expect(s.template).toBe('');
    expect(s.markerPosition).toBe('prefix');
    expect(s.notifyOnActivation).toBe(false);
    expect(s.marker).toBe('[PIM]');
  });

  it('repairs minute values', () => {
    const minutes = (v: unknown) => sanitizeSettings(broken({ defaultDurationMinutes: v, notifyBeforeMinutes: v }));
    expect(minutes(30.6)).toMatchObject({ defaultDurationMinutes: 31, notifyBeforeMinutes: 31 });
    expect(minutes(0)).toMatchObject({ defaultDurationMinutes: 0, notifyBeforeMinutes: 0 });
    for (const bad of [-5, Number.NaN, Number.POSITIVE_INFINITY, '30', null, undefined]) {
      expect(minutes(bad)).toMatchObject({ defaultDurationMinutes: 0, notifyBeforeMinutes: 10 });
    }
  });

  it('drops keys it does not know', () => {
    const s = sanitizeSettings(broken({ ...DEFAULT_SETTINGS, azureClientId: 'old' }));
    expect(s).not.toHaveProperty('azureClientId');
    expect(Object.keys(s).sort()).toEqual(Object.keys(DEFAULT_SETTINGS).sort());
  });
});

describe('normalizeSyncValue', () => {
  it('sanitizes settings and replaces anything that is not an object', () => {
    expect(normalizeSyncValue('settings', { tenant: ' x ' }).tenant).toBe('x');
    expect(normalizeSyncValue('settings', [1, 2])).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSyncValue('settings', 'text')).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSyncValue('settings', null)).toEqual(DEFAULT_SETTINGS);
  });

  it('keeps item preferences only when they are an object', () => {
    const prefs = { 'entra:a:/': { durationMinutes: 60 } };
    expect(normalizeSyncValue('itemPrefs', prefs)).toEqual(prefs);
    expect(normalizeSyncValue('itemPrefs', ['x'])).toEqual({});
    expect(normalizeSyncValue('itemPrefs', undefined)).toEqual({});
  });

  it('keeps lists only when they are arrays', () => {
    expect(normalizeSyncValue('favourites', ['a', 'b'])).toEqual(['a', 'b']);
    expect(normalizeSyncValue('order', { a: 1 })).toEqual([]);
    expect(normalizeSyncValue('presets', null)).toEqual([]);
  });
});

describe('sync storage', () => {
  it('loads defaults from empty storage', async () => {
    expect(await loadSyncState()).toEqual({ settings: DEFAULT_SETTINGS, favourites: [], order: [], presets: [], itemPrefs: {} });
  });

  it('loads and repairs stored values', async () => {
    await fakeBrowser.storage.sync.set({
      settings: { tenant: '', template: 'T {role}' },
      favourites: ['entra:a:/'],
      order: 'broken',
      presets: [{ id: 'p', name: 'P', itemKeys: [], slot: null }],
      itemPrefs: [],
    });
    const state = await loadSyncState();
    expect(state.settings).toEqual({ ...DEFAULT_SETTINGS, template: 'T {role}' });
    expect(state.favourites).toEqual(['entra:a:/']);
    expect(state.order).toEqual([]);
    expect(state.presets).toHaveLength(1);
    expect(state.itemPrefs).toEqual({});
    expect(await loadSettings()).toEqual(state.settings);
  });

  it('saves the cleaned value', async () => {
    await saveSync('settings', { ...DEFAULT_SETTINGS, tenant: '  ', notifyBeforeMinutes: -1 });
    const { settings } = await fakeBrowser.storage.sync.get('settings');
    expect(settings).toEqual(DEFAULT_SETTINGS);
    await saveSync('favourites', ['a']);
    expect((await fakeBrowser.storage.sync.get('favourites')).favourites).toEqual(['a']);
  });

  it('reports sync changes, cleaned, and stops after unsubscribing', async () => {
    const callback = vi.fn();
    const stop = onSyncChanged(callback);
    await fakeBrowser.storage.sync.set({ favourites: ['a'], settings: { tenant: ' contoso ' } });
    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback.mock.calls[0][0]).toEqual({ favourites: ['a'], settings: { ...DEFAULT_SETTINGS, tenant: 'contoso' } });

    stop();
    await fakeBrowser.storage.sync.set({ favourites: ['b'] });
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('turns removed keys into their defaults', async () => {
    await fakeBrowser.storage.sync.set({ order: ['a'] });
    const callback = vi.fn();
    onSyncChanged(callback);
    await fakeBrowser.storage.sync.remove('order');
    expect(callback).toHaveBeenCalledWith({ order: [] });
  });

  it('ignores other areas and unrelated keys', async () => {
    const callback = vi.fn();
    onSyncChanged(callback);
    await fakeBrowser.storage.local.set({ favourites: ['a'] });
    await fakeBrowser.storage.sync.set({ somethingElse: 1 });
    expect(callback).not.toHaveBeenCalled();
  });
});
