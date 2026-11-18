import { describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import {
  DEFAULT_SETTINGS,
  GRAPH_POWERSHELL_CLIENT_ID,
  loadSettings,
  loadSyncState,
  NATIVE_CLIENT_REDIRECT,
  normalizeSyncValue,
  onSyncChanged,
  sanitizeSettings,
  saveSync,
  type Settings,
} from '@/lib/settings';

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
