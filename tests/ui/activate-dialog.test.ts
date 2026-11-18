import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import ActivateDialog from '@/ui/components/ActivateDialog.svelte';
import type { EligibleItem, ItemPref } from '@/lib/model';
import type { Settings } from '@/lib/settings';
import { app } from '@/ui/state.svelte';
import { ACCOUNT, role, snapshot } from '../helpers/items';
import { button, cleanup, click, fakeBackground, render, resetApp, setChecked, setValue, settle, text } from '../helpers/ui';

interface Options {
  keys?: string[];
  settings?: Partial<Settings>;
  itemPrefs?: Record<string, ItemPref>;
}

function open(items: EligibleItem[], options: Options = {}) {
  app.account = ACCOUNT;
  app.snapshot = snapshot(items);
  app.sync = {
    ...app.sync,
    settings: { ...app.sync.settings, template: 'Working on {role}', ...options.settings },
    itemPrefs: options.itemPrefs ?? {},
  };
  flushSync();
  const onclose = vi.fn<(done: boolean) => void>();
  const { target } = render(ActivateDialog, { keys: options.keys ?? items.map((i) => i.key), onclose });
  const rows = () => [...target.querySelectorAll('ul.rows > li')] as HTMLElement[];
  return {
    target,
    onclose,
    rows,
    justification: () => target.querySelector('textarea') as HTMLTextAreaElement,
    ticket: () => target.querySelector('input[type="text"]') as HTMLInputElement,
    submit: () => button(target, 'Activate') as HTMLButtonElement,
    notices: () => [...target.querySelectorAll('.notice.error')].map((n) => text(n)),
    previews: () => rows().map((r) => text(r.querySelector('.preview')!)),
  };
}

function checkbox(row: HTMLElement, label: string): HTMLInputElement {
  const found = [...row.querySelectorAll('label')].find((l) => l.textContent?.includes(label));
  if (!found) throw new Error(`No checkbox labelled ${label}`);
  return found.querySelector('input') as HTMLInputElement;
}

function duration(row: HTMLElement): HTMLSelectElement {
  return row.querySelector('select[aria-label="Duration"]') as HTMLSelectElement;
}

/** Presses a key in an element; the event bubbles up to the window like a real key press. */
function press(el: Element, key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  el.dispatchEvent(event);
  flushSync();
  return event;
}

beforeEach(resetApp);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ActivateDialog', () => {
  describe('opening', () => {
    it('shows one item with the template, an optional ticket and the default duration', () => {
      const d = open([role('a')]);
      expect(text(d.target.querySelector('h2')!)).toBe('Activate Role a');
      expect(d.justification().value).toBe('Working on {role}');
      expect(text(d.target)).toContain('Ticket number (optional)');
      expect(d.ticket().placeholder).toBe('Ticket');
      const select = duration(d.rows()[0]);
      expect([...select.options].map((o) => o.textContent)).toEqual(['30m', '1h', '2h', '3h', '4h', '6h', '8h']);
      expect(select.selectedOptions[0].textContent).toBe('8h');
      expect(d.previews()).toEqual(['Working on Role a']);
      expect(d.notices()).toEqual([]);
      expect(d.submit().disabled).toBe(false);
    });

    it('offers own text only when there are several items', () => {
      const single = open([role('a')]);
      expect(text(single.rows()[0])).not.toContain('Own text');
      cleanup();
      const several = open([role('a'), role('b')]);
      expect(text(several.target.querySelector('h2')!)).toBe('Activate 2 items');
      expect(several.rows().every((r) => text(r).includes('Own text'))).toBe(true);
    });

    it('lists only known items, in the app order', () => {
      const d = open([role('a', { rank: 10 }), role('b', { rank: 50 }), role('c')], {
        keys: ['entra:missing:/', 'entra:a:/', 'entra:b:/'],
      });
      expect(d.rows().map((r) => text(r.querySelector('strong')!))).toEqual(['Role b', 'Role a']);
    });

    it('preselects the item default, else the global default, capped at the maximum', () => {
      const d = open([role('a'), role('b'), role('c', {}, { maxDurationMinutes: 60 })], {
        settings: { defaultDurationMinutes: 120 },
        itemPrefs: { 'entra:a:/': { durationMinutes: 90 } },
      });
      const [a, b, c] = d.rows().map(duration);
      expect(a.selectedOptions[0].textContent).toBe('1h 30m');
      expect([...a.options].map((o) => o.textContent)).toContain('1h 30m');
      expect(b.selectedOptions[0].textContent).toBe('2h');
      expect(c.selectedOptions[0].textContent).toBe('1h');
      expect([...c.options].map((o) => o.textContent)).toEqual(['30m', '1h']);
    });

    it('shows the requirements of each item', () => {
      const d = open([role('a', {}, { mfa: true, approval: true, authContext: 'c1' })]);
      expect([...d.rows()[0].querySelectorAll('.req')].map((r) => r.textContent)).toEqual(['AC c1', 'MFA', 'Approval']);
    });

    it('uses the ticket system as the placeholder', () => {
      const d = open([role('a')], { settings: { ticketSystem: 'ServiceNow' } });
      expect(d.ticket().placeholder).toBe('ServiceNow');
    });
  });

  describe('preview', () => {
    it('fills in the variables and the account', () => {
      const d = open([role('a', { detail: 'Directory' })], {
        settings: { template: '{role} ({type}, {scope}) by {user} {upn} for {ticket}' },
      });
      setValue(d.ticket(), 'INC-1');
      expect(d.previews()).toEqual(['Role a (Entra role, Directory) by Admin admin@contoso.com for INC-1']);
    });

    it('follows edits to the justification', () => {
      const d = open([role('a'), role('b')]);
      setValue(d.justification(), 'Fixing {role}');
      expect(d.previews()).toEqual(['Fixing Role a', 'Fixing Role b']);
    });

    it('adds the marker after or before the text', () => {
      const after = open([role('a')], { settings: { marker: '[PIMX-AB]' } });
      expect(after.previews()).toEqual(['Working on Role a [PIMX-AB]']);
      cleanup();
      const before = open([role('a')], { settings: { marker: '[PIMX-AB]', markerPosition: 'prefix' } });
      expect(before.previews()).toEqual(['[PIMX-AB] Working on Role a']);
    });
  });

  describe('checks', () => {
    it('needs a ticket number when an item requires one', () => {
      const d = open([role('a', {}, { ticket: true }), role('b')]);
      expect(text(d.target)).toContain('Ticket number (required)');
      expect(d.notices()).toEqual(['Needs a ticket number: Role a']);
      expect(d.submit().disabled).toBe(true);
      setValue(d.ticket(), '   ');
      expect(d.submit().disabled).toBe(true);
      setValue(d.ticket(), 'INC-1');
      expect(d.notices()).toEqual([]);
      expect(d.submit().disabled).toBe(false);
    });

    it('accepts an own ticket for the item that needs one', () => {
      const d = open([role('a', {}, { ticket: true }), role('b')]);
      const row = d.rows()[0];
      setChecked(checkbox(row, 'Own text'), true);
      setValue(row.querySelector('input[type="text"]'), 'CHG-9');
      expect(d.notices()).toEqual([]);
    });

    it('needs a justification when the text is empty', () => {
      const d = open([role('a'), role('b', {}, { justification: false })], { settings: { template: '' } });
      expect(d.notices()).toEqual(['Needs a justification: Role a']);
      expect(d.submit().disabled).toBe(true);
      setValue(d.justification(), 'Because');
      expect(d.notices()).toEqual([]);
    });

    it('does not count the marker alone as a justification', () => {
      const d = open([role('a')], { settings: { template: '  ', marker: '[PIMX-AB]' } });
      expect(d.previews()).toEqual(['[PIMX-AB]']);
      expect(d.notices()).toEqual(['Needs a justification: Role a']);
    });

    it('does not submit while a check fails', () => {
      const bg = fakeBackground({ activate: [] });
      const d = open([role('a', {}, { ticket: true })]);
      click(d.submit());
      expect(d.onclose).not.toHaveBeenCalled();
      expect(bg.requests).toEqual([]);
    });
  });

  describe('submitting', () => {
    it('closes first and then sends one activation', async () => {
      let closedFirst = false;
      const d = open([role('a')], { settings: { ticketSystem: 'ServiceNow' } });
      const bg = fakeBackground({
        activate: () => {
          closedFirst = d.onclose.mock.calls.length > 0;
          return [];
        },
      });
      setValue(d.ticket(), ' INC-7 ');
      setValue(duration(d.rows()[0]), '60');
      click(d.submit());
      await settle();
      expect(d.onclose).toHaveBeenCalledWith(true);
      expect(closedFirst).toBe(true);
      expect(bg.requests).toEqual([
        {
          type: 'activate',
          label: 'Role a',
          inputs: [
            {
              key: 'entra:a:/',
              justification: 'Working on Role a',
              template: 'Working on {role}',
              ticketNumber: 'INC-7',
              ticketSystem: 'ServiceNow',
              durationMinutes: 60,
            },
          ],
        },
      ]);
    });

    it('sends several items with their own durations and texts', async () => {
      const bg = fakeBackground({ activate: [] });
      const d = open([role('a'), role('b'), role('c')], { settings: { marker: '[M]' } });
      const [a, b, c] = d.rows();
      setValue(d.ticket(), 'INC-1');
      setValue(duration(a), '30');
      setChecked(checkbox(b, 'Own text'), true);
      setValue(b.querySelector('textarea'), 'Own reason for {role}');
      setValue(b.querySelector('input[type="text"]'), 'CHG-2');
      setChecked(checkbox(c, 'Own text'), true);
      setValue(c.querySelector('textarea'), '   ');
      setValue(c.querySelector('input[type="text"]'), '   ');
      click(d.submit());
      await settle();
      expect(bg.requests).toEqual([
        {
          type: 'activate',
          label: '3 items',
          inputs: [
            { key: 'entra:a:/', justification: 'Working on Role a [M]', template: 'Working on {role}', ticketNumber: 'INC-1', ticketSystem: undefined, durationMinutes: 30 },
            { key: 'entra:b:/', justification: 'Own reason for Role b [M]', template: 'Own reason for {role}', ticketNumber: 'CHG-2', ticketSystem: undefined, durationMinutes: 480 },
            { key: 'entra:c:/', justification: 'Working on Role c [M]', template: 'Working on {role}', ticketNumber: 'INC-1', ticketSystem: undefined, durationMinutes: 480 },
          ],
        },
      ]);
    });

    it('leaves the ticket out when there is none', async () => {
      const bg = fakeBackground({ activate: [] });
      const d = open([role('a')]);
      click(d.submit());
      await settle();
      const request = bg.requests[0] as Extract<(typeof bg.requests)[number], { type: 'activate' }>;
      expect(request.inputs[0].ticketNumber).toBeUndefined();
    });

    it('drops the own text again when the box is unticked', async () => {
      const bg = fakeBackground({ activate: [] });
      const d = open([role('a'), role('b')]);
      const row = d.rows()[0];
      setChecked(checkbox(row, 'Own text'), true);
      setValue(row.querySelector('textarea'), 'Something else');
      setChecked(checkbox(row, 'Own text'), false);
      expect(row.querySelector('textarea')).toBeNull();
      click(d.submit());
      await settle();
      const request = bg.requests[0] as Extract<(typeof bg.requests)[number], { type: 'activate' }>;
      expect(request.inputs[0].justification).toBe('Working on Role a');
      expect(request.inputs[0].template).toBe('Working on {role}');
    });

    it('sends the text as typed, so a reactivation can fill in the variables again', async () => {
      const bg = fakeBackground({ activate: [] });
      const d = open([role('a')], { settings: { marker: '[M]' } });
      setValue(d.justification(), 'Incident {ticket} on {date}');
      setValue(d.ticket(), 'INC-9');
      click(d.submit());
      await settle();
      const request = bg.requests[0] as Extract<(typeof bg.requests)[number], { type: 'activate' }>;
      expect(request.inputs[0].template).toBe('Incident {ticket} on {date}');
      expect(request.inputs[0].justification).toMatch(/^Incident INC-9 on \d{4}-\d{2}-\d{2} \[M\]$/);
    });

    it('remembers the duration for items marked as default and keeps other defaults', async () => {
      fakeBackground({ activate: [] });
      const d = open([role('a'), role('b')], { itemPrefs: { 'entra:z:/': { durationMinutes: 45 } } });
      const [a, b] = d.rows();
      setValue(duration(a), '120');
      setChecked(checkbox(a, 'Default for this item'), true);
      setValue(duration(b), '60');
      click(d.submit());
      await settle();
      const expected = { 'entra:z:/': { durationMinutes: 45 }, 'entra:a:/': { durationMinutes: 120 } };
      expect(app.sync.itemPrefs).toEqual(expected);
      expect((await fakeBrowser.storage.sync.get('itemPrefs')).itemPrefs).toEqual(expected);
    });

    it('saves no defaults when none are marked', async () => {
      fakeBackground({ activate: [] });
      const d = open([role('a')]);
      click(d.submit());
      await settle();
      expect(await fakeBrowser.storage.sync.get('itemPrefs')).toEqual({});
    });

    it('shows an error when the activation request fails', async () => {
      fakeBackground({ activate: new Error('Denied by policy.') });
      const d = open([role('a')]);
      click(d.submit());
      await settle();
      expect(app.toast).toEqual({ text: 'Denied by policy.', error: true });
    });
  });

  describe('closing', () => {
    it('closes without activating on Cancel', () => {
      const bg = fakeBackground({ activate: [] });
      const d = open([role('a')]);
      click(button(d.target, 'Cancel'));
      expect(d.onclose).toHaveBeenCalledWith(false);
      expect(bg.requests).toEqual([]);
    });

    it('closes on a click outside the dialog only', () => {
      const d = open([role('a')]);
      click(d.target.querySelector('form'));
      click(d.target.querySelector('h2'));
      expect(d.onclose).not.toHaveBeenCalled();
      click(d.target.querySelector('.backdrop'));
      expect(d.onclose).toHaveBeenCalledWith(false);
    });

    it('closes without activating on Escape and marks the key as handled', () => {
      const bg = fakeBackground({ activate: [] });
      const d = open([role('a')]);
      expect(press(d.justification(), 'Enter').defaultPrevented).toBe(false);
      expect(d.onclose).not.toHaveBeenCalled();
      const escape = press(d.justification(), 'Escape');
      expect(d.onclose).toHaveBeenCalledExactlyOnceWith(false);
      expect(escape.defaultPrevented).toBe(true);
      expect(bg.requests).toEqual([]);
    });

    it('leaves Escape to a handler that took it first and to an input method that is composing', () => {
      const d = open([role('a')]);
      d.justification().addEventListener('keydown', (e) => e.preventDefault(), { once: true });
      press(d.justification(), 'Escape');
      press(d.justification(), 'Escape', { isComposing: true });
      expect(d.onclose).not.toHaveBeenCalled();
      press(d.justification(), 'Escape');
      expect(d.onclose).toHaveBeenCalledExactlyOnceWith(false);
    });
  });
});
