import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { formatClock } from '@/lib/format';
import type { ActivationResult } from '@/lib/model';
import {
  approvedMessage,
  expiryMessage,
  isTestNotification,
  jobNotificationId,
  listNames,
  notify,
  reactivateMessage,
  resultMessage,
  sendTestNotification,
  startMessage,
} from '@/lib/notifications';
import { fakes } from './helpers/fake-apis';

afterEach(() => {
  vi.restoreAllMocks();
});

const now = new Date(2026, 10, 18, 9, 0).getTime();
const end = new Date(now + 8 * 3_600_000).toISOString();
const clock = formatClock(end, now);

const result = (name: string, status: ActivationResult['status'], extra: Partial<ActivationResult> = {}): ActivationResult => ({
  key: `key-${name}`,
  name,
  status,
  ...extra,
});

describe('notify', () => {
  it('creates a basic notification with the extension icon', async () => {
    expect(await notify('job|1', 'Title', 'Body')).toBe(true);
    expect(fakeBrowser.notifications.getAllCreateOptions()['job|1']).toEqual({
      type: 'basic',
      iconUrl: 'chrome-extension://test-extension-id/icon/128.png',
      title: 'Title',
      message: 'Body',
      priority: 1,
    });
  });

  it('adds buttons and silent only when asked', async () => {
    await notify('a', 'T', 'M', { buttons: [{ title: 'Reactivate' }], silent: true });
    await notify('b', 'T', 'M', { buttons: [], silent: false });
    const all = fakeBrowser.notifications.getAllCreateOptions();
    expect(all.a).toMatchObject({ buttons: [{ title: 'Reactivate' }], silent: true });
    expect(all.b).not.toHaveProperty('buttons');
    expect(all.b).not.toHaveProperty('silent');
  });

  it('replaces a notification with the same id', async () => {
    await notify('job|1', 'Activate', 'Requesting activation...', { silent: true });
    await notify('job|1', 'Activate', 'Active.');
    const all = fakeBrowser.notifications.getAllCreateOptions();
    expect(Object.keys(all)).toEqual(['job|1']);
    expect(all['job|1'].message).toBe('Active.');
    expect(all['job|1']).not.toHaveProperty('silent');
  });

  it('returns false instead of throwing when the browser refuses', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(fakeBrowser.notifications, 'create').mockRejectedValueOnce(new Error('blocked'));
    expect(await notify('x', 'T', 'M')).toBe(false);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('sendTestNotification', () => {
  it('shows the test notification', async () => {
    await sendTestNotification(1000);
    expect(fakeBrowser.notifications.getAllCreateOptions()['test|1000']).toMatchObject({
      title: 'M365 PIM Manager',
      message: expect.stringContaining('Notifications work.'),
    });
  });

  it('uses a new id every time, so the browser shows it again instead of updating the old one', async () => {
    const create = vi.spyOn(fakeBrowser.notifications, 'create');
    await sendTestNotification(1000);
    await sendTestNotification(2000);
    expect(create.mock.calls.map((call) => call[0])).toEqual(['test|1000', 'test|2000']);
  });

  it('clears earlier test notifications but leaves the others alone', async () => {
    await notify('job|1', 'Activate', 'Active.');
    await sendTestNotification(1000);
    await sendTestNotification(2000);
    expect(Object.keys(fakeBrowser.notifications.getAllCreateOptions()).sort()).toEqual(['job|1', 'test|2000']);
  });

  it('still shows it when the open notifications cannot be listed or cleared', async () => {
    await sendTestNotification(1000);
    vi.spyOn(fakeBrowser.notifications, 'clear').mockRejectedValueOnce(new Error('gone'));
    await sendTestNotification(2000);
    vi.spyOn(fakeBrowser.notifications, 'getAll').mockRejectedValueOnce(new Error('unsupported'));
    await sendTestNotification(3000);
    expect(fakeBrowser.notifications.getAllCreateOptions()).toHaveProperty(['test|3000']);
  });

  it('defaults the id to the current time', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(4242);
    await sendTestNotification();
    expect(fakeBrowser.notifications.getAllCreateOptions()).toHaveProperty(['test|4242']);
  });

  it('explains when notifications are blocked', async () => {
    fakes().getPermissionLevel.mockResolvedValueOnce('denied');
    await expect(sendTestNotification()).rejects.toThrow('Notifications are blocked for this extension');
    expect(fakeBrowser.notifications.getAllCreateOptions()).toEqual({});
  });

  it('still tries when the permission level cannot be read', async () => {
    fakes().getPermissionLevel.mockRejectedValueOnce(new Error('unsupported'));
    await sendTestNotification(1000);
    expect(fakeBrowser.notifications.getAllCreateOptions()).toHaveProperty(['test|1000']);
  });

  it('fails when the browser does not show it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(fakeBrowser.notifications, 'create').mockRejectedValueOnce(new Error('nope'));
    await expect(sendTestNotification()).rejects.toThrow('The browser did not show the notification.');
    warn.mockRestore();
  });

  it('recognises test notification ids', () => {
    expect(isTestNotification('test|1000')).toBe(true);
    for (const id of ['job|1', 'expiry|entra:r1:/', 'approved|test|1', 'slot|1', 'tests']) expect(isTestNotification(id)).toBe(false);
  });
});

describe('notification texts', () => {
  it('builds job notification ids', () => {
    expect(jobNotificationId('abc')).toBe('job|abc');
  });

  it('lists names', () => {
    expect(listNames([])).toBe('');
    expect(listNames(['A'])).toBe('A');
    expect(listNames(['A', 'B'])).toBe('A and B');
    expect(listNames(['A', 'B', 'C'])).toBe('A, B and C');
    expect(listNames(['A', 'B', 'C', 'D', 'E'])).toBe('A, B, C and 2 more');
    expect(listNames(['A', 'B', 'C'], 2)).toBe('A, B and 1 more');
  });

  it('names what is being requested unless the title already does', () => {
    expect(startMessage('Global Administrator', ['Global Administrator'], false)).toBe('Requesting activation...');
    expect(startMessage('Daily', [], false)).toBe('Requesting activation...');
    expect(startMessage('Daily', ['A', 'B'], false)).toBe('Requesting activation of A and B...');
    expect(startMessage('Daily', ['A'], false)).toBe('Requesting activation of A...');
  });

  it('warns that a sign-in window may open', () => {
    expect(startMessage('A', ['A'], true)).toBe('Requesting activation... A sign-in window may open first.');
    expect(reactivateMessage(false)).toBe('Ending the current activation to start a new one...');
    expect(reactivateMessage(true)).toBe('Ending the current activation to start a new one... A sign-in window may open first.');
  });

  describe('resultMessage for one item', () => {
    const one = (r: ActivationResult) => resultMessage({ label: r.name, results: [r] }, now);

    it('says how long and until when it is active', () => {
      expect(one(result('A', 'activated', { durationMinutes: 480, endDateTime: end }))).toBe(`Active for 8h, until ${clock}.`);
      expect(one(result('A', 'activated', { durationMinutes: 90 }))).toBe('Active for 1h 30m.');
      expect(one(result('A', 'activated', { endDateTime: end }))).toBe(`Active until ${clock}.`);
      expect(one(result('A', 'activated'))).toBe('Active.');
    });

    it('covers the other outcomes', () => {
      expect(one(result('A', 'pending'))).toBe('Waiting for approval.');
      expect(one(result('A', 'skipped'))).toBe('Already active.');
      expect(one(result('A', 'failed', { message: 'Denied.' }))).toBe('Failed: Denied.');
      expect(one(result('A', 'failed'))).toBe('Failed: unknown error');
    });

    it('names the item when the job has another label', () => {
      const job = { label: 'Daily preset', results: [result('Role A', 'activated', { durationMinutes: 60, endDateTime: end })] };
      expect(resultMessage(job, now)).toBe(`Role A: active for 1h, until ${clock}`);
      expect(resultMessage({ label: 'Daily', results: [result('Role A', 'failed')] }, now)).toBe('Role A: failed. Unknown error.');
      expect(resultMessage({ label: 'Daily', results: [result('Role A', 'activated')] }, now)).toBe('Role A: active');
    });
  });

  it('says when there was nothing to activate', () => {
    expect(resultMessage({ label: 'Daily', results: [] }, now)).toBe('Nothing to activate.');
  });

  it('counts outcomes and lists problems first for several items', () => {
    const message = resultMessage(
      {
        label: '4 items',
        results: [
          result('A', 'activated', { durationMinutes: 60 }),
          result('B', 'skipped'),
          result('C', 'failed', { message: 'Ticket required.' }),
          result('D', 'pending'),
        ],
      },
      now,
    );
    expect(message.split('\n')).toEqual([
      '1 activated, 1 waiting for approval, 1 already active, 1 failed.',
      'C: failed. Ticket required.',
      'D: waiting for approval',
      'A: active for 1h',
      'and 1 more',
    ]);
  });

  it('counts several of the same outcome', () => {
    const message = resultMessage({ label: '2 items', results: [result('A', 'activated'), result('B', 'activated')] }, now);
    expect(message).toBe('2 activated.\nA: active\nB: active');
  });

  it('explains the expiry reminder', () => {
    const soon = new Date(now + 10 * 60_000).toISOString();
    expect(expiryMessage('Role A', soon, now)).toBe(`Role A ends in 10m, at ${formatClock(soon, now)}.`);
    expect(expiryMessage('Role A', null, now)).toBe('Role A expires soon.');
    expect(expiryMessage('Role A', new Date(now - 60_000).toISOString(), now)).toContain('ends in 0m');
  });

  it('explains an approved request', () => {
    expect(approvedMessage('Role A', end, now)).toBe(`Role A is now active, until ${clock}.`);
    expect(approvedMessage('Role A', undefined, now)).toBe('Role A is now active.');
  });
});
