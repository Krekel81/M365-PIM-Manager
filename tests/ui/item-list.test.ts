import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import ItemList from '@/ui/components/ItemList.svelte';
import type { ActivationResult, ActiveEntry, EligibleItem, Job } from '@/lib/model';
import { app } from '@/ui/state.svelte';
import { active, group, pending, role, snapshot } from '../helpers/items';
import { reactive } from '../helpers/reactive.svelte';
import { button, cleanup, click, fakeBackground, render, resetApp, setChecked, settle, text } from '../helpers/ui';

interface Options {
  active?: ActiveEntry[];
  selected?: string[];
  reorder?: boolean;
  /** Shows only these items, like a filtered tab. Defaults to all of app.items. */
  only?: (item: EligibleItem) => boolean;
}

function list(items: EligibleItem[], options: Options = {}) {
  app.snapshot = snapshot(items, options.active ?? []);
  flushSync();
  const selected = reactive<string[]>(options.selected ?? []);
  const reorder = reactive(options.reorder ?? false);
  const onactivate = vi.fn<(key: string) => void>();
  const onquick = vi.fn<(item: EligibleItem) => void>();
  const { target } = render(ItemList, {
    get items() {
      return options.only ? app.items.filter(options.only) : app.items;
    },
    get selected() {
      return selected.value;
    },
    set selected(value: string[]) {
      selected.value = value;
    },
    get reorder() {
      return reorder.value;
    },
    onactivate,
    onquick,
  });
  const rows = () => [...target.querySelectorAll('li.item')] as HTMLElement[];
  const row = (name: string) => {
    const found = rows().find((r) => r.querySelector('.title')?.textContent === name);
    if (!found) throw new Error(`No row for ${name}`);
    return found;
  };
  const names = () => rows().map((r) => r.querySelector('.title')?.textContent);
  return { target, selected, reorder, onactivate, onquick, rows, row, names };
}

function drag(el: Element, type: 'dragstart' | 'dragover' | 'dragleave' | 'drop' | 'dragend'): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  el.dispatchEvent(event);
  flushSync();
  return event;
}

beforeEach(resetApp);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ItemList', () => {
  describe('rows', () => {
    it('shows the kind, name, detail, requirements and maximum duration', () => {
      const l = list([
        role('a', { rank: 50, detail: 'Directory' }, { mfa: true, maxDurationMinutes: 90 }),
        group('g', { detail: 'Owner' }, { approval: true }),
      ]);
      expect(l.names()).toEqual(['Role a', 'Group g']);
      expect(text(l.row('Role a'))).toContain('Entra');
      expect(text(l.row('Role a'))).toContain('Directory');
      expect(text(l.row('Role a'))).toContain('MFA');
      expect(text(l.row('Role a'))).toContain('max 1h 30m');
      expect(l.row('Group g').querySelector('.kind.group')?.textContent).toBe('Group');
      expect(text(l.row('Group g'))).toContain('Owner');
      expect(text(l.row('Group g'))).toContain('Approval');
      expect(text(l.row('Group g'))).toContain('max 8h');
    });

    it('offers Auto-elevate and Activate for an eligible item', () => {
      const item = role('a');
      const l = list([item]);
      click(l.row('Role a').querySelector('button[aria-label="Auto-elevate"]'));
      expect(l.onquick).toHaveBeenCalledWith(expect.objectContaining({ key: 'entra:a:/' }));
      click(button(l.row('Role a'), 'Activate'));
      expect(l.onactivate).toHaveBeenCalledWith('entra:a:/');
    });

    it('shows the time left and Reactivate for an active item', async () => {
      const bg = fakeBackground({ reactivate: [] });
      const l = list([role('a')], { active: [active('entra:a:/')] });
      const r = l.row('Role a');
      expect(r.querySelector('.badge.ok')?.textContent).toBe('50m left');
      expect(button(r, 'Activate')).toBeNull();
      expect(r.querySelector('button[aria-label="Auto-elevate"]')).toBeNull();
      expect((r.querySelector('input[type="checkbox"]') as HTMLInputElement).disabled).toBe(true);
      const reactivate = button(r, 'Reactivate')!;
      expect(reactivate.disabled).toBe(false);
      expect(reactivate.title).toBe('Start over with your default of 8h');
      click(reactivate);
      await settle();
      expect(bg.requests).toEqual([{ type: 'reactivate', key: 'entra:a:/' }]);
    });

    it('names the item default in the Reactivate hint', () => {
      app.sync = { ...app.sync, itemPrefs: { 'entra:a:/': { durationMinutes: 90 } } };
      const l = list([role('a')], { active: [active('entra:a:/')] });
      expect(button(l.row('Role a'), 'Reactivate')?.title).toBe('Start over with your default of 1h 30m');
    });

    it('blocks Reactivate in the first five minutes and says why under the name', () => {
      const fresh = active('entra:a:/', { startDateTime: new Date(app.now - 2 * 60_000).toISOString() });
      const l = list([role('a'), role('b')], { active: [fresh, active('entra:b:/')] });
      const early = button(l.row('Role a'), 'Reactivate')!;
      expect(early.disabled).toBe(true);
      expect(early.title).toBe('Reactivating deactivates first, which PIM cannot do in the first 5 minutes after activation');
      expect(l.row('Role a').querySelector('.body .cooldown')?.textContent?.trim()).toBe(
        'PIM cannot deactivate in the first 5 minutes. Possible in 3m.',
      );
      expect(button(l.row('Role b'), 'Reactivate')?.disabled).toBe(false);
      expect(l.row('Role b').querySelector('.cooldown')).toBeNull();
      l.reorder.value = true;
      flushSync();
      expect(l.row('Role a').querySelector('.cooldown')).toBeNull();
      l.reorder.value = false;
      app.now += 3 * 60_000;
      flushSync();
      expect(button(l.row('Role a'), 'Reactivate')?.disabled).toBe(false);
      expect(l.row('Role a').querySelector('.cooldown')).toBeNull();
    });

    it('shows a spinner on the item being reactivated and leaves the others free', async () => {
      let finish!: (results: ActivationResult[]) => void;
      fakeBackground({ reactivate: () => new Promise<ActivationResult[]>((resolve) => (finish = resolve)) });
      const l = list([role('a'), role('b')], { active: [active('entra:a:/'), active('entra:b:/')] });
      click(button(l.row('Role a'), 'Reactivate'));
      await settle();
      const badge = l.row('Role a').querySelector('.badge.busy');
      expect(badge?.textContent).toBe('Reactivating...');
      expect(badge?.querySelector('.spinner')).not.toBeNull();
      expect(button(l.row('Role a'), 'Reactivate')).toBeNull();
      expect(button(l.row('Role b'), 'Reactivate')?.disabled).toBe(false);
      finish([]);
      await settle();
      expect(l.row('Role a').querySelector('.badge.busy')).toBeNull();
      expect(button(l.row('Role a'), 'Reactivate')?.disabled).toBe(false);
    });

    it('shows a permanent assignment without Reactivate or the PIM wait, even a new one', () => {
      const assigned = active('entra:a:/', { permanent: true, endDateTime: null, startDateTime: new Date(app.now - 60_000).toISOString() });
      const l = list([role('a')], { active: [assigned] });
      expect(l.row('Role a').querySelector('.badge.ok')?.textContent).toBe('Permanent');
      expect(button(l.row('Role a'), 'Reactivate')).toBeNull();
      expect(l.row('Role a').querySelector('.cooldown')).toBeNull();
    });

    it('shows a pending request and keeps the item selectable', () => {
      const l = list([role('a')], { active: [pending('entra:a:/')] });
      const r = l.row('Role a');
      expect(r.querySelector('.badge.warn')?.textContent).toBe('Pending');
      expect(button(r, 'Activate')).toBeNull();
      expect((r.querySelector('input[type="checkbox"]') as HTMLInputElement).disabled).toBe(false);
    });

    it('treats an ended activation as eligible again', () => {
      const ended = active('entra:a:/', { endDateTime: new Date(app.now - 1000).toISOString() });
      const l = list([role('a')], { active: [ended] });
      expect(button(l.row('Role a'), 'Activate')).not.toBeNull();
    });
  });

  describe('selection', () => {
    it('ticks and unticks items through the bound selection', () => {
      const l = list([role('a'), role('b')], { selected: ['entra:b:/'] });
      const box = (name: string) => l.row(name).querySelector('input[aria-label^="Select"]') as HTMLInputElement;
      expect(box('Role b').checked).toBe(true);
      expect(box('Role a').getAttribute('aria-label')).toBe('Select Role a');
      expect(l.row('Role b').classList.contains('selected')).toBe(true);
      setChecked(box('Role a'), true);
      expect(l.selected.value).toEqual(['entra:b:/', 'entra:a:/']);
      expect(l.row('Role a').classList.contains('selected')).toBe(true);
      setChecked(box('Role b'), false);
      expect(l.selected.value).toEqual(['entra:a:/']);
      expect(l.row('Role b').classList.contains('selected')).toBe(false);
    });

    it('follows selection changes from outside', () => {
      const l = list([role('a')]);
      l.selected.value = ['entra:a:/'];
      flushSync();
      expect((l.row('Role a').querySelector('input[type="checkbox"]') as HTMLInputElement).checked).toBe(true);
    });
  });

  describe('favourites', () => {
    it('stars and unstars an item', async () => {
      const l = list([role('a')]);
      const star = () => l.row('Role a').querySelector('button.star') as HTMLButtonElement;
      expect(star().getAttribute('aria-label')).toBe('Add to favourites');
      expect(star().textContent).toBe('☆');
      click(star());
      expect(star().getAttribute('aria-label')).toBe('Remove from favourites');
      expect(star().textContent).toBe('★');
      expect(star().classList.contains('on')).toBe(true);
      await settle();
      expect((await fakeBrowser.storage.sync.get('favourites')).favourites).toEqual(['entra:a:/']);
      click(star());
      expect(app.sync.favourites).toEqual([]);
    });
  });

  describe('reorder mode', () => {
    const three = () => [role('a', { rank: 30 }), role('b', { rank: 20 }), role('c', { rank: 10 })];

    it('swaps the checkbox and actions for move controls', () => {
      const l = list(three(), { reorder: true, active: [active('entra:b:/')] });
      expect(l.target.querySelector('input[type="checkbox"]')).toBeNull();
      expect(button(l.target, 'Activate')).toBeNull();
      expect(button(l.target, 'Reactivate')).toBeNull();
      expect(l.target.querySelector('button[aria-label="Auto-elevate"]')).toBeNull();
      expect(l.row('Role a').getAttribute('draggable')).toBe('true');
      expect(l.row('Role a').querySelectorAll('button[aria-label^="Move"]')).toHaveLength(2);
      l.reorder.value = false;
      flushSync();
      expect(l.row('Role a').getAttribute('draggable')).toBe('false');
      expect(button(l.row('Role b'), 'Reactivate')).not.toBeNull();
    });

    it('moves items up and down and saves the order', async () => {
      const l = list(three(), { reorder: true });
      click(l.row('Role a').querySelector('button[aria-label="Move down"]'));
      expect(l.names()).toEqual(['Role b', 'Role a', 'Role c']);
      click(l.row('Role c').querySelector('button[aria-label="Move up"]'));
      expect(l.names()).toEqual(['Role b', 'Role c', 'Role a']);
      await settle();
      expect((await fakeBrowser.storage.sync.get('order')).order).toEqual(['entra:b:/', 'entra:c:/', 'entra:a:/']);
    });

    it('ignores moves past the ends', async () => {
      const l = list(three(), { reorder: true });
      click(l.row('Role a').querySelector('button[aria-label="Move up"]'));
      click(l.row('Role c').querySelector('button[aria-label="Move down"]'));
      await settle();
      expect(app.sync.order).toEqual([]);
      expect(await fakeBrowser.storage.sync.get('order')).toEqual({});
    });

    it('moves past hidden items in a filtered list', () => {
      const items = [role('x', { rank: 50 }), group('a', { rank: 40 }), role('y', { rank: 30 }), group('b', { rank: 20 })];
      const l = list(items, { reorder: true, only: (i) => i.kind === 'group' });
      click(l.row('Group a').querySelector('button[aria-label="Move down"]'));
      expect(app.sync.order).toEqual(['entra:x:/', 'entra:y:/', 'group:b:member', 'group:a:member']);
      expect(l.names()).toEqual(['Group b', 'Group a']);
    });

    it('drops a dragged item on another one', async () => {
      const l = list(three(), { reorder: true });
      drag(l.row('Role a'), 'dragstart');
      const over = drag(l.row('Role c'), 'dragover');
      expect(over.defaultPrevented).toBe(true);
      expect(l.row('Role c').classList.contains('over')).toBe(true);
      const dropped = drag(l.row('Role c'), 'drop');
      expect(dropped.defaultPrevented).toBe(true);
      expect(l.names()).toEqual(['Role b', 'Role c', 'Role a']);
      expect(l.rows().some((r) => r.classList.contains('over'))).toBe(false);
      await settle();
      expect((await fakeBrowser.storage.sync.get('order')).order).toEqual(['entra:b:/', 'entra:c:/', 'entra:a:/']);
    });

    it('clears the highlight when the drag leaves or ends', () => {
      const l = list(three(), { reorder: true });
      drag(l.row('Role a'), 'dragstart');
      drag(l.row('Role b'), 'dragover');
      drag(l.row('Role b'), 'dragleave');
      expect(l.row('Role b').classList.contains('over')).toBe(false);
      drag(l.row('Role c'), 'dragover');
      drag(l.row('Role a'), 'dragend');
      expect(l.row('Role c').classList.contains('over')).toBe(false);
      drag(l.row('Role c'), 'drop');
      expect(app.sync.order).toEqual([]);
    });

    it('does nothing when an item is dropped on itself', () => {
      const l = list(three(), { reorder: true });
      drag(l.row('Role b'), 'dragstart');
      drag(l.row('Role b'), 'drop');
      expect(app.sync.order).toEqual([]);
    });

    it('does not accept drops outside reorder mode', () => {
      const l = list(three());
      const over = drag(l.row('Role b'), 'dragover');
      expect(over.defaultPrevented).toBe(false);
      expect(l.row('Role b').classList.contains('over')).toBe(false);
    });
  });

  describe('while a job runs', () => {
    const job = (overrides: Partial<Job> = {}): Job => ({
      id: 'job-1',
      label: 'Two roles',
      running: true,
      startedAt: new Date(app.now).toISOString(),
      total: 2,
      keys: ['entra:a:/', 'entra:b:/'],
      results: [],
      ...overrides,
    });
    const busy = (l: ReturnType<typeof list>, name: string) => l.row(name).querySelector('.badge.busy')?.textContent ?? null;
    const box = (l: ReturnType<typeof list>, name: string) => l.row(name).querySelector('input[type="checkbox"]') as HTMLInputElement;

    it('shows Activating... on the items still waiting for a result and locks them', () => {
      app.job = job({ results: [{ key: 'entra:b:/', name: 'Role b', status: 'failed', message: 'Denied.' }] });
      const l = list([role('a'), role('b'), role('c')]);
      expect(busy(l, 'Role a')).toBe('Activating...');
      expect(l.row('Role a').querySelector('.badge.busy .spinner')).not.toBeNull();
      expect(box(l, 'Role a').disabled).toBe(true);
      expect(button(l.row('Role a'), 'Activate')).toBeNull();
      expect(busy(l, 'Role b')).toBeNull();
      expect(box(l, 'Role b').disabled).toBe(false);
      expect(button(l.row('Role b'), 'Activate')).not.toBeNull();
      expect(busy(l, 'Role c')).toBeNull();
    });

    it('keeps an activated item busy until the job ends with the list loaded again', () => {
      app.job = job({ results: [{ key: 'entra:a:/', name: 'Role a', status: 'activated' }] });
      const l = list([role('a'), role('b')]);
      expect(busy(l, 'Role a')).toBe('Activating...');
      app.job = { ...app.job, running: false };
      flushSync();
      expect(busy(l, 'Role a')).toBeNull();
      expect(busy(l, 'Role b')).toBeNull();
    });

    it('stops waiting for a job that claims to have run for an hour', () => {
      app.job = job({ startedAt: new Date(app.now - 60 * 60_000).toISOString() });
      const l = list([role('a')]);
      expect(busy(l, 'Role a')).toBeNull();
      expect(button(l.row('Role a'), 'Activate')).not.toBeNull();
    });
  });
});
