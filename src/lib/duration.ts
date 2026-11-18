import type { ActivationInput, EligibleItem } from './model';
import type { SyncState } from './settings';

type DurationState = Pick<SyncState, 'itemPrefs' | 'settings'>;

/** Default activation duration for an item: its own default, else the global default, capped at the policy maximum. */
export function defaultDuration(item: EligibleItem, sync: DurationState): number {
  const max = item.requirements.maxDurationMinutes;
  const wanted = sync.itemPrefs[item.key]?.durationMinutes || sync.settings.defaultDurationMinutes || max;
  return Math.min(wanted, max);
}

/**
 * Input for reactivating an item: the justification and ticket of the previous activation, with
 * the item's configured default duration instead of whatever was picked last time.
 */
export function reactivationInput(item: EligibleItem, sync: DurationState, previous: ActivationInput): ActivationInput {
  return { ...previous, key: item.key, durationMinutes: defaultDuration(item, sync) };
}
