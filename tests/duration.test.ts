import { describe, expect, it } from 'vitest';
import { defaultDuration } from '../src/lib/duration';
import { DEFAULT_REQUIREMENTS, type EligibleItem } from '../src/lib/model';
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

describe('defaultDuration with bad values', () => {
  const prefs = (v: unknown) => ({
    settings: { ...DEFAULT_SETTINGS, defaultDurationMinutes: 60 },
    itemPrefs: { [item.key]: { durationMinutes: v as number } },
  });

  it('ignores zero, negative and non-numeric item defaults', () => {
    expect(defaultDuration(item, prefs(0))).toBe(60);
    expect(defaultDuration(item, prefs(-15))).toBe(60);
    expect(defaultDuration(item, prefs(Number.NaN))).toBe(60);
    expect(defaultDuration(item, prefs('90'))).toBe(60);
  });

  it('ignores a negative global default', () => {
    expect(defaultDuration(item, sync(undefined, -30))).toBe(720);
  });

  it('rounds fractional minutes', () => {
    expect(defaultDuration(item, sync(90.4))).toBe(90);
  });
});
