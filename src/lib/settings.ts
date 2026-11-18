import { browser } from 'wxt/browser';
import type { ItemPref, Preset } from './model';

/** Microsoft first-party public client used for sign-in. */
export const GRAPH_POWERSHELL_CLIENT_ID = '14d82eec-204b-4c2f-b7e8-296a70dab67e';
export const NATIVE_CLIENT_REDIRECT = 'https://login.microsoftonline.com/common/oauth2/nativeclient';

export interface Settings {
  /** Tenant id or domain. "organizations" lets the user pick at sign-in. */
  tenant: string;
  graphClientId: string;
  graphRedirectUri: string;
  /** Justification template. Supports {role}, {type}, {scope}, {preset}, {date}, {time}, {user}, {upn}, {ticket}. */
  template: string;
  /** Secret marker added to every justification. */
  marker: string;
  markerPosition: 'prefix' | 'suffix';
  ticketSystem: string;
  /** Default duration in minutes when an item has no own default. 0 means policy maximum. */
  defaultDurationMinutes: number;
  /** Minutes before expiry to show the reactivate notification. 0 disables it. */
  notifyBeforeMinutes: number;
  /** Notify when an activation starts and when it finishes. Failures always notify. */
  notifyOnActivation: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  tenant: 'organizations',
  graphClientId: GRAPH_POWERSHELL_CLIENT_ID,
  graphRedirectUri: NATIVE_CLIENT_REDIRECT,
  template: 'Activated {role} via M365 PIM Manager on {date} {time}',
  marker: '',
  markerPosition: 'suffix',
  ticketSystem: '',
  defaultDurationMinutes: 0,
  notifyBeforeMinutes: 10,
  notifyOnActivation: true,
};

/**
 * Fills in defaults and repairs values that would break sign-in or scheduling, such as an empty
 * tenant, an emptied number field or a value synced from an older version.
 */
export function sanitizeSettings(raw: Partial<Settings> | null | undefined): Settings {
  const s = { ...DEFAULT_SETTINGS, ...(raw ?? {}) } as Settings;
  const text = (v: unknown, fallback: string) => (typeof v === 'string' ? v : fallback);
  const required = (v: unknown, fallback: string) => text(v, '').trim() || fallback;
  const minutes = (v: unknown, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : fallback;
  return {
    tenant: required(s.tenant, DEFAULT_SETTINGS.tenant),
    graphClientId: required(s.graphClientId, DEFAULT_SETTINGS.graphClientId),
    graphRedirectUri: required(s.graphRedirectUri, DEFAULT_SETTINGS.graphRedirectUri),
    template: text(s.template, DEFAULT_SETTINGS.template),
    marker: text(s.marker, DEFAULT_SETTINGS.marker),
    markerPosition: s.markerPosition === 'prefix' ? 'prefix' : 'suffix',
    ticketSystem: text(s.ticketSystem, DEFAULT_SETTINGS.ticketSystem),
    defaultDurationMinutes: minutes(s.defaultDurationMinutes, DEFAULT_SETTINGS.defaultDurationMinutes),
    notifyBeforeMinutes: minutes(s.notifyBeforeMinutes, DEFAULT_SETTINGS.notifyBeforeMinutes),
    notifyOnActivation: typeof s.notifyOnActivation === 'boolean' ? s.notifyOnActivation : DEFAULT_SETTINGS.notifyOnActivation,
  };
}

/** Everything that syncs across devices. Kept in separate keys to stay under the 8 KB per item quota. */
export interface SyncState {
  settings: Settings;
  favourites: string[];
  order: string[];
  presets: Preset[];
  itemPrefs: Record<string, ItemPref>;
}

const KEYS = ['settings', 'favourites', 'order', 'presets', 'itemPrefs'] as const;

/** Turns a stored value into a usable one. A removed or damaged key becomes its default. */
export function normalizeSyncValue<K extends keyof SyncState>(key: K, value: unknown): SyncState[K] {
  const isObject = value !== null && typeof value === 'object' && !Array.isArray(value);
  switch (key) {
    case 'settings':
      return sanitizeSettings(isObject ? (value as Partial<Settings>) : undefined) as SyncState[K];
    case 'itemPrefs':
      return (isObject ? value : {}) as SyncState[K];
    default:
      return (Array.isArray(value) ? value : []) as SyncState[K];
  }
}

export async function loadSyncState(): Promise<SyncState> {
  const raw = (await browser.storage.sync.get([...KEYS])) as Record<string, unknown>;
  return {
    settings: normalizeSyncValue('settings', raw.settings),
    favourites: normalizeSyncValue('favourites', raw.favourites),
    order: normalizeSyncValue('order', raw.order),
    presets: normalizeSyncValue('presets', raw.presets),
    itemPrefs: normalizeSyncValue('itemPrefs', raw.itemPrefs),
  };
}

export async function loadSettings(): Promise<Settings> {
  return (await loadSyncState()).settings;
}

export async function saveSync<K extends keyof SyncState>(key: K, value: SyncState[K]): Promise<void> {
  await browser.storage.sync.set({ [key]: normalizeSyncValue(key, value) });
}

export function onSyncChanged(callback: (changed: Partial<SyncState>) => void): () => void {
  const listener = (changes: Record<string, { newValue?: unknown }>, area: string) => {
    if (area !== 'sync') return;
    const changed: Partial<SyncState> = {};
    for (const key of KEYS) {
      if (key in changes) (changed as Record<string, unknown>)[key] = normalizeSyncValue(key, changes[key].newValue);
    }
    if (Object.keys(changed).length > 0) callback(changed);
  };
  browser.storage.onChanged.addListener(listener);
  return () => browser.storage.onChanged.removeListener(listener);
}
