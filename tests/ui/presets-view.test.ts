import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import PresetsView from '@/ui/components/PresetsView.svelte';
import type { ActivationResult, Preset } from '@/lib/model';
import { app } from '@/ui/state.svelte';
import { fakes } from '../helpers/fake-apis';
import { group, role, snapshot } from '../helpers/items';
import { reactive } from '../helpers/reactive.svelte';
import { button, cleanup, click, fakeBackground, render, resetApp, setChecked, setValue, settle, text } from '../helpers/ui';

const ITEMS = [role('a', { rank: 30 }), role('b', { rank: 20 }), group('g', { rank: 10 })];

function preset(id: string, overrides: Partial<Preset> = {}): Preset {
  return { id, name: `Preset ${id}`, itemKeys: ['entra:a:/'], slot: null, template: '', ...overrides };
}

async function view(presets: Preset[] = [], selectedKeys: string[] = []) {
  app.snapshot = snapshot(ITEMS);
  app.sync = { ...app.sync, presets, settings: { ...app.sync.settings, template: 'Global {role}' } };
  flushSync();
  const selected = reactive(selectedKeys);
  const onrun = vi.fn();
  const { target } = render(PresetsView, {
    get selected() {
      return selected.value;
    },
    onrun,
  });
  await settle();
  const form = () => target.querySelector('form');
  return {
    target,
    selected,
    onrun,
    form,
    name: () => form()?.querySelector('input[type="text"]') as HTMLInputElement,
    slot: () => form()?.querySelector('select') as HTMLSelectElement,
    template: () => form()?.querySelector('textarea') as HTMLTextAreaElement,
    pick: (label: string) => {
      const found = [...(form()?.querySelectorAll('fieldset label') ?? [])].find((l) => text(l).startsWith(label));
      if (!found) throw new Error(`No item ${label}`);
      return found.querySelector('input') as HTMLInputElement;
    },
    legend: () => text(form()!.querySelector('legend')!),
    save: () => button(target, 'Save preset') as HTMLButtonElement,
    cards: () => [...target.querySelectorAll('li.preset')] as HTMLElement[],
    card: (name: string) => {
      const found = [...target.querySelectorAll('li.preset')].find((c) => c.querySelector('.title')?.textContent === name);
      if (!found) throw new Error(`No preset ${name}`);
      return found as HTMLElement;
    },
  };
}

async function stored(): Promise<Preset[] | undefined> {
  return (await fakeBrowser.storage.sync.get('presets')).presets as Preset[] | undefined;
}

beforeEach(() => {
  resetApp();
  fakes().getAllCommands.mockResolvedValue([
    { name: '_execute_action', shortcut: 'Alt+P' },
    { name: 'preset-1', shortcut: 'Ctrl+Shift+1' },
    { name: 'preset-2', shortcut: '' },
    { name: 'preset-3' },
  ]);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('PresetsView', () => {
  describe('list', () => {
    it('explains presets when there are none', async () => {
      const v = await view();
      expect(text(v.target)).toContain('Presets activate a fixed set of roles and groups in one go');
      expect(button(v.target, 'New preset')).not.toBeNull();
    });

    it('offers to start from the selection', async () => {
      const v = await view([], ['entra:a:/', 'group:g:member']);
      expect(button(v.target, 'New preset from 2 selected')).not.toBeNull();
      v.selected.value = [];
      flushSync();
      expect(button(v.target, 'New preset')).not.toBeNull();
    });

    it('shows the items, with the shortcut or slot of each preset', async () => {
      const v = await view([
        preset('1', { slot: 1, itemKeys: ['entra:a:/', 'group:g:member'] }),
        preset('2', { slot: 2, itemKeys: ['entra:gone:/'] }),
        preset('3'),
      ]);
      expect(v.cards().map((c) => c.querySelector('.title')?.textContent)).toEqual(['Preset 1', 'Preset 2', 'Preset 3']);
      expect(v.card('Preset 1').querySelector('.req')?.textContent).toBe('Ctrl+Shift+1');
      expect(text(v.card('Preset 1'))).toContain('Role a, Group g');
      expect(v.card('Preset 2').querySelector('.req')?.textContent).toBe('Slot 2');
      expect(text(v.card('Preset 2'))).toContain('No longer eligible');
      expect(v.card('Preset 3').querySelector('.req')).toBeNull();
    });

    it('runs a preset and tells the app', async () => {
      const bg = fakeBackground({ runPreset: [] });
      const v = await view([preset('1')]);
      click(button(v.card('Preset 1'), 'Auto-elevate'));
      await settle();
      expect(bg.requests).toEqual([{ type: 'runPreset', id: '1' }]);
      expect(v.onrun).toHaveBeenCalledOnce();
    });

    it('shows a spinner on the running preset and leaves the others free', async () => {
      let finish!: (results: ActivationResult[]) => void;
      fakeBackground({ runPreset: () => new Promise<ActivationResult[]>((resolve) => (finish = resolve)) });
      const v = await view([preset('1'), preset('2')]);
      click(button(v.card('Preset 1'), 'Auto-elevate'));
      await settle();
      const running = button(v.card('Preset 1'), 'Activating...');
      expect(running?.disabled).toBe(true);
      expect(running?.querySelector('.spinner')).not.toBeNull();
      expect(button(v.card('Preset 2'), 'Auto-elevate')?.disabled).toBe(false);
      finish([]);
      await settle();
      expect(button(v.card('Preset 1'), 'Auto-elevate')?.disabled).toBe(false);
    });

    it('deletes a preset', async () => {
      const v = await view([preset('1'), preset('2')]);
      click(v.card('Preset 1').querySelector('button[aria-label="Delete preset"]'));
      await settle();
      expect(v.cards()).toHaveLength(1);
      expect(await stored()).toEqual([preset('2')]);
    });

    it('opens the shortcut settings of the browser', async () => {
      const create = vi.spyOn(fakeBrowser.tabs, 'create');
      const v = await view();
      click(button(v.target, 'Set shortcut keys'));
      expect(create).toHaveBeenCalledWith({ url: 'chrome://extensions/shortcuts' });
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 Chrome/130.0 Safari/537.36 Edg/130.0');
      click(button(v.target, 'Set shortcut keys'));
      expect(create).toHaveBeenLastCalledWith({ url: 'edge://extensions/shortcuts' });
    });
  });

  describe('creating', () => {
    it('needs a name and at least one item', async () => {
      const v = await view();
      click(button(v.target, 'New preset'));
      expect(v.form()).not.toBeNull();
      expect(v.legend()).toBe('Items (0)');
      expect(v.save().disabled).toBe(true);
      setValue(v.name(), 'Daily');
      expect(v.save().disabled).toBe(true);
      setChecked(v.pick('Role b'), true);
      expect(v.legend()).toBe('Items (1)');
      expect(v.save().disabled).toBe(false);
      setValue(v.name(), '   ');
      expect(v.save().disabled).toBe(true);
    });

    it('saves a new preset at the end with a trimmed name', async () => {
      const v = await view([preset('1')]);
      click(button(v.target, 'New preset'));
      setValue(v.name(), '  Daily admin  ');
      setChecked(v.pick('Group g'), true);
      setChecked(v.pick('Role a'), true);
      setValue(v.slot(), '3');
      setValue(v.template(), 'Preset {preset}');
      click(v.save());
      await settle();
      expect(v.form()).toBeNull();
      const saved = await stored();
      expect(saved).toHaveLength(2);
      expect(saved![0]).toEqual(preset('1'));
      expect(saved![1]).toEqual({
        id: expect.any(String),
        name: 'Daily admin',
        itemKeys: ['group:g:member', 'entra:a:/'],
        slot: 3,
        template: 'Preset {preset}',
      });
      expect(text(v.card('Daily admin'))).toContain('Group g, Role a');
    });

    it('starts with the selected items ticked', async () => {
      const v = await view([], ['entra:b:/', 'group:g:member']);
      click(button(v.target, 'New preset from 2 selected'));
      expect(v.pick('Role a').checked).toBe(false);
      expect(v.pick('Role b').checked).toBe(true);
      expect(v.pick('Group g').checked).toBe(true);
      expect(v.legend()).toBe('Items (2)');
      setChecked(v.pick('Role b'), false);
      expect(v.legend()).toBe('Items (1)');
    });

    it('shows the global template as the hint', async () => {
      const v = await view();
      click(button(v.target, 'New preset'));
      expect(v.template().placeholder).toBe('Global {role}');
    });

    it('does not save an empty preset submitted another way', async () => {
      const v = await view();
      click(button(v.target, 'New preset'));
      setValue(v.name(), 'Nothing');
      v.form()!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await settle();
      expect(v.form()).not.toBeNull();
      expect(await stored()).toBeUndefined();
    });

    it('throws nothing away on Cancel', async () => {
      const v = await view([preset('1')]);
      click(button(v.target, 'New preset'));
      setValue(v.name(), 'Draft');
      await settle();
      click(button(v.target, 'Cancel'));
      expect(v.form()).toBeNull();
      expect(v.cards()).toHaveLength(1);
      expect(await stored()).toBeUndefined();
    });
  });

  describe('slots', () => {
    it('lists ten slots with their keys and blocks the ones in use', async () => {
      const v = await view([preset('1', { slot: 2 })]);
      click(button(v.target, 'New preset'));
      const options = [...v.slot().options];
      expect(options).toHaveLength(11);
      expect(options.slice(0, 4).map((o) => text(o))).toEqual(['None', 'Slot 1 (Ctrl+Shift+1)', 'Slot 2 (no key set)', 'Slot 3 (no key set)']);
      expect(text(options[10])).toBe('Slot 10 (no key set)');
      expect(options.filter((o) => o.disabled).map((o) => text(o))).toEqual(['Slot 2 (no key set)']);
      expect(v.slot().selectedOptions[0].textContent).toBe('None');
    });

    it('keeps the own slot of an edited preset available', async () => {
      const v = await view([preset('1', { slot: 2 }), preset('2', { slot: 5 })]);
      click(button(v.card('Preset 1'), 'Edit'));
      const disabled = [...v.slot().options].filter((o) => o.disabled).map((o) => text(o));
      expect(disabled).toEqual(['Slot 5 (no key set)']);
      expect(text(v.slot().selectedOptions[0])).toBe('Slot 2 (no key set)');
    });

    it('can take a slot away again', async () => {
      const v = await view([preset('1', { slot: 4 })]);
      click(button(v.card('Preset 1'), 'Edit'));
      setValue(v.slot(), '');
      click(v.save());
      await settle();
      expect((await stored())![0].slot).toBeNull();
    });
  });

  describe('editing', () => {
    it('loads the preset and keeps its place in the list', async () => {
      const v = await view([preset('1'), preset('2', { itemKeys: ['entra:b:/'], template: 'Own' }), preset('3')]);
      click(button(v.card('Preset 2'), 'Edit'));
      expect(v.name().value).toBe('Preset 2');
      expect(v.template().value).toBe('Own');
      expect(v.pick('Role b').checked).toBe(true);
      setValue(v.name(), 'Renamed');
      setChecked(v.pick('Role a'), true);
      click(v.save());
      await settle();
      expect(v.cards().map((c) => c.querySelector('.title')?.textContent)).toEqual(['Preset 1', 'Renamed', 'Preset 3']);
      expect((await stored())![1]).toEqual(preset('2', { name: 'Renamed', itemKeys: ['entra:b:/', 'entra:a:/'], template: 'Own' }));
    });

    it('leaves the preset alone until saved', async () => {
      const v = await view([preset('1')]);
      click(button(v.card('Preset 1'), 'Edit'));
      setValue(v.name(), 'Changed');
      setChecked(v.pick('Role b'), true);
      await settle();
      click(button(v.target, 'Cancel'));
      expect(app.sync.presets).toEqual([preset('1')]);
      expect(text(v.card('Preset 1'))).toContain('Role a');
    });

    it('lists items that are no longer eligible so they can be removed', async () => {
      const v = await view([preset('1', { itemKeys: ['entra:a:/', 'entra:gone:/'] })]);
      click(button(v.card('Preset 1'), 'Edit'));
      const stale = v.pick('No longer eligible');
      expect(stale.checked).toBe(true);
      expect(text(stale.closest('label')!)).toBe('No longer eligible entra:gone:/');
      expect(v.legend()).toBe('Items (2)');
      setChecked(stale, false);
      expect(v.legend()).toBe('Items (1)');
      expect(v.pick('No longer eligible').checked).toBe(false);
      click(v.save());
      await settle();
      expect((await stored())![0].itemKeys).toEqual(['entra:a:/']);
    });

    it('does not list stale items for a new preset', async () => {
      const v = await view([preset('1', { itemKeys: ['entra:gone:/'] })]);
      click(button(v.card('Preset 1'), 'Edit'));
      click(button(v.target, 'Cancel'));
      click(button(v.target, 'New preset'));
      expect(() => v.pick('No longer eligible')).toThrow();
    });
  });
});
