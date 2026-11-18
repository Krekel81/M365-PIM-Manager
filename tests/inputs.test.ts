import { describe, expect, it } from 'vitest';
import { activationInput, reactivationInput } from '../src/lib/inputs';
import type { ActivationInput } from '../src/lib/model';
import { DEFAULT_SETTINGS, type Settings } from '../src/lib/settings';
import { ACCOUNT, group, role } from './helpers/items';

const item = group('g1', { name: 'sec-pim-admins' }, { maxDurationMinutes: 720 });
const monday = new Date(2026, 10, 16, 8, 5);
const wednesday = new Date(2026, 10, 18, 17, 35);

function sync(settings: Partial<Settings> = {}, itemMinutes?: number) {
  return {
    settings: { ...DEFAULT_SETTINGS, ...settings },
    itemPrefs: itemMinutes ? { [item.key]: { durationMinutes: itemMinutes } } : {},
  };
}

describe('activationInput', () => {
  it('renders the template from the settings with the marker and keeps the text it came from', () => {
    const input = activationInput(item, sync({ marker: '[PIMX-1]' }), ACCOUNT, {}, wednesday);
    expect(input).toEqual({
      key: item.key,
      justification: 'Activated sec-pim-admins via M365 PIM Manager on 2026-11-18 17:35 [PIMX-1]',
      template: DEFAULT_SETTINGS.template,
      presetName: undefined,
      ticketNumber: undefined,
      ticketSystem: undefined,
      durationMinutes: 720,
    });
  });

  it('fills in every variable', () => {
    const text = '{role}|{type}|{scope}|{preset}|{date}|{time}|{user}|{upn}|{ticket}';
    const input = activationInput(item, sync(), ACCOUNT, { text, presetName: 'Morning', ticketNumber: 'INC1' }, monday);
    expect(input.justification).toBe('sec-pim-admins|Group|Member|Morning|2026-11-16|08:05|Admin|admin@contoso.com|INC1');
    expect(input.template).toBe(text);
    expect(input.presetName).toBe('Morning');
    expect(input.ticketNumber).toBe('INC1');
  });

  it('puts the marker in front when asked', () => {
    const input = activationInput(item, sync({ marker: '#pim', markerPosition: 'prefix' }), ACCOUNT, { text: 'Work on {role}' }, monday);
    expect(input.justification).toBe('#pim Work on sec-pim-admins');
  });

  it('leaves the user variables empty without an account', () => {
    expect(activationInput(item, sync(), null, { text: '{user}/{upn}' }, monday).justification).toBe('/');
  });

  it('takes the ticket system from the settings and leaves it out when blank', () => {
    expect(activationInput(item, sync({ ticketSystem: 'ServiceNow' }), ACCOUNT).ticketSystem).toBe('ServiceNow');
    expect(activationInput(item, sync({ ticketSystem: '' }), ACCOUNT).ticketSystem).toBeUndefined();
  });

  it('uses the default duration of the item', () => {
    expect(activationInput(item, sync({ defaultDurationMinutes: 60 }), ACCOUNT).durationMinutes).toBe(60);
    expect(activationInput(item, sync({ defaultDurationMinutes: 60 }, 240), ACCOUNT).durationMinutes).toBe(240);
    expect(activationInput(item, sync({}, 1440), ACCOUNT).durationMinutes).toBe(720);
  });

  it('keeps an empty text instead of falling back to the template', () => {
    const input = activationInput(item, sync({ marker: '[M]' }), ACCOUNT, { text: '' }, monday);
    expect(input.template).toBe('');
    expect(input.justification).toBe('[M]');
  });

  it('defaults the time to now', () => {
    const before = new Date();
    const { justification } = activationInput(item, sync(), ACCOUNT, { text: '{date}' });
    const after = new Date();
    const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    expect([day(before), day(after)]).toContain(justification);
  });
});

describe('reactivationInput', () => {
  const previous: ActivationInput = {
    key: item.key,
    justification: 'Incident INC1 on 2026-11-16 08:05',
    template: 'Incident {ticket} on {date} {time}',
    presetName: 'Morning',
    ticketNumber: 'INC1',
    ticketSystem: 'Old system',
    durationMinutes: 60,
  };

  it('renders the earlier text again with the current date and marker', () => {
    const input = reactivationInput(item, sync({ marker: '[PIMX-C8854F9370]', ticketSystem: 'ServiceNow' }, 480), ACCOUNT, previous, wednesday);
    expect(input).toEqual({
      key: item.key,
      justification: 'Incident INC1 on 2026-11-18 17:35 [PIMX-C8854F9370]',
      template: previous.template,
      presetName: 'Morning',
      ticketNumber: 'INC1',
      ticketSystem: 'ServiceNow',
      durationMinutes: 480,
    });
  });

  it('adds a marker the earlier activation did not have', () => {
    const before = reactivationInput(item, sync(), ACCOUNT, previous, monday);
    const after = reactivationInput(item, sync({ marker: '[PIMX-1]' }), ACCOUNT, before, wednesday);
    expect(before.justification).toBe('Incident INC1 on 2026-11-16 08:05');
    expect(after.justification).toBe('Incident INC1 on 2026-11-18 17:35 [PIMX-1]');
  });

  it('never stacks the marker when it reactivates again and again', () => {
    let input = reactivationInput(item, sync({ marker: '[M]' }), ACCOUNT, previous, monday);
    for (let n = 0; n < 3; n++) input = reactivationInput(item, sync({ marker: '[M]' }), ACCOUNT, input, wednesday);
    expect(input.justification).toBe('Incident INC1 on 2026-11-18 17:35 [M]');
  });

  it('keeps the preset name for the {preset} variable', () => {
    const fromPreset = { ...previous, template: '{preset}: {role}' };
    expect(reactivationInput(item, sync(), ACCOUNT, fromPreset, wednesday).justification).toBe('Morning: sec-pim-admins');
  });

  it('uses the template from the settings for an input saved before the text was kept', () => {
    const legacy: ActivationInput = { key: item.key, justification: 'Stale text', ticketNumber: 'INC2', durationMinutes: 60 };
    const input = reactivationInput(item, sync({ template: 'Again {role} {ticket}', marker: '[M]' }), ACCOUNT, legacy, wednesday);
    expect(input.justification).toBe('Again sec-pim-admins INC2 [M]');
    expect(input.template).toBe('Again {role} {ticket}');
    expect(input.ticketNumber).toBe('INC2');
  });

  it('uses the template from the settings when there was no earlier activation', () => {
    const input = reactivationInput(item, sync({ marker: '[M]' }), ACCOUNT, undefined, wednesday);
    expect(input.justification).toBe('Activated sec-pim-admins via M365 PIM Manager on 2026-11-18 17:35 [M]');
    expect(input.ticketNumber).toBeUndefined();
    expect(input.presetName).toBeUndefined();
    expect(input.durationMinutes).toBe(720);
  });

  it('uses the key and name of the item it reactivates', () => {
    const other = role('r9');
    const input = reactivationInput(other, sync(), ACCOUNT, { ...previous, template: '{role}' }, wednesday);
    expect(input.key).toBe(other.key);
    expect(input.justification).toBe('Role r9');
  });
});
