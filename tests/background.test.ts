import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import background from '@/entrypoints/background';
import type { ActivationInput, ActivationResult } from '@/lib/model';
import { DEFAULT_SETTINGS } from '@/lib/settings';
import { fakes } from './helpers/fake-apis';
import { ACCOUNT, role, snapshot } from './helpers/items';

// The background only routes events, so the work it routes to is faked. Notifications run for real.
const service = vi.hoisted(() => ({
  activateMany: vi.fn(),
  buildInputs: vi.fn(),
  cancelRequest: vi.fn(),
  clearActivityAlarms: vi.fn(),
  deactivate: vi.fn(),
  notifyExpiry: vi.fn(),
  refresh: vi.fn(),
  reactivate: vi.fn(),
  rescheduleAlarms: vi.fn(),
  runPreset: vi.fn(),
  runPresetSlot: vi.fn(),
  settleInterruptedJob: vi.fn(),
}));
const auth = vi.hoisted(() => ({ getToken: vi.fn(), signIn: vi.fn(), signOut: vi.fn() }));
const managerTab = vi.hoisted(() => ({ openManagerTab: vi.fn() }));

// A vi.fn handles the promises it returns itself, which would hide a listener that forgets to
// catch a failure. Handing out a fresh promise keeps that visible as an unhandled rejection,
// which fails the run.
const unhandledVisible = vi.hoisted(
  () => (fns: Record<string, (...args: never[]) => unknown>) =>
    Object.fromEntries(
      Object.entries(fns).map(([name, fn]) => [
        name,
        (...args: never[]) => {
          const result = fn(...args);
          return new Promise((resolve, reject) => {
            Promise.resolve(result).then(resolve, reject);
          });
        },
      ]),
    ),
);

vi.mock('@/lib/service', () => unhandledVisible(service));
vi.mock('@/lib/auth/tokens', () => unhandledVisible(auth));
vi.mock('@/lib/manager-tab', () => unhandledVisible(managerTab));

const SNAPSHOT = snapshot([role('r1')]);
const RESULTS: ActivationResult[] = [{ key: 'entra:r1:/', name: 'Role r1', status: 'activated', durationMinutes: 60 }];
const INPUTS: ActivationInput[] = [{ key: 'entra:r1:/', justification: 'Routine work', durationMinutes: 60 }];

beforeEach(() => {
  for (const fn of [...Object.values(service), ...Object.values(auth), ...Object.values(managerTab)]) {
    fn.mockReset();
    fn.mockResolvedValue(undefined);
  }
  service.refresh.mockResolvedValue(SNAPSHOT);
  service.activateMany.mockResolvedValue(RESULTS);
  service.buildInputs.mockResolvedValue(INPUTS);
  service.reactivate.mockResolvedValue(RESULTS);
  service.runPreset.mockResolvedValue(RESULTS);
  auth.signIn.mockResolvedValue(ACCOUNT);
  auth.getToken.mockResolvedValue('token');
  background.main();
});

afterEach(() => {
  vi.restoreAllMocks();
});

type Sender = { id?: string; url?: string; tab?: { id: number } };

/** The popup as the background sees it: a page of this extension. */
const popup = (): Sender => ({ id: fakeBrowser.runtime.id, url: fakeBrowser.runtime.getURL('/popup.html') });

/**
 * Sends a message the way a page of the extension does and returns the background's answer. The
 * fake sendMessage leaves the sender empty, so this triggers the listener with a real one.
 */
async function send(message: unknown, sender: Sender = popup()): Promise<unknown> {
  let respond: (value: unknown) => void = () => undefined;
  const answer = new Promise((resolve) => (respond = resolve));
  // A listener returns true when it will answer later.
  const handled: unknown[] = await fakeBrowser.runtime.onMessage.trigger(message, sender as never, respond);
  return handled.some((r) => r === true) ? answer : undefined;
}

/** Lets the work a listener started without waiting for it run to the end. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('messages', () => {
  it('refreshes and answers with the snapshot', async () => {
    expect(await send({ type: 'refresh', force: true })).toEqual({ ok: true, value: SNAPSHOT });
    expect(service.refresh).toHaveBeenCalledWith(true);
    await send({ type: 'refresh' });
    expect(service.refresh).toHaveBeenLastCalledWith(undefined);
  });

  it('answers with the error message when the work fails', async () => {
    service.deactivate.mockRejectedValueOnce(new Error('PIM only allows deactivation 5 minutes after activation.'));
    expect(await send({ type: 'deactivate', key: 'entra:r1:/' })).toEqual({
      ok: false,
      error: 'PIM only allows deactivation 5 minutes after activation.',
    });
    service.cancelRequest.mockRejectedValueOnce('offline');
    expect(await send({ type: 'cancel', key: 'entra:r1:/' })).toEqual({ ok: false, error: 'offline' });
  });

  it('signs in, loads the items and answers with the account even when loading fails', async () => {
    service.refresh.mockRejectedValueOnce(new Error('offline'));
    expect(await send({ type: 'signIn' })).toEqual({ ok: true, value: ACCOUNT });
    expect(service.refresh).toHaveBeenCalledWith(true);
    expect(auth.signIn.mock.invocationCallOrder[0]).toBeLessThan(service.refresh.mock.invocationCallOrder[0]);
  });

  it('does not load anything when the sign-in fails', async () => {
    auth.signIn.mockRejectedValueOnce(new Error('Sign-in was cancelled.'));
    expect(await send({ type: 'signIn' })).toEqual({ ok: false, error: 'Sign-in was cancelled.' });
    expect(service.refresh).not.toHaveBeenCalled();
  });

  it('signs out and removes the reminders', async () => {
    expect(await send({ type: 'signOut' })).toEqual({ ok: true, value: undefined });
    expect(auth.signOut.mock.invocationCallOrder[0]).toBeLessThan(service.clearActivityAlarms.mock.invocationCallOrder[0]);
  });

  it('activates the inputs it was sent', async () => {
    expect(await send({ type: 'activate', inputs: INPUTS, label: 'Morning' })).toEqual({ ok: true, value: RESULTS });
    expect(service.activateMany).toHaveBeenCalledWith(INPUTS, 'Morning');
    expect(service.buildInputs).not.toHaveBeenCalled();
  });

  it('builds the inputs from the defaults for a quick activation', async () => {
    expect(await send({ type: 'quickActivate', keys: ['entra:r1:/', 'group:g1:member'], label: 'Role r1' })).toEqual({ ok: true, value: RESULTS });
    expect(service.buildInputs).toHaveBeenCalledWith(['entra:r1:/', 'group:g1:member']);
    expect(service.activateMany).toHaveBeenCalledWith(INPUTS, 'Role r1');
  });

  it('passes the key or id to the matching action', async () => {
    const cases: [object, ReturnType<typeof vi.fn>, unknown][] = [
      [{ type: 'deactivate', key: 'entra:r1:/' }, service.deactivate, 'entra:r1:/'],
      [{ type: 'cancel', key: 'group:g1:member' }, service.cancelRequest, 'group:g1:member'],
      [{ type: 'reactivate', key: 'entra:r2:/' }, service.reactivate, 'entra:r2:/'],
      [{ type: 'runPreset', id: 'p1' }, service.runPreset, 'p1'],
    ];
    for (const [message, fn, arg] of cases) {
      expect((await send(message)) as { ok: boolean }).toMatchObject({ ok: true });
      expect(fn).toHaveBeenCalledWith(arg);
    }
  });

  it('reports whether a silent token refresh works', async () => {
    expect(await send({ type: 'diagnose' })).toEqual({ ok: true, value: { graph: 'Token refresh works.' } });
    expect(auth.getToken).toHaveBeenCalledWith({ interactive: false, forceRefresh: true });

    const expired = new Error('Sign-in is needed.');
    expired.name = 'InteractionRequiredError';
    auth.getToken.mockRejectedValueOnce(expired);
    expect(await send({ type: 'diagnose' })).toEqual({ ok: true, value: { graph: 'InteractionRequiredError: Sign-in is needed.' } });

    auth.getToken.mockRejectedValueOnce('no network');
    expect(await send({ type: 'diagnose' })).toEqual({ ok: true, value: { graph: 'no network' } });
  });

  it('opens the manager tab', async () => {
    expect(await send({ type: 'openTab' })).toEqual({ ok: true, value: undefined });
    expect(managerTab.openManagerTab).toHaveBeenCalledTimes(1);
  });

  it('shows a test notification, or explains why it cannot', async () => {
    expect(await send({ type: 'testNotification' })).toEqual({ ok: true, value: undefined });
    const ids = Object.keys(fakeBrowser.notifications.getAllCreateOptions());
    expect(ids).toEqual([expect.stringMatching(/^test\|\d+$/)]);
    expect(fakeBrowser.notifications.getAllCreateOptions()[ids[0]]).toMatchObject({ title: 'M365 PIM Manager' });

    fakes().getPermissionLevel.mockResolvedValueOnce('denied');
    expect(await send({ type: 'testNotification' })).toEqual({
      ok: false,
      error: 'Notifications are blocked for this extension. Allow them in the browser settings and try again.',
    });
  });

  it('rejects requests it does not know', async () => {
    expect(await send({ type: 'explode' })).toEqual({ ok: false, error: 'Unknown request: explode' });
  });

  it('leaves messages that are not requests unanswered', async () => {
    for (const message of ['ping', null, 42, { kind: 'refresh' }]) expect(await send(message)).toBeUndefined();
    expect(service.refresh).not.toHaveBeenCalled();
  });

  it('answers the side panel and the manager tab like the popup', async () => {
    for (const page of ['/sidepanel.html', '/manager.html?view=active']) {
      const sender = { id: fakeBrowser.runtime.id, url: fakeBrowser.runtime.getURL(page), tab: { id: 7 } };
      expect(await send({ type: 'refresh' }, sender)).toEqual({ ok: true, value: SNAPSHOT });
    }
    expect(service.refresh).toHaveBeenCalledTimes(2);
  });

  it('ignores requests from anything but its own pages', async () => {
    const own = fakeBrowser.runtime.id;
    const strangers: Sender[] = [
      {},
      { id: own },
      { id: 'another-extension', url: 'chrome-extension://another-extension/popup.html' },
      { id: 'another-extension', url: fakeBrowser.runtime.getURL('/popup.html') },
      { id: own, url: 'https://evil.example/', tab: { id: 3 } },
      { id: own, url: `https://evil.example/?${fakeBrowser.runtime.getURL('/')}` },
      { id: own, url: `chrome-extension://${own}.evil.example/popup.html` },
    ];
    const requests = [{ type: 'activate', inputs: INPUTS }, { type: 'signOut' }, { type: 'refresh', force: true }, { type: 'openTab' }];
    for (const sender of strangers) {
      for (const request of requests) expect(await send(request, sender)).toBeUndefined();
    }
    await settle();
    expect(service.activateMany).not.toHaveBeenCalled();
    expect(service.refresh).not.toHaveBeenCalled();
    expect(auth.signOut).not.toHaveBeenCalled();
    expect(managerTab.openManagerTab).not.toHaveBeenCalled();
  });
});

describe('keyboard shortcuts', () => {
  it('runs the preset assigned to the slot', async () => {
    await fakes().onCommand.trigger('preset-3');
    await fakes().onCommand.trigger('preset-10');
    expect(service.runPresetSlot.mock.calls).toEqual([[3], [10]]);
  });

  it('ignores other commands', async () => {
    for (const command of ['_execute_action', 'preset-', 'preset-x', 'open-preset-1', 'preset-1a']) await fakes().onCommand.trigger(command);
    expect(service.runPresetSlot).not.toHaveBeenCalled();
  });

  it('shows a notice when the preset fails', async () => {
    service.runPresetSlot.mockRejectedValueOnce(new Error('Sign in to M365 PIM Manager first.'));
    await fakes().onCommand.trigger('preset-2');
    await vi.waitFor(() =>
      expect(fakeBrowser.notifications.getAllCreateOptions()['slot|2']).toMatchObject({
        title: 'Preset failed',
        message: 'Sign in to M365 PIM Manager first.',
      }),
    );
  });
});

describe('alarms', () => {
  const ring = (name: string) => fakeBrowser.alarms.onAlarm.trigger({ name, scheduledTime: Date.now(), persistAcrossSessions: false });

  it('refreshes on the poll and refresh alarms and ignores a failure', async () => {
    service.refresh.mockRejectedValue(new Error('offline'));
    await ring('poll');
    await ring('refresh');
    await settle();
    expect(service.refresh.mock.calls).toEqual([[], []]);
  });

  it('shows the reminder for the item the expiry alarm names', async () => {
    service.notifyExpiry.mockRejectedValueOnce(new Error('storage failed'));
    await ring('expiry|entra:abc:/administrativeUnits/au-1');
    await ring('expiry|group:g1:owner');
    await settle();
    expect(service.notifyExpiry.mock.calls).toEqual([['entra:abc:/administrativeUnits/au-1'], ['group:g1:owner']]);
  });

  it('ignores alarms it does not know', async () => {
    await ring('something');
    await ring('expiry');
    expect(service.refresh).not.toHaveBeenCalled();
    expect(service.notifyExpiry).not.toHaveBeenCalled();
  });
});

describe('notification clicks', () => {
  it('closes the notification and opens the manager tab', async () => {
    const clear = vi.spyOn(fakeBrowser.notifications, 'clear');
    managerTab.openManagerTab.mockRejectedValueOnce(new Error('No tab'));
    await fakeBrowser.notifications.onClicked.trigger('job|1');
    await settle();
    expect(clear).toHaveBeenCalledWith('job|1');
    expect(managerTab.openManagerTab).toHaveBeenCalledTimes(1);
  });

  it('only closes the test notification', async () => {
    const clear = vi.spyOn(fakeBrowser.notifications, 'clear');
    await fakeBrowser.notifications.onClicked.trigger('test|1000');
    expect(clear).toHaveBeenCalledWith('test|1000');
    expect(managerTab.openManagerTab).not.toHaveBeenCalled();
  });

  it('reactivates from the reminder and only closes it on Dismiss', async () => {
    const clear = vi.spyOn(fakeBrowser.notifications, 'clear');
    service.reactivate.mockRejectedValueOnce(new Error('Too soon.'));
    await fakeBrowser.notifications.onButtonClicked.trigger('expiry|entra:r1:/', 0);
    await fakeBrowser.notifications.onButtonClicked.trigger('expiry|entra:r2:/', 1);
    await fakeBrowser.notifications.onButtonClicked.trigger('job|1', 0);
    await settle();
    expect(service.reactivate.mock.calls).toEqual([['entra:r1:/']]);
    expect(clear.mock.calls).toEqual([['expiry|entra:r1:/'], ['expiry|entra:r2:/'], ['job|1']]);
  });
});

describe('other events', () => {
  it('reschedules the reminders when the synced settings change', async () => {
    service.rescheduleAlarms.mockRejectedValueOnce(new Error('storage failed'));
    await fakeBrowser.storage.sync.set({ settings: { ...DEFAULT_SETTINGS, notifyBeforeMinutes: 5 } });
    await fakeBrowser.storage.sync.set({ favourites: ['entra:r1:/'] });
    await fakeBrowser.storage.local.set({ settings: DEFAULT_SETTINGS });
    await settle();
    expect(service.rescheduleAlarms).toHaveBeenCalledTimes(1);
  });

  it('drops the window size older versions remembered, once it updates', async () => {
    const bounds = { width: 600, height: 820 };
    await fakeBrowser.storage.local.set({ windowBounds: bounds, account: ACCOUNT });
    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'install' } as never);
    await settle();
    expect(await fakeBrowser.storage.local.get(['windowBounds', 'account'])).toEqual({ windowBounds: bounds, account: ACCOUNT });
    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'update' } as never);
    await settle();
    expect(await fakeBrowser.storage.local.get(['windowBounds', 'account'])).toEqual({ account: ACCOUNT });
  });

  it('closes a job the previous service worker left running, and ignores a failure', async () => {
    expect(service.settleInterruptedJob).toHaveBeenCalledOnce();
    service.settleInterruptedJob.mockRejectedValueOnce(new Error('storage failed'));
    background.main();
    await settle();
    expect(service.settleInterruptedJob).toHaveBeenCalledTimes(2);
  });

  it('schedules a refresh every 15 minutes on install and on browser start', async () => {
    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'install' } as never);
    expect(await fakeBrowser.alarms.get('refresh')).toMatchObject({ periodInMinutes: 15 });

    await fakeBrowser.alarms.clearAll();
    await fakeBrowser.runtime.onStartup.trigger();
    expect(await fakeBrowser.alarms.get('refresh')).toMatchObject({ periodInMinutes: 15 });

    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'update' } as never);
    expect((await fakeBrowser.alarms.getAll()).filter((a) => a.name === 'refresh')).toHaveLength(1);
  });
});
