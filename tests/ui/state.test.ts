import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { Job } from '@/lib/model';
import { DEFAULT_SETTINGS } from '@/lib/settings';
import { app } from '@/ui/state.svelte';
import { ACCOUNT, active, pending, role, snapshot } from '../helpers/items';
import { fakeBackground, resetApp, settle } from '../helpers/ui';

const JOB: Job = { id: 'job-1', label: 'Role a', running: false, startedAt: new Date().toISOString(), total: 1, results: [] };

beforeEach(resetApp);
afterEach(() => {
  vi.restoreAllMocks();
  resetApp();
});

describe('items', () => {
  it('ranks by privilege and follows the saved order', () => {
    app.snapshot = snapshot([role('a', { rank: 10 }), role('b', { rank: 50 }), role('c', { rank: 5 })]);
    expect(app.items.map((i) => i.name)).toEqual(['Role b', 'Role a', 'Role c']);
    app.sync = { ...app.sync, order: ['entra:a:/', 'entra:b:/'] };
    expect(app.items.map((i) => i.name)).toEqual(['Role a', 'Role b', 'Role c']);
  });

  it('is empty without a snapshot', () => {
    expect(app.items).toEqual([]);
  });
});

describe('activeByKey', () => {
  it('skips ended activations, keeps permanent ones and prefers active over pending', () => {
    const ended = active('entra:a:/', { endDateTime: new Date(Date.now() - 60_000).toISOString() });
    const permanent = active('entra:b:/', { endDateTime: null, permanent: true });
    const live = active('entra:c:/');
    app.snapshot = snapshot([], [ended, permanent, pending('entra:c:/'), live, pending('entra:d:/')]);
    expect([...app.activeByKey.keys()].sort()).toEqual(['entra:b:/', 'entra:c:/', 'entra:d:/']);
    expect(app.activeByKey.get('entra:c:/')).toEqual(live);
    expect(app.activeByKey.get('entra:d:/')?.state).toBe('pending');
  });

  it('keeps the active entry when a pending one comes later', () => {
    const live = active('entra:a:/');
    app.snapshot = snapshot([], [live, pending('entra:a:/')]);
    expect(app.activeByKey.get('entra:a:/')).toEqual(live);
  });

  it('drops an activation once the clock passes its end', () => {
    const end = Date.now() + 60_000;
    app.snapshot = snapshot([], [active('entra:a:/', { endDateTime: new Date(end).toISOString() })]);
    expect(app.activeByKey.has('entra:a:/')).toBe(true);
    app.now = end + 1;
    expect(app.activeByKey.has('entra:a:/')).toBe(false);
  });
});

describe('init', () => {
  beforeEach(() => {
    app.ready = false;
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  });

  it('loads local and synced state', async () => {
    const snap = snapshot([role('a')]);
    await fakeBrowser.storage.local.set({ snapshot: snap, job: JOB, popupSize: { width: 900, height: 100 } });
    await fakeBrowser.storage.sync.set({ favourites: ['entra:a:/'], settings: { tenant: ' ', template: 'T' } });
    await app.init();
    expect(app.snapshot).toEqual(snap);
    expect(app.account).toBeNull();
    expect(app.job).toEqual(JOB);
    expect(app.sync.favourites).toEqual(['entra:a:/']);
    expect(app.sync.settings).toEqual({ ...DEFAULT_SETTINGS, template: 'T' });
    expect(app.popupSize).toEqual({ width: 800, height: 360 });
    expect(app.ready).toBe(true);
  });

  it('follows local storage changes, including removals', async () => {
    await app.init();
    const snap = snapshot([role('a')]);
    await fakeBrowser.storage.local.set({ snapshot: snap, account: ACCOUNT, job: JOB });
    expect(app.snapshot).toEqual(snap);
    expect(app.account).toEqual(ACCOUNT);
    expect(app.job).toEqual(JOB);
    await fakeBrowser.storage.local.remove(['account', 'job']);
    expect(app.account).toBeNull();
    expect(app.job).toBeNull();
    expect(app.snapshot).toEqual(snap);
  });

  it('ignores the same keys in other storage areas', async () => {
    await app.init();
    await fakeBrowser.storage.session.set({ account: ACCOUNT });
    expect(app.account).toBeNull();
  });

  it('follows synced changes from other devices', async () => {
    await app.init();
    await fakeBrowser.storage.sync.set({ favourites: ['entra:b:/'], order: 'damaged' });
    expect(app.sync.favourites).toEqual(['entra:b:/']);
    expect(app.sync.order).toEqual([]);
    expect(app.sync.settings).toEqual(DEFAULT_SETTINGS);
  });

  it('moves the clock every 15 seconds', async () => {
    await app.init();
    const start = Date.now();
    const initial = app.now;
    vi.advanceTimersByTime(14_999);
    expect(app.now).toBe(initial);
    vi.advanceTimersByTime(1);
    expect(app.now).toBe(start + 15_000);
    vi.advanceTimersByTime(15_000);
    expect(app.now).toBe(start + 30_000);
  });

  it('refreshes quietly when signed in with an old snapshot', async () => {
    const bg = fakeBackground({ refresh: new Error('offline') });
    const old = snapshot([], [], { loadedAt: new Date(Date.now() - 61_000).toISOString() });
    await fakeBrowser.storage.local.set({ account: ACCOUNT, snapshot: old });
    await app.init();
    await settle();
    expect(bg.requests).toEqual([{ type: 'refresh' }]);
    expect(app.toast).toBeNull();
    expect(app.busy).toBe(false);
  });

  it('refreshes when signed in without a snapshot', async () => {
    const bg = fakeBackground({ refresh: snapshot([]) });
    await fakeBrowser.storage.local.set({ account: ACCOUNT });
    await app.init();
    await settle();
    expect(bg.types()).toEqual(['refresh']);
  });

  it('does not refresh a recent snapshot or when signed out', async () => {
    const bg = fakeBackground({ refresh: snapshot([]) });
    await fakeBrowser.storage.local.set({ account: ACCOUNT, snapshot: snapshot([]) });
    await app.init();
    await fakeBrowser.storage.local.clear();
    await fakeBrowser.storage.local.set({ snapshot: snapshot([], [], { loadedAt: new Date(0).toISOString() }) });
    await app.init();
    await settle();
    expect(bg.requests).toEqual([]);
  });
});

describe('call', () => {
  it('returns the value and counts the request as busy while it runs', async () => {
    const finish: ((value: ReturnType<typeof snapshot>) => void)[] = [];
    const bg = fakeBackground({ refresh: () => new Promise((resolve) => finish.push(resolve)) });
    const result = app.call({ type: 'refresh', force: true });
    expect(app.busy).toBe(true);
    expect(app.pending).toBe(1);
    const second = app.call({ type: 'refresh' });
    expect(app.pending).toBe(2);
    await settle();
    const snap = snapshot([role('a')]);
    finish[0](snap);
    expect(await result).toEqual(snap);
    expect(app.pending).toBe(1);
    expect(app.busy).toBe(true);
    finish[1](snap);
    expect(await second).toEqual(snap);
    expect(app.busy).toBe(false);
    expect(bg.requests).toEqual([{ type: 'refresh', force: true }, { type: 'refresh' }]);
    expect(app.toast).toBeNull();
  });

  it('shows the success text', async () => {
    fakeBackground({ cancel: undefined });
    await app.call({ type: 'cancel', key: 'k' }, { success: 'Request cancelled.' });
    expect(app.toast).toEqual({ text: 'Request cancelled.', error: false });
  });

  it('shows errors as an error toast and returns undefined', async () => {
    fakeBackground({ deactivate: new Error('Too soon.') });
    expect(await app.call({ type: 'deactivate', key: 'k' }, { success: 'never' })).toBeUndefined();
    expect(app.toast).toEqual({ text: 'Too soon.', error: true });
    expect(app.busy).toBe(false);
  });

  it('keeps quiet errors to itself', async () => {
    fakeBackground({ refresh: new Error('offline') });
    expect(await app.call({ type: 'refresh' }, { quiet: true })).toBeUndefined();
    expect(app.toast).toBeNull();
  });

  it('says so when the background does not answer', async () => {
    vi.spyOn(fakeBrowser.runtime, 'sendMessage').mockResolvedValue(undefined as never);
    await app.call({ type: 'refresh' });
    expect(app.toast).toEqual({ text: 'The background service did not answer.', error: true });
  });
});

describe('flash', () => {
  it('clears a message after 3.5 seconds and an error after 8', () => {
    vi.useFakeTimers();
    app.flash('Saved.');
    vi.advanceTimersByTime(3499);
    expect(app.toast).toEqual({ text: 'Saved.', error: false });
    vi.advanceTimersByTime(1);
    expect(app.toast).toBeNull();
    app.flash('Broken.', true);
    vi.advanceTimersByTime(7999);
    expect(app.toast?.text).toBe('Broken.');
    vi.advanceTimersByTime(1);
    expect(app.toast).toBeNull();
  });

  it('does not let an old timer clear a newer message', () => {
    vi.useFakeTimers();
    app.flash('First.');
    vi.advanceTimersByTime(3000);
    app.flash('Second.');
    vi.advanceTimersByTime(600);
    expect(app.toast?.text).toBe('Second.');
    vi.advanceTimersByTime(2900);
    expect(app.toast).toBeNull();
  });
});

describe('save', () => {
  it('cleans the value, updates the state at once and syncs it', async () => {
    const saving = app.save('settings', { ...DEFAULT_SETTINGS, tenant: '  ', defaultDurationMinutes: -5 });
    expect(app.sync.settings.tenant).toBe('organizations');
    await saving;
    const stored = await fakeBrowser.storage.sync.get('settings');
    expect(stored.settings).toEqual(DEFAULT_SETTINGS);
  });

  it('stores a plain copy of reactive values', async () => {
    app.sync = { ...app.sync, favourites: ['a'] };
    await app.save('favourites', [...app.sync.favourites, 'b']);
    expect((await fakeBrowser.storage.sync.get('favourites')).favourites).toEqual(['a', 'b']);
  });
});

describe('confirm and answer', () => {
  it('resolves with the answer and closes the question', async () => {
    const asked = app.confirm('Sure?');
    expect(app.confirmation?.text).toBe('Sure?');
    expect(app.confirmation?.confirmLabel).toBe('Continue');
    app.answer(true);
    expect(await asked).toBe(true);
    expect(app.confirmation).toBeNull();
    const again = app.confirm('Really?', 'Delete');
    expect(app.confirmation?.confirmLabel).toBe('Delete');
    app.answer(false);
    expect(await again).toBe(false);
  });

  it('turns down an open question when a new one comes', async () => {
    const first = app.confirm('One?');
    const second = app.confirm('Two?');
    expect(await first).toBe(false);
    expect(app.confirmation?.text).toBe('Two?');
    app.answer(true);
    expect(await second).toBe(true);
  });

  it('ignores an answer without a question', () => {
    expect(() => app.answer(true)).not.toThrow();
  });
});

describe('resizePopup', () => {
  it('clamps the size and only stores it when asked', async () => {
    app.resizePopup({ width: 2000 });
    expect(app.popupSize).toEqual({ width: 800, height: 600 });
    await settle();
    expect(await fakeBrowser.storage.local.get('popupSize')).toEqual({});
    app.resizePopup({ height: 100.4 }, true);
    expect(app.popupSize).toEqual({ width: 800, height: 360 });
    await settle();
    expect((await fakeBrowser.storage.local.get('popupSize')).popupSize).toEqual({ width: 800, height: 360 });
  });
});

describe('working', () => {
  const running = (overrides: Partial<Job> = {}): Job => ({
    ...JOB,
    running: true,
    startedAt: new Date(app.now).toISOString(),
    total: 2,
    keys: ['entra:a:/', 'entra:b:/'],
    ...overrides,
  });

  it('names what a request in flight does to an item', async () => {
    const release: ((value: never) => void)[] = [];
    const hold = () => new Promise<never>((resolve) => release.push(resolve));
    fakeBackground({ activate: hold, quickActivate: hold, runPreset: hold, reactivate: hold, deactivate: hold, cancel: hold, refresh: hold });
    app.sync = { ...app.sync, presets: [{ id: 'p', name: 'P', itemKeys: ['entra:p:/'], slot: null }] };
    void app.call({ type: 'activate', inputs: [{ key: 'entra:a:/', justification: 'Work', durationMinutes: 60 }], label: 'A' });
    void app.call({ type: 'quickActivate', keys: ['entra:q:/'], label: 'Q' });
    void app.call({ type: 'runPreset', id: 'p' });
    void app.call({ type: 'runPreset', id: 'gone' });
    void app.call({ type: 'reactivate', key: 'entra:r:/' });
    void app.call({ type: 'deactivate', key: 'entra:d:/' });
    void app.call({ type: 'cancel', key: 'entra:c:/' });
    void app.call({ type: 'refresh' });
    const keys = ['a', 'q', 'p', 'r', 'd', 'c', 'x'].map((k) => `entra:${k}:/`);
    expect(keys.map((k) => app.working(k))).toEqual(['activate', 'activate', 'activate', 'reactivate', 'deactivate', 'cancel', null]);
    expect(app.sending('refresh')).toBe(true);
    expect(app.sending('runPreset')).toBe(true);
    expect(app.sending('signIn')).toBe(false);
    await settle();
    for (const resolve of release) resolve(undefined as never);
    await settle();
    expect(app.requests).toEqual([]);
    expect(keys.map((k) => app.working(k))).toEqual([null, null, null, null, null, null, null]);
    expect(app.sending('refresh')).toBe(false);
  });

  it('marks the items of a running job until each has a result that ends the work', () => {
    app.job = running();
    expect(app.working('entra:a:/')).toBe('activate');
    expect(app.working('entra:c:/')).toBeNull();
    app.job = running({
      results: [
        { key: 'entra:a:/', name: 'Role a', status: 'activated' },
        { key: 'entra:b:/', name: 'Role b', status: 'failed', message: 'Denied.' },
      ],
    });
    // The list only shows it as active after the refresh at the end of the job.
    expect(app.working('entra:a:/')).toBe('activate');
    expect(app.working('entra:b:/')).toBeNull();
    app.job = running({
      results: [
        { key: 'entra:a:/', name: 'Role a', status: 'pending' },
        { key: 'entra:b:/', name: 'Role b', status: 'skipped' },
      ],
    });
    expect(app.working('entra:a:/')).toBe('activate');
    expect(app.working('entra:b:/')).toBeNull();
    app.job = running({ kind: 'reactivate', keys: ['entra:a:/'], total: 1 });
    expect(app.working('entra:a:/')).toBe('reactivate');
  });

  it('prefers the request in flight over the job', async () => {
    let finish!: () => void;
    fakeBackground({ deactivate: () => new Promise<void>((resolve) => (finish = resolve)) });
    app.job = running();
    const call = app.call({ type: 'deactivate', key: 'entra:a:/' });
    expect(app.working('entra:a:/')).toBe('deactivate');
    await settle();
    finish();
    await call;
    expect(app.working('entra:a:/')).toBe('activate');
  });

  it('ignores finished jobs, jobs saved without keys and jobs cut off an hour ago', () => {
    app.job = running({ running: false });
    expect(app.jobRunning).toBe(false);
    expect(app.working('entra:a:/')).toBeNull();
    app.job = running({ keys: undefined });
    expect(app.jobRunning).toBe(true);
    expect(app.working('entra:a:/')).toBeNull();
    app.job = running({ startedAt: new Date(app.now - 60 * 60_000 + 1).toISOString() });
    expect(app.jobRunning).toBe(true);
    app.now += 1;
    expect(app.jobRunning).toBe(false);
    expect(app.working('entra:a:/')).toBeNull();
  });
});

describe('loading', () => {
  it('is on while this window waits for the background or a job runs there', async () => {
    expect(app.loading).toBe(false);
    app.job = { ...JOB, running: true, startedAt: new Date(app.now).toISOString() };
    expect(app.loading).toBe(true);
    app.job = { ...JOB, running: false };
    expect(app.loading).toBe(false);
    let finish!: (value: ReturnType<typeof snapshot>) => void;
    fakeBackground({ refresh: () => new Promise((resolve) => (finish = resolve)) });
    const call = app.call({ type: 'refresh' });
    expect(app.loading).toBe(true);
    await settle();
    finish(snapshot([]));
    await call;
    expect(app.loading).toBe(false);
  });
});

describe('waitLeft', () => {
  it('counts down to five minutes after the start', () => {
    expect(app.waitLeft(null)).toBe(0);
    expect(app.waitLeft(new Date(app.now - 60_000).toISOString())).toBe(4 * 60_000);
    expect(app.waitLeft(new Date(app.now - 5 * 60_000).toISOString())).toBe(0);
    expect(app.waitLeft(new Date(app.now - 6 * 60_000).toISOString())).toBe(0);
    // A start in the future, from a clock that runs behind, waits the full five minutes from there.
    expect(app.waitLeft(new Date(app.now + 60_000).toISOString())).toBe(6 * 60_000);
  });
});

describe('tooSoon', () => {
  it('is true only in the first five minutes', () => {
    expect(app.tooSoon(null)).toBe(false);
    expect(app.tooSoon(new Date(app.now - 4 * 60_000).toISOString())).toBe(true);
    expect(app.tooSoon(new Date(app.now - 5 * 60_000).toISOString())).toBe(false);
    expect(app.tooSoon(new Date(app.now - 60 * 60_000).toISOString())).toBe(false);
  });
});

describe('reactivate', () => {
  it('reactivates at once without approval', async () => {
    const bg = fakeBackground({ reactivate: [] });
    await app.reactivate(role('a'));
    expect(app.confirmation).toBeNull();
    expect(bg.requests).toEqual([{ type: 'reactivate', key: 'entra:a:/' }]);
  });

  it('asks first when approval is needed', async () => {
    const bg = fakeBackground({ reactivate: [] });
    const item = role('a', {}, { approval: true });
    const declined = app.reactivate(item);
    flushSync();
    expect(app.confirmation?.text).toBe(
      'Role a needs approval. Reactivating ends your current access until the new request is approved.',
    );
    expect(app.confirmation?.confirmLabel).toBe('Reactivate');
    app.answer(false);
    await declined;
    expect(bg.requests).toEqual([]);
    const accepted = app.reactivate(item);
    app.answer(true);
    await accepted;
    expect(bg.types()).toEqual(['reactivate']);
  });
});

describe('favourites', () => {
  it('adds and removes a favourite and syncs it', async () => {
    expect(app.isFavourite('entra:a:/')).toBe(false);
    app.toggleFavourite('entra:a:/');
    app.toggleFavourite('entra:b:/');
    expect(app.isFavourite('entra:a:/')).toBe(true);
    app.toggleFavourite('entra:a:/');
    expect(app.sync.favourites).toEqual(['entra:b:/']);
    await settle();
    expect((await fakeBrowser.storage.sync.get('favourites')).favourites).toEqual(['entra:b:/']);
  });
});
