import { browser } from 'wxt/browser';
import type { ItemPref, Preset } from './model';

/** Microsoft first-party public clients used for sign-in. */
export const GRAPH_POWERSHELL_CLIENT_ID = '14d82eec-204b-4c2f-b7e8-296a70dab67e';
export const AZURE_POWERSHELL_CLIENT_ID = '1950a258-227b-4e31-a9cf-717495945fc2';
export const NATIVE_CLIENT_REDIRECT = 'https://login.microsoftonline.com/common/oauth2/nativeclient';
export const LOCALHOST_REDIRECT = 'http://localhost';

export interface Settings {
  /** Tenant id or domain. "organizations" lets the user pick at sign-in. */
  tenant: string;
  graphClientId: string;
  graphRedirectUri: string;
  armClientId: string;
  armRedirectUri: string;
  /** Load and activate Azure resource roles. */
  azureEnabled: boolean;
  /** Justification template. Supports {role}, {type}, {scope}, {preset}, {date}, {time}, {user}, {upn}. */
  template: string;
  /** Secret marker added to every justification. */
  marker: string;
  markerPosition: 'prefix' | 'suffix';
  ticketSystem: string;
  /** Default duration in minutes when an item has no own default. 0 means policy maximum. */
  defaultDurationMinutes: number;
  /** Minutes before expiry to show the renew notification. 0 disables it. */
  notifyBeforeMinutes: number;
}

export const DEFAULT_SETTINGS: Settings = {
  tenant: 'organizations',
  graphClientId: GRAPH_POWERSHELL_CLIENT_ID,
  graphRedirectUri: NATIVE_CLIENT_REDIRECT,
  armClientId: AZURE_POWERSHELL_CLIENT_ID,
  armRedirectUri: LOCALHOST_REDIRECT,
  azureEnabled: true,
  template: 'Activated {role} via M365 PIM Manager on {date} {time}',
  marker: '',
  markerPosition: 'suffix',
  ticketSystem: '',
  defaultDurationMinutes: 0,
  notifyBeforeMinutes: 10,
};

/** Everything that syncs across devices. Kept in separate keys to stay under the 8 KB per item quota. */
export interface SyncState {
  settings: Settings;
  favourites: string[];
  order: string[];
  presets: Preset[];
  itemPrefs: Record<string, ItemPref>;
}

const KEYS = ['settings', 'favourites', 'order', 'presets', 'itemPrefs'] as const;

export async function loadSyncState(): Promise<SyncState> {
  const raw = (await browser.storage.sync.get([...KEYS])) as Partial<SyncState>;
  return {
    settings: { ...DEFAULT_SETTINGS, ...(raw.settings ?? {}) },
    favourites: raw.favourites ?? [],
    order: raw.order ?? [],
    presets: raw.presets ?? [],
    itemPrefs: raw.itemPrefs ?? {},
  };
}

export async function loadSettings(): Promise<Settings> {
  return (await loadSyncState()).settings;
}

export async function saveSync<K extends keyof SyncState>(key: K, value: SyncState[K]): Promise<void> {
  await browser.storage.sync.set({ [key]: value });
}

export function onSyncChanged(callback: (changed: Partial<SyncState>) => void): () => void {
  const listener = (changes: Record<string, { newValue?: unknown }>, area: string) => {
    if (area !== 'sync') return;
    const changed: Partial<SyncState> = {};
    for (const key of KEYS) {
      if (key in changes) (changed as Record<string, unknown>)[key] = changes[key].newValue;
    }
    if (Object.keys(changed).length > 0) callback(changed);
  };
  browser.storage.onChanged.addListener(listener);
  return () => browser.storage.onChanged.removeListener(listener);
}
