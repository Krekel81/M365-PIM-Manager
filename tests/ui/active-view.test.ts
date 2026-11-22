import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import ActiveView from '@/ui/components/ActiveView.svelte';
import type { ActiveEntry, EligibleItem } from '@/lib/model';
import { app } from '@/ui/state.svelte';
import { active, pending, role, snapshot } from '../helpers/items';
import { button, cleanup, click, fakeBackground, render, resetApp, settle, text } from '../helpers/ui';

function view(items: EligibleItem[], entries: ActiveEntry[]) {
  app.snapshot = snapshot(items, entries);
  flushSync();
  const { target } = render(ActiveView);
  const rows = () => [...target.querySelectorAll('li.item')] as HTMLElement[];
  const row = (name: string) => {
    const found = rows().find((r) => r.querySelector('.title')?.textContent === name);
    if (!found) throw new Error(`No row for ${name}`);
    return found;
  };
  return { target, rows, row, names: () => rows().map((r) => r.querySelector('.title')?.textContent) };
}

// Relative to the UI clock, not Date.now(), so a test that moves the clock lands exactly where it means to.
const minutesAgo = (m: number) => new Date(app.now - m * 60_000).toISOString();

beforeEach(resetApp);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ActiveView', () => {
  it('says when nothing is active', () => {
    const v = view([role('a')], [active('entra:a:/', { endDateTime: minutesAgo(1) })]);
    expect(text(v.target)).toBe('Nothing is active right now.');
  });

  it('lists active and pending items first and permanent assignments last', () => {
    const items = [role('a', { rank: 30 }), role('b', { rank: 20 }), role('c', { rank: 10 }), role('d', { rank: 5 })];
    const v = view(items, [active('entra:a:/', { permanent: true, endDateTime: null }), active('entra:b:/'), pending('entra:c:/')]);
    expect(v.names()).toEqual(['Role b', 'Role c', 'Role a']);
    expect(text(v.row('Role b'))).toContain('Directory');
  });

  it('leaves out entries for items that are not eligible', () => {
    const v = view([role('a')], [active('entra:a:/'), active('entra:gone:/')]);
    expect(v.names()).toEqual(['Role a']);
  });

  it('shows an assignment without actions or the PIM wait, even a new one', () => {
    const v = view([role('a')], [active('entra:a:/', { permanent: true, endDateTime: null, startDateTime: minutesAgo(1) })]);
    expect(v.row('Role a').querySelector('.badge')?.textContent).toBe('Assigned');
    expect(v.row('Role a').querySelectorAll('button')).toHaveLength(0);
    expect(v.row('Role a').querySelector('.cooldown')).toBeNull();
  });

  describe('pending requests', () => {
    it('cancels a request and confirms it', async () => {
      const bg = fakeBackground({ cancel: undefined });
      const v = view([role('a')], [pending('entra:a:/')]);
      expect(v.row('Role a').querySelector('.badge.warn')?.textContent).toBe('Waiting for approval');
      click(button(v.row('Role a'), 'Cancel'));
      await settle();
      expect(bg.requests).toEqual([{ type: 'cancel', key: 'entra:a:/' }]);
      expect(app.toast).toEqual({ text: 'Request cancelled.', error: false });
    });

    it('shows a spinner in place of Cancel until the request is cancelled', async () => {
      let finish!: () => void;
      fakeBackground({ cancel: () => new Promise<void>((resolve) => (finish = resolve)) });
      const v = view([role('a'), role('b')], [pending('entra:a:/'), pending('entra:b:/')]);
      click(button(v.row('Role a'), 'Cancel'));
      await settle();
      const badge = v.row('Role a').querySelector('.badge.busy');
      expect(badge?.textContent).toBe('Cancelling...');
      expect(badge?.getAttribute('role')).toBe('status');
      expect(badge?.querySelector('.spinner')).not.toBeNull();
      expect(button(v.row('Role a'), 'Cancel')).toBeNull();
      expect(button(v.row('Role b'), 'Cancel')?.disabled).toBe(false);
      finish();
      await settle();
      expect(v.row('Role a').querySelector('.badge.busy')).toBeNull();
      expect(button(v.row('Role a'), 'Cancel')).not.toBeNull();
    });
  });

  describe('active items', () => {
    it('shows the time left and the default for Reactivate', () => {
      app.sync = { ...app.sync, settings: { ...app.sync.settings, defaultDurationMinutes: 120 } };
      const v = view([role('a')], [active('entra:a:/')]);
      const r = v.row('Role a');
      expect(r.querySelector('.badge.ok')?.textContent).toBe('50m left');
      expect(button(r, 'Reactivate')?.title).toBe('Start over with your default of 2h');
      expect(button(r, 'Deactivate')?.title).toBe('Deactivate now');
    });

    it('updates the time left as the clock moves', () => {
      const v = view([role('a')], [active('entra:a:/')]);
      app.now += 20 * 60_000;
      flushSync();
      expect(v.row('Role a').querySelector('.badge.ok')?.textContent).toBe('30m left');
      app.now += 31 * 60_000;
      flushSync();
      expect(text(v.target)).toBe('Nothing is active right now.');
    });

    it('deactivates and says so', async () => {
      const bg = fakeBackground({ deactivate: undefined });
      const v = view([role('a')], [active('entra:a:/')]);
      click(button(v.row('Role a'), 'Deactivate'));
      await settle();
      expect(bg.requests).toEqual([{ type: 'deactivate', key: 'entra:a:/' }]);
      expect(app.toast).toEqual({ text: 'Role a deactivated.', error: false });
    });

    it('shows why a deactivation failed', async () => {
      fakeBackground({ deactivate: new Error('PIM refused.') });
      const v = view([role('a')], [active('entra:a:/')]);
      click(button(v.row('Role a'), 'Deactivate'));
      await settle();
      expect(app.toast).toEqual({ text: 'PIM refused.', error: true });
    });

    it('reactivates, asking first when approval is needed', async () => {
      const bg = fakeBackground({ reactivate: [] });
      const v = view([role('a'), role('b', {}, { approval: true })], [active('entra:a:/'), active('entra:b:/')]);
      click(button(v.row('Role a'), 'Reactivate'));
      await settle();
      expect(bg.requests).toEqual([{ type: 'reactivate', key: 'entra:a:/' }]);
      click(button(v.row('Role b'), 'Reactivate'));
      expect(app.confirmation?.confirmLabel).toBe('Reactivate');
      app.answer(true);
      await settle();
      expect(bg.requests).toEqual([
        { type: 'reactivate', key: 'entra:a:/' },
        { type: 'reactivate', key: 'entra:b:/' },
      ]);
    });

    it('blocks both actions in the first five minutes and says why under the name', () => {
      const v = view([role('a')], [active('entra:a:/', { startDateTime: minutesAgo(3) })]);
      const r = v.row('Role a');
      const note = () => r.querySelector('.body .cooldown')?.textContent?.trim();
      expect(button(r, 'Reactivate')?.disabled).toBe(true);
      expect(button(r, 'Reactivate')?.title).toBe('Reactivating deactivates first, which PIM cannot do in the first 5 minutes after activation');
      expect(button(r, 'Deactivate')?.disabled).toBe(true);
      expect(button(r, 'Deactivate')?.title).toBe('PIM cannot deactivate in the first 5 minutes after activation');
      expect(note()).toBe('PIM cannot deactivate in the first 5 minutes. Possible in 2m.');
      app.now += 2 * 60_000 - 1;
      flushSync();
      expect(button(r, 'Deactivate')?.disabled).toBe(true);
      expect(note()).toBe('PIM cannot deactivate in the first 5 minutes. Possible in 1m.');
      app.now += 1;
      flushSync();
      expect(button(r, 'Deactivate')?.disabled).toBe(false);
      expect(button(r, 'Reactivate')?.disabled).toBe(false);
      expect(note()).toBeUndefined();
    });

    it('shows a spinner in place of the actions while deactivating, and leaves other items alone', async () => {
      let finish!: () => void;
      fakeBackground({ deactivate: () => new Promise<void>((resolve) => (finish = resolve)) });
      const v = view([role('a'), role('b')], [active('entra:a:/'), active('entra:b:/')]);
      click(button(v.row('Role a'), 'Deactivate'));
      await settle();
      expect(v.row('Role a').querySelector('.badge.busy')?.textContent).toBe('Deactivating...');
      expect(v.row('Role a').querySelector('.badge.ok')).toBeNull();
      expect(v.row('Role a').querySelectorAll('button')).toHaveLength(0);
      expect(button(v.row('Role b'), 'Deactivate')?.disabled).toBe(false);
      expect(button(v.row('Role b'), 'Reactivate')?.disabled).toBe(false);
      finish();
      await settle();
      expect(v.row('Role a').querySelector('.badge.busy')).toBeNull();
      expect(button(v.row('Role a'), 'Deactivate')?.disabled).toBe(false);
    });

    it('marks an item the background is still reactivating, also when the view opens later', () => {
      app.job = {
        id: 'job-1',
        label: 'Reactivate Role a',
        running: true,
        startedAt: new Date(app.now).toISOString(),
        total: 1,
        keys: ['entra:a:/'],
        kind: 'reactivate',
        results: [],
      };
      const v = view([role('a'), role('b')], [active('entra:a:/'), active('entra:b:/')]);
      expect(v.row('Role a').querySelector('.badge.busy')?.textContent).toBe('Reactivating...');
      expect(v.row('Role b').querySelector('.badge.busy')).toBeNull();
      app.job = { ...app.job, running: false };
      flushSync();
      expect(v.row('Role a').querySelector('.badge.busy')).toBeNull();
      expect(button(v.row('Role a'), 'Reactivate')).not.toBeNull();
    });
  });
});
