import type { Account, ActivationInput, EligibleItem } from './model';
import type { SyncState } from './settings';
import { defaultDuration } from './duration';
import { buildJustification } from './template';

type InputState = Pick<SyncState, 'itemPrefs' | 'settings'>;

export interface InputText {
  /** The justification as written, with its variables. Defaults to the template in the settings. */
  text?: string;
  presetName?: string;
  ticketNumber?: string;
}

/**
 * Input to activate an item for its default duration. The justification is rendered now, with
 * the current marker, and the text it came from is kept so a reactivation can render it again.
 */
export function activationInput(
  item: EligibleItem,
  sync: InputState,
  account: Pick<Account, 'name' | 'upn'> | null,
  opts: InputText = {},
  now = new Date(),
): ActivationInput {
  const { settings } = sync;
  const text = opts.text ?? settings.template;
  return {
    key: item.key,
    justification: buildJustification(
      text,
      { item, account, preset: opts.presetName, ticket: opts.ticketNumber, now },
      settings.marker,
      settings.markerPosition,
    ),
    template: text,
    presetName: opts.presetName,
    ticketNumber: opts.ticketNumber,
    ticketSystem: settings.ticketSystem || undefined,
    durationMinutes: defaultDuration(item, sync),
  };
}

/**
 * Input to reactivate an item: the justification text and ticket of the previous activation for
 * the item's default duration. The text is rendered again, so the date, the time and the marker
 * are those of today and not of the first activation. An input saved by an older version has no
 * text to render, so the template in the settings takes its place.
 */
export function reactivationInput(
  item: EligibleItem,
  sync: InputState,
  account: Pick<Account, 'name' | 'upn'> | null,
  previous: ActivationInput | undefined,
  now = new Date(),
): ActivationInput {
  return activationInput(
    item,
    sync,
    account,
    { text: previous?.template, presetName: previous?.presetName, ticketNumber: previous?.ticketNumber },
    now,
  );
}
