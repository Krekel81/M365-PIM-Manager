import { describe, expect, it } from 'vitest';
import { defaultDuration, reactivationInput } from '../src/lib/duration';
import { DEFAULT_REQUIREMENTS, type ActivationInput, type EligibleItem } from '../src/lib/model';
import { DEFAULT_SETTINGS } from '../src/lib/settings';

const item: EligibleItem = {
  key: 'group:g1:member',
  kind: 'group',
  name: 'sec-pim-admins',
  detail: 'Member',
  roleDefinitionId: 'member',
  scope: 'g1',
  accessId: 'member',
  eligibleUntil: null,
  rank: 90,
  isPrivileged: true,
  requirements: { ...DEFAULT_REQUIREMENTS, maxDurationMinutes: 720 },
};

const sync = (itemMinutes?: number, globalMinutes = 0) => ({
  settings: { ...DEFAULT_SETTINGS, defaultDurationMinutes: globalMinutes },
  itemPrefs: itemMinutes ? { [item.key]: { durationMinutes: itemMinutes } } : {},
});

describe('defaultDuration', () => {
  it('prefers the item default, then the global default, then the policy maximum', () => {
    expect(defaultDuration(item, sync(240, 60))).toBe(240);
    expect(defaultDuration(item, sync(undefined, 60))).toBe(60);
    expect(defaultDuration(item, sync())).toBe(720);
  });

  it('never exceeds the policy maximum', () => {
    expect(defaultDuration(item, sync(1440))).toBe(720);
  });
});

describe('reactivationInput', () => {
  const previous: ActivationInput = {
    key: item.key,
    justification: 'Incident work [PIMX-AB12]',
    ticketNumber: 'INC1',
    durationMinutes: 60,
  };

  it('keeps the previous justification and ticket but uses the configured default duration', () => {
    expect(reactivationInput(item, sync(480), previous)).toEqual({ ...previous, durationMinutes: 480 });
  });

  it('falls back to the policy maximum when nothing is configured', () => {
    expect(reactivationInput(item, sync(), previous).durationMinutes).toBe(720);
  });
});
