import type { EligibleItem } from './model';
import type { SyncState } from './settings';

/** Default activation duration for an item: its own default, else the global default, capped at the policy maximum. */
export function defaultDuration(item: EligibleItem, sync: Pick<SyncState, 'itemPrefs' | 'settings'>): number {
  const max = item.requirements.maxDurationMinutes;
  const wanted = sync.itemPrefs[item.key]?.durationMinutes || sync.settings.defaultDurationMinutes || max;
  return Math.min(wanted, max);
}
