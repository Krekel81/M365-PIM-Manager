import type { EligibleItem } from './model';
import type { SyncState } from './settings';

type DurationState = Pick<SyncState, 'itemPrefs' | 'settings'>;

/** Default activation duration for an item: its own default, else the global default, capped at the policy maximum. */
export function defaultDuration(item: EligibleItem, sync: DurationState): number {
  const max = item.requirements.maxDurationMinutes;
  const positive = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : undefined);
  const wanted = positive(sync.itemPrefs[item.key]?.durationMinutes) ?? positive(sync.settings.defaultDurationMinutes) ?? max;
  return Math.min(wanted, max);
}
