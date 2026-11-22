import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import App from '@/ui/App.svelte';
import type { Account, Job, Snapshot } from '@/lib/model';
import { DEFAULT_SETTINGS } from '@/lib/settings';
import { app } from '@/ui/state.svelte';
import { fakes } from '../helpers/fake-apis';
import { ACCOUNT, active, group, pending, role, snapshot } from '../helpers/items';
import { button, cleanup, click, fakeBackground, render, resetApp, setChecked, setValue, settle, text } from '../helpers/ui';

type Mode = 'popup' | 'sidepanel' | 'tab';

interface Seed {
  account?: Account | null;
  snapshot?: Snapshot | null;
  favourites?: string[];
  job?: Job;
}

const ITEMS = [role('a', { rank: 30, detail: 'Directory' }), role('b', { rank: 20, detail: 'Admin unit Sales' }), group('g', { rank: 10 })];

async function open(mode: Mode = 'popup', seed: Seed = {}) {
  const account = seed.account === undefined ? ACCOUNT : seed.account;
  const snap = seed.snapshot === undefined ? snapshot(ITEMS) : seed.snapshot;
  await fakeBrowser.storage.local.set({
    ...(account ? { account } : {}),
    ...(snap ? { snapshot: snap } : {}),
    ...(seed.job ? { job: seed.job } : {}),
  });
  if (seed.favourites) await fakeBrowser.storage.sync.set({ favourites: seed.favourites });
  const { target } = render(App, { mode });
  await settle();
  const tab = (label: string) => {
    const found = [...target.querySelectorAll('nav.tabs button')].find((b) => text(b).startsWith(label));
    if (!found) throw new Error(`No tab ${label}`);
    return found as HTMLButtonElement;
  };
  const names = () => [...target.querySelectorAll('main li.item .title')].map((t) => t.textContent);
  const header = (label: string) => target.querySelector(`header button[aria-label="${label}"]`) as HTMLButtonElement | null;
  const select = (name: string) => setChecked(target.querySelector(`input[aria-label="Select ${name}"]`), true);
  const footer = () => target.querySelector('footer.selection') as HTMLElement | null;
  return { target, tab, names, header, select, footer };
}

function pointer(el: Element, type: string, init: MouseEventInit = {}): MouseEvent {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...init });
  el.dispatchEvent(event);
  flushSync();
  return event;
}

function key(el: Element | Window, k: string, shiftKey = false): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: k, shiftKey, bubbles: true, cancelable: true });
  el.dispatchEvent(event);
  flushSync();
  return event;
}

let close: ReturnType<typeof vi.fn>;
let capture: ReturnType<typeof vi.fn>;

beforeEach(() => {
  resetApp();
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  close = vi.fn();
  vi.spyOn(window, 'close').mockImplementation(close as () => void);
  capture = vi.fn();
  Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', { value: capture, configurable: true, writable: true });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('App', () => {
  describe('start', () => {
    it('shows Loading until the state is read', async () => {
      app.ready = false;
      const { target } = render(App, { mode: 'popup' });
      expect(text(target)).toContain('Loading...');
      await settle();
      expect(text(target)).not.toContain('Loading...');
    });

    it('asks to sign in when signed out', async () => {
      const bg = fakeBackground({ signIn: ACCOUNT });
      const a = await open('popup', { account: null, snapshot: null });
      expect(text(a.target)).toContain('Sign in to your tenant');
      expect(a.header('Refresh')).toBeNull();
      expect(a.target.querySelector('nav.tabs')).toBeNull();
      click(button(a.target, 'Sign in with Microsoft'));
      await settle();
      expect(bg.types()).toEqual(['signIn']);
      expect(app.toast).toEqual({ text: 'Signed in.', error: false });
    });

    it('shows a spinner while signing in', async () => {
      let finish!: (value: Account) => void;
      fakeBackground({ signIn: () => new Promise<Account>((resolve) => (finish = resolve)) });
      const a = await open('popup', { account: null, snapshot: null });
      click(button(a.target, 'Sign in with Microsoft'));
      await settle();
      const waiting = button(a.target, 'Signing in...');
      expect(waiting?.disabled).toBe(true);
      expect(waiting?.querySelector('.spinner')).not.toBeNull();
      expect(a.target.querySelector('header .loading')?.classList.contains('on')).toBe(true);
      finish(ACCOUNT);
      await settle();
      expect(button(a.target, 'Signing in...')).toBeNull();
      expect(a.target.querySelector('header .loading')?.classList.contains('on')).toBe(false);
    });

    it('reaches the settings while signed out', async () => {
      const a = await open('popup', { account: null, snapshot: null });
      click(a.header('Settings'));
      expect(text(a.target)).not.toContain('Sign in to your tenant');
      expect(button(a.target, 'Save settings')).not.toBeNull();
      expect(a.header('Settings')?.classList.contains('on')).toBe(true);
    });

    it('opens on All without favourites', async () => {
      const a = await open();
      expect(a.tab('All').classList.contains('on')).toBe(true);
      expect(a.names()).toEqual(['Role a', 'Role b', 'Group g']);
    });

    it('opens on Favourites when there are some', async () => {
      const a = await open('popup', { favourites: ['group:g:member'] });
      expect(a.tab('Favourites').classList.contains('on')).toBe(true);
      expect(a.names()).toEqual(['Group g']);
    });

    it('says the list is loading before the first snapshot', async () => {
      fakeBackground({ refresh: () => new Promise<Snapshot>(() => {}) });
      const a = await open('popup', { snapshot: null });
      expect(text(a.target)).toContain('Loading your eligible roles and groups...');
    });

    it('follows updates the background writes to storage', async () => {
      const a = await open();
      await fakeBrowser.storage.local.set({ snapshot: snapshot([role('z')]) });
      flushSync();
      expect(a.names()).toEqual(['Role z']);
    });

    it('takes settings synced from elsewhere into the open Settings form', async () => {
      const a = await open();
      click(a.header('Settings'));
      const template = a.target.querySelector('textarea') as HTMLTextAreaElement;
      const marker = a.target.querySelector('input[placeholder^="A fixed string"]') as HTMLInputElement;
      setValue(template, 'Mine');
      await fakeBrowser.storage.sync.set({ settings: { ...DEFAULT_SETTINGS, template: 'Theirs', marker: '[B]' } });
      flushSync();
      expect(template.value).toBe('Mine');
      expect(marker.value).toBe('[B]');
    });
  });

  describe('tabs and search', () => {
    it('filters by kind', async () => {
      const a = await open();
      click(a.tab('Roles'));
      expect(a.names()).toEqual(['Role a', 'Role b']);
      click(a.tab('Groups'));
      expect(a.names()).toEqual(['Group g']);
      expect(a.tab('Groups').classList.contains('on')).toBe(true);
    });

    it('searches names and details, ignoring case and spaces', async () => {
      const a = await open();
      setValue(a.target.querySelector('input[type="search"]'), '  SALES ');
      expect(a.names()).toEqual(['Role b']);
      setValue(a.target.querySelector('input[type="search"]'), 'group');
      expect(a.names()).toEqual(['Group g']);
      setValue(a.target.querySelector('input[type="search"]'), 'nothing');
      expect(text(a.target.querySelector('main')!)).toContain('Nothing matches "nothing".');
    });

    it('explains empty tabs', async () => {
      const a = await open('popup', { snapshot: snapshot([role('a')]), favourites: ['entra:gone:/'] });
      expect(text(a.target.querySelector('main')!)).toContain('No favourites yet. Star items in the All tab to pin them here.');
      click(a.tab('Groups'));
      expect(text(a.target.querySelector('main')!)).toContain('Nothing eligible here.');
    });

    it('counts what is active, leaving out assignments', async () => {
      const snap = snapshot(ITEMS, [active('entra:a:/'), pending('entra:b:/'), active('group:g:member', { permanent: true, endDateTime: null })]);
      const a = await open('popup', { snapshot: snap });
      expect(a.tab('Active').querySelector('.count')?.textContent).toBe('2');
      click(a.tab('Active'));
      expect(text(a.target.querySelector('main')!)).toContain('Waiting for approval');
      cleanup();
      const none = await open();
      expect(none.tab('Active').querySelector('.count')).toBeNull();
    });

    it('shows presets and settings', async () => {
      const a = await open();
      click(a.tab('Presets'));
      expect(button(a.target, 'New preset')).not.toBeNull();
      click(a.header('Settings'));
      expect(button(a.target, 'Save settings')).not.toBeNull();
    });

    it('switches to reorder mode and back', async () => {
      const a = await open();
      click(button(a.target, 'Reorder'));
      expect(a.target.querySelector('button[aria-label="Move up"]')).not.toBeNull();
      click(button(a.target, 'Done'));
      expect(a.target.querySelector('button[aria-label="Move up"]')).toBeNull();
    });
  });

  describe('activating', () => {
    it('auto-elevates one item with its name as the label', async () => {
      const bg = fakeBackground({ quickActivate: [] });
      const a = await open();
      click(a.target.querySelector('button[aria-label="Auto-elevate"]'));
      await settle();
      expect(bg.requests).toEqual([{ type: 'quickActivate', keys: ['entra:a:/'], label: 'Role a' }]);
    });

    it('opens the dialog for one item', async () => {
      const a = await open();
      click(button(a.target, 'Activate'));
      expect(text(a.target.querySelector('h2')!)).toBe('Activate Role a');
      click(button(a.target, 'Cancel'));
      expect(a.target.querySelector('form.dialog')).toBeNull();
    });

    it('acts on the selection from the footer', async () => {
      const bg = fakeBackground({ quickActivate: [] });
      const a = await open();
      expect(a.footer()).toBeNull();
      a.select('Role a');
      a.select('Group g');
      expect(text(a.footer()!)).toContain('2 selected');
      click(button(a.footer()!, 'Auto-elevate'));
      await settle();
      expect(bg.requests).toEqual([{ type: 'quickActivate', keys: ['entra:a:/', 'group:g:member'], label: '2 items' }]);
      expect(a.footer()).toBeNull();
    });

    it('clears the selection', async () => {
      const a = await open();
      a.select('Role a');
      click(button(a.footer()!, 'Clear'));
      expect(a.footer()).toBeNull();
      expect((a.target.querySelector('input[aria-label="Select Role a"]') as HTMLInputElement).checked).toBe(false);
    });

    it('keeps the selection when the dialog is cancelled and clears it once submitted', async () => {
      const bg = fakeBackground({ activate: [] });
      const a = await open();
      a.select('Role a');
      a.select('Role b');
      click(button(a.footer()!, 'Activate...'));
      expect(text(a.target.querySelector('h2')!)).toBe('Activate 2 items');
      click(button(a.target.querySelector('form.dialog')!, 'Cancel'));
      expect(text(a.footer()!)).toContain('2 selected');
      click(button(a.footer()!, 'Activate...'));
      click(button(a.target.querySelector('form.dialog')!, 'Activate'));
      await settle();
      expect(bg.types()).toEqual(['activate']);
      expect(a.footer()).toBeNull();
      expect(a.target.querySelector('form.dialog')).toBeNull();
    });

    it('hides the footer on presets and settings but keeps the selection', async () => {
      const a = await open();
      a.select('Role a');
      click(a.tab('Presets'));
      expect(a.footer()).toBeNull();
      expect(button(a.target, 'New preset from 1 selected')).not.toBeNull();
      click(a.header('Settings'));
      expect(a.footer()).toBeNull();
      click(a.tab('Active'));
      expect(text(a.footer()!)).toContain('1 selected');
    });

    it('clears the selection after running a preset', async () => {
      const bg = fakeBackground({ runPreset: [] });
      await fakeBrowser.storage.sync.set({ presets: [{ id: 'p1', name: 'Daily', itemKeys: ['entra:a:/'], slot: null }] });
      const a = await open();
      a.select('Role b');
      click(a.tab('Presets'));
      click(button(a.target, 'Auto-elevate'));
      await settle();
      expect(bg.requests).toEqual([{ type: 'runPreset', id: 'p1' }]);
      click(a.tab('All'));
      expect(a.footer()).toBeNull();
    });

    it('drops selected items once they are active and keeps pending ones', async () => {
      const bg = fakeBackground({ quickActivate: [] });
      const a = await open();
      const box = (name: string) => a.target.querySelector(`input[aria-label="Select ${name}"]`) as HTMLInputElement;
      a.select('Role a');
      a.select('Role b');
      a.select('Group g');
      // An activation that already ended does not count, even before the next refresh removes it.
      const ended = active('group:g:member', { endDateTime: new Date(app.now - 1000).toISOString() });
      await fakeBrowser.storage.local.set({ snapshot: snapshot(ITEMS, [active('entra:a:/'), pending('entra:b:/'), ended]) });
      flushSync();
      expect(text(a.footer()!)).toContain('2 selected');
      expect(box('Role a').checked).toBe(false);
      expect(box('Role a').disabled).toBe(true);
      expect(box('Role b').checked).toBe(true);
      click(button(a.footer()!, 'Auto-elevate'));
      await settle();
      expect(bg.requests).toEqual([{ type: 'quickActivate', keys: ['entra:b:/', 'group:g:member'], label: '2 items' }]);
    });

    it('drops selected items that are no longer eligible', async () => {
      const a = await open();
      a.select('Role b');
      a.select('Group g');
      await fakeBrowser.storage.local.set({ snapshot: snapshot([ITEMS[0], ITEMS[1]]) });
      flushSync();
      expect(text(a.footer()!)).toContain('1 selected');
      await fakeBrowser.storage.local.set({ snapshot: snapshot([ITEMS[0]]) });
      flushSync();
      expect(a.footer()).toBeNull();
    });

    it('keeps selected items that the tab or the search hides', async () => {
      const a = await open();
      a.select('Role a');
      click(a.tab('Groups'));
      setValue(a.target.querySelector('input[type="search"]'), 'nothing');
      await fakeBrowser.storage.local.set({ snapshot: snapshot(ITEMS, [active('group:g:member')]) });
      flushSync();
      expect(text(a.footer()!)).toContain('1 selected');
    });
  });

  describe('notices', () => {
    it('shows the job banner', async () => {
      const job: Job = { id: 'j', label: 'Role a', running: true, startedAt: new Date().toISOString(), total: 2, results: [] };
      const a = await open('popup', { job });
      expect(text(a.target)).toContain('Working 0/2...');
    });

    it('asks to sign in again when the session expired', async () => {
      const bg = fakeBackground({ signIn: ACCOUNT });
      const a = await open('popup', { snapshot: snapshot(ITEMS, [], { needsSignIn: true }) });
      expect(text(a.target)).toContain('Your session expired. Sign in again');
      click(button(a.target, 'Sign in again'));
      await settle();
      expect(bg.types()).toEqual(['signIn']);
    });

    it('names the source that failed to load', async () => {
      const a = await open('popup', { snapshot: snapshot(ITEMS, [], { errors: { entra: 'Forbidden.', group: 'Timed out.' } }) });
      expect([...a.target.querySelectorAll('.notice.error')].map((n) => text(n))).toEqual(['Entra roles: Forbidden.', 'Groups: Timed out.']);
    });

    it('shows messages as a status toast', async () => {
      const a = await open();
      app.flash('Saved.');
      flushSync();
      const toast = a.target.querySelector('.toast[role="status"]')!;
      expect(toast.textContent).toBe('Saved.');
      expect(toast.classList.contains('error')).toBe(false);
      app.flash('Broken.', true);
      flushSync();
      expect(a.target.querySelector('.toast')?.classList.contains('error')).toBe(true);
    });
  });

  describe('confirm dialog', () => {
    it('answers with the buttons', async () => {
      const a = await open();
      const yes = app.confirm('End access?', 'Reactivate');
      flushSync();
      expect(text(a.target.querySelector('[role="alertdialog"]')!)).toBe('End access? Cancel Reactivate');
      click(button(a.target.querySelector('[role="alertdialog"]')!, 'Reactivate'));
      expect(await yes).toBe(true);
      const no = app.confirm('End access?');
      flushSync();
      click(button(a.target.querySelector('[role="alertdialog"]')!, 'Cancel'));
      expect(await no).toBe(false);
      expect(a.target.querySelector('[role="alertdialog"]')).toBeNull();
    });

    it('says no on Escape or a click outside', async () => {
      const a = await open();
      const escaped = app.confirm('One?');
      flushSync();
      key(window, 'Enter');
      expect(app.confirmation).not.toBeNull();
      key(window, 'Escape');
      expect(await escaped).toBe(false);
      const outside = app.confirm('Two?');
      flushSync();
      click(a.target.querySelector('[role="alertdialog"]'));
      expect(app.confirmation).not.toBeNull();
      click(a.target.querySelector('.backdrop'));
      expect(await outside).toBe(false);
      expect(() => key(window, 'Escape')).not.toThrow();
    });

    it('takes Escape before the Activate dialog underneath, which the next Escape closes', async () => {
      const a = await open();
      a.select('Role a');
      a.select('Role b');
      click(button(a.footer()!, 'Activate...'));
      const answer = app.confirm('Sure?');
      flushSync();
      expect(key(window, 'Escape').defaultPrevented).toBe(true);
      expect(await answer).toBe(false);
      expect(a.target.querySelector('[role="alertdialog"]')).toBeNull();
      expect(a.target.querySelector('form.dialog')).not.toBeNull();
      expect(key(window, 'Escape').defaultPrevented).toBe(true);
      expect(a.target.querySelector('form.dialog')).toBeNull();
      expect(text(a.footer()!)).toContain('2 selected');
    });

    it('asks before reactivating an item that needs approval', async () => {
      const bg = fakeBackground({ reactivate: [] });
      const items = [role('a', {}, { approval: true })];
      const a = await open('popup', { snapshot: snapshot(items, [active('entra:a:/')]) });
      click(button(a.target, 'Reactivate'));
      expect(text(a.target.querySelector('[role="alertdialog"]')!)).toContain('Role a needs approval.');
      click(button(a.target.querySelector('[role="alertdialog"]')!, 'Reactivate'));
      await settle();
      expect(bg.requests).toEqual([{ type: 'reactivate', key: 'entra:a:/' }]);
    });
  });

  describe('header', () => {
    it('carries the extension name in every mode, signed in or not', async () => {
      const brand = (a: { target: HTMLElement }) => text(a.target.querySelector('header .brand')!);
      expect(brand(await open('popup'))).toBe('M365 PIM Manager');
      cleanup();
      expect(brand(await open('sidepanel', { account: null, snapshot: null }))).toBe('M365 PIM Manager');
      cleanup();
      expect(brand(await open('tab'))).toBe('M365 PIM Manager');
    });

    it('refreshes on request and shows a spinner until the list is back', async () => {
      let finish!: (value: Snapshot) => void;
      const bg = fakeBackground({ refresh: () => new Promise<Snapshot>((resolve) => (finish = resolve)) });
      const a = await open();
      const bar = () => a.target.querySelector('header .loading');
      expect(bar()?.classList.contains('on')).toBe(false);
      click(a.header('Refresh'));
      await settle();
      expect(bg.requests).toEqual([{ type: 'refresh', force: true }]);
      const refresh = a.header('Refresh')!;
      expect(refresh.disabled).toBe(true);
      expect(refresh.title).toBe('Refreshing...');
      expect(refresh.querySelector('.spinner')?.getAttribute('aria-label')).toBe('Refreshing');
      expect(bar()?.classList.contains('on')).toBe(true);
      finish(snapshot(ITEMS));
      await settle();
      expect(a.header('Refresh')?.disabled).toBe(false);
      expect(a.header('Refresh')?.title).toBe('Refresh');
      expect(a.header('Refresh')?.querySelector('.spinner')).toBeNull();
      expect(bar()?.classList.contains('on')).toBe(false);
    });

    it('runs the loading bar, the banner and the item marks only while a job runs in the background', async () => {
      const job: Job = {
        id: 'job-1',
        label: 'Role a',
        running: true,
        startedAt: new Date().toISOString(),
        total: 1,
        keys: ['entra:a:/'],
        results: [],
      };
      const a = await open('popup', { job, favourites: ['entra:a:/', 'entra:b:/'] });
      const bar = () => a.target.querySelector('header .loading');
      const busy = () =>
        [...a.target.querySelectorAll('main li.item')]
          .filter((r) => r.querySelector('.badge.busy'))
          .map((r) => r.querySelector('.title')?.textContent);
      const banner = () => a.target.querySelector('.job');
      expect(bar()?.classList.contains('on')).toBe(true);
      expect(busy()).toEqual(['Role a']);
      expect(banner()).not.toBeNull();
      await fakeBrowser.storage.local.set({
        job: { ...job, running: false, results: [{ key: 'entra:a:/', name: 'Role a', status: 'activated' }] },
      });
      await settle();
      expect(bar()?.classList.contains('on')).toBe(false);
      expect(busy()).toEqual([]);
      // The result shows as a desktop notification, not in the extension.
      expect(banner()).toBeNull();
    });

    it('shows the buttons that fit each mode', async () => {
      const popup = await open('popup');
      expect(popup.header('Open in side panel')).not.toBeNull();
      expect(popup.header('Open in tab')?.title).toBe('Open in a browser tab');
      cleanup();
      const panel = await open('sidepanel');
      expect(panel.header('Open in side panel')).toBeNull();
      expect(panel.header('Open in tab')).not.toBeNull();
      cleanup();
      const page = await open('tab');
      expect(page.header('Open in side panel')).toBeNull();
      expect(page.header('Open in tab')).toBeNull();
    });

    it('fills the side panel and keeps a readable column in a tab', async () => {
      const shell = (a: { target: HTMLElement }) => a.target.querySelector('.app') as HTMLElement;
      const panel = await open('sidepanel');
      expect(shell(panel).classList.contains('full')).toBe(true);
      expect(shell(panel).classList.contains('tab')).toBe(false);
      cleanup();
      const page = await open('tab');
      expect(shell(page).classList.contains('full')).toBe(true);
      expect(shell(page).classList.contains('tab')).toBe(true);
      expect(shell(page).style.width).toBe('');
      expect(page.target.querySelector('.grip')).toBeNull();
    });

    it('opens the side panel for this window and closes the popup', async () => {
      vi.spyOn(fakeBrowser.windows, 'getCurrent').mockResolvedValue({ id: 7 } as never);
      const a = await open();
      click(a.header('Open in side panel'));
      await settle();
      expect(fakes().openSidePanel).toHaveBeenCalledWith({ windowId: 7 });
      expect(close).toHaveBeenCalledOnce();
    });

    it('keeps the popup open with an error when the side panel does not open', async () => {
      vi.spyOn(fakeBrowser.windows, 'getCurrent').mockResolvedValue({ id: 7 } as never);
      fakes().openSidePanel.mockRejectedValue(new Error('No side panel.'));
      const a = await open();
      click(a.header('Open in side panel'));
      await settle();
      expect(close).not.toHaveBeenCalled();
      expect(app.toast).toEqual({ text: 'No side panel.', error: true });
    });

    it('does nothing for the side panel without a window', async () => {
      vi.spyOn(fakeBrowser.windows, 'getCurrent').mockRejectedValue(new Error('No window.'));
      const a = await open();
      click(a.header('Open in side panel'));
      await settle();
      expect(fakes().openSidePanel).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
    });

    it('opens the manager tab and closes only the popup', async () => {
      const bg = fakeBackground({ openTab: undefined });
      const popup = await open('popup');
      click(popup.header('Open in tab'));
      await settle();
      expect(bg.types()).toEqual(['openTab']);
      expect(close).toHaveBeenCalledOnce();
      cleanup();
      const panel = await open('sidepanel');
      click(panel.header('Open in tab'));
      await settle();
      expect(bg.types()).toEqual(['openTab', 'openTab']);
      expect(close).toHaveBeenCalledOnce();
    });

    it('keeps the popup open with an error when the tab does not open', async () => {
      fakeBackground({ openTab: new Error('Could not open the tab.') });
      const a = await open('popup');
      click(a.header('Open in tab'));
      await settle();
      expect(close).not.toHaveBeenCalled();
      expect(app.toast).toEqual({ text: 'Could not open the tab.', error: true });
    });
  });

  describe('popup size', () => {
    const grip = (target: HTMLElement) => target.querySelector('.grip[role="slider"]') as HTMLElement;
    const shell = (target: HTMLElement) => target.querySelector('.app') as HTMLElement;
    const stored = async () => (await fakeBrowser.storage.local.get('popupSize')).popupSize;

    it('sizes the popup and leaves other modes to fill their window', async () => {
      await fakeBrowser.storage.local.set({ popupSize: { width: 640, height: 480 } });
      const popup = await open('popup');
      expect(shell(popup.target).style.width).toBe('640px');
      expect(shell(popup.target).style.height).toBe('480px');
      expect(grip(popup.target).getAttribute('aria-valuetext')).toBe('640 by 480 pixels');
      cleanup();
      const panel = await open('sidepanel');
      expect(shell(panel.target).style.width).toBe('');
      expect(shell(panel.target).classList.contains('full')).toBe(true);
      expect(grip(panel.target)).toBeNull();
    });

    it('resizes with the arrow keys, wider to the left', async () => {
      const a = await open();
      const g = grip(a.target);
      expect(key(g, 'ArrowLeft').defaultPrevented).toBe(true);
      expect(app.popupSize).toEqual({ width: 580, height: 600 });
      key(g, 'ArrowRight', true);
      expect(app.popupSize).toEqual({ width: 530, height: 600 });
      key(g, 'ArrowUp');
      expect(app.popupSize).toEqual({ width: 530, height: 580 });
      key(g, 'ArrowDown', true);
      expect(app.popupSize).toEqual({ width: 530, height: 600 });
      expect(key(g, 'Enter').defaultPrevented).toBe(false);
      await settle();
      expect(await stored()).toEqual({ width: 530, height: 600 });
    });

    it('resizes by dragging and stores the size on release', async () => {
      const a = await open();
      const g = grip(a.target);
      pointer(g, 'pointermove', { screenX: 0, screenY: 0 });
      expect(app.popupSize).toEqual({ width: 560, height: 600 });
      const down = pointer(g, 'pointerdown', { screenX: 1000, screenY: 500 });
      expect(down.defaultPrevented).toBe(true);
      expect(capture).toHaveBeenCalledOnce();
      pointer(g, 'pointermove', { screenX: 900, screenY: 450 });
      expect(app.popupSize).toEqual({ width: 660, height: 550 });
      await settle();
      expect(await stored()).toBeUndefined();
      pointer(g, 'pointerup', { screenX: 900, screenY: 450 });
      await settle();
      expect(await stored()).toEqual({ width: 660, height: 550 });
      pointer(g, 'pointermove', { screenX: 0, screenY: 0 });
      expect(app.popupSize).toEqual({ width: 660, height: 550 });
    });

    it('ends a drag that the browser cancels', async () => {
      const a = await open();
      const g = grip(a.target);
      pointer(g, 'pointerdown', { screenX: 100, screenY: 100 });
      pointer(g, 'pointermove', { screenX: 60, screenY: 100 });
      pointer(g, 'pointercancel');
      await settle();
      expect(await stored()).toEqual({ width: 600, height: 600 });
      pointer(g, 'pointermove', { screenX: 0, screenY: 100 });
      expect(app.popupSize.width).toBe(600);
    });

    it('ignores other mouse buttons', async () => {
      const a = await open();
      const g = grip(a.target);
      pointer(g, 'pointerdown', { screenX: 100, screenY: 100, button: 2 });
      pointer(g, 'pointermove', { screenX: 0, screenY: 300 });
      expect(app.popupSize).toEqual({ width: 560, height: 600 });
      expect(capture).not.toHaveBeenCalled();
    });

    it('resets the size on double-click', async () => {
      await fakeBrowser.storage.local.set({ popupSize: { width: 400, height: 400 } });
      const a = await open();
      pointer(grip(a.target), 'dblclick');
      await settle();
      expect(app.popupSize).toEqual({ width: 560, height: 600 });
      expect(await stored()).toEqual({ width: 560, height: 600 });
    });
  });
});
