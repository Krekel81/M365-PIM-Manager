import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { ApiError } from '@/lib/api/http';
import { authContextClaims, InteractionRequiredError, mfaClaims } from '@/lib/auth/tokens';
import {
  DEFAULT_REQUIREMENTS,
  type ActivationInput,
  type ActiveEntry,
  type EligibleItem,
  type Job,
  type Preset,
  type Requirements,
} from '@/lib/model';
import { approvedMessage, expiryMessage, reactivateMessage, resultMessage, startMessage } from '@/lib/notifications';
import { DEFAULT_SETTINGS, type Settings } from '@/lib/settings';
import {
  activateMany,
  buildInputs,
  cancelRequest,
  clearActivityAlarms,
  deactivate,
  getSnapshot,
  notifyExpiry,
  reactivate,
  refresh,
  rescheduleAlarms,
  runPreset,
  runPresetSlot,
  settleInterruptedJob,
} from '@/lib/service';
import { ACCOUNT, active, group, pending, role, snapshot } from './helpers/items';

// Only Microsoft Graph and token acquisition are faked. Storage, alarms, notifications, policy
// parsing and templates run for real against the fake browser.
const graph = vi.hoisted(() => ({
  loadEntra: vi.fn(),
  loadGroups: vi.fn(),
  loadEntraPolicies: vi.fn(),
  loadGroupPolicies: vi.fn(),
  activateGraph: vi.fn(),
  deactivateGraph: vi.fn(),
  findActivation: vi.fn(),
  cancelGraphRequest: vi.fn(),
}));
const auth = vi.hoisted(() => ({ getToken: vi.fn(), cachedClaims: vi.fn() }));

vi.mock('@/lib/api/graph', () => graph);
vi.mock('@/lib/auth/tokens', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/tokens')>()),
  getToken: auth.getToken,
  cachedClaims: auth.cachedClaims,
}));

beforeEach(() => {
  for (const fn of [...Object.values(graph), ...Object.values(auth)]) fn.mockReset();
  graph.loadEntra.mockResolvedValue({ items: [], active: [] });
  graph.loadGroups.mockResolvedValue({ items: [], active: [] });
  graph.loadEntraPolicies.mockResolvedValue(new Map());
  graph.loadGroupPolicies.mockResolvedValue(new Map());
  graph.activateGraph.mockResolvedValue({ id: 'request-1', status: 'Provisioned' });
  graph.deactivateGraph.mockResolvedValue(undefined);
  graph.findActivation.mockResolvedValue(null);
  graph.cancelGraphRequest.mockResolvedValue(undefined);
  auth.getToken.mockResolvedValue('token');
  auth.cachedClaims.mockResolvedValue(null);
});

afterEach(() => {
  vi.restoreAllMocks();
});

interface World {
  items?: EligibleItem[];
  active?: ActiveEntry[];
  settings?: Partial<Settings>;
  signedIn?: boolean;
  /** Store a snapshot, as an earlier refresh would have. */
  stored?: boolean;
}

/** Sets what Graph returns, the signed-in account, the stored snapshot and the settings. */
async function setup({ items = [], active: entries = [], settings, signedIn = true, stored = true }: World = {}): Promise<void> {
  const source = (kind: EligibleItem['kind']) => {
    const own = items.filter((i) => i.kind === kind);
    const keys = new Set(own.map((i) => i.key));
    return structuredClone({ items: own, active: entries.filter((a) => keys.has(a.key)) });
  };
  graph.loadEntra.mockImplementation(async () => source('entra'));
  graph.loadGroups.mockImplementation(async () => source('group'));
  if (signedIn) await fakeBrowser.storage.local.set({ account: ACCOUNT });
  if (stored) await fakeBrowser.storage.local.set({ snapshot: snapshot(items, entries) });
  if (settings) await fakeBrowser.storage.sync.set({ settings: { ...DEFAULT_SETTINGS, ...settings } });
}

function input(item: EligibleItem, overrides: Partial<ActivationInput> = {}): ActivationInput {
  return { key: item.key, justification: 'Routine work', durationMinutes: 60, ...overrides };
}

async function local<T>(key: string): Promise<T> {
  return (await fakeBrowser.storage.local.get(key))[key] as T;
}

const storedJob = () => local<Job>('job');

async function learned(key: string): Promise<Requirements | undefined> {
  return (await local<{ map: Record<string, Requirements> } | undefined>('requirements'))?.map[key];
}

interface Notice {
  id: string;
  title?: string;
  message?: string;
  silent?: boolean;
  buttons?: { title: string }[];
}

/** Records every notification in the order it was shown, including the ones replaced since. */
function watchNotices() {
  const spy = vi.spyOn(fakeBrowser.notifications, 'create');
  const list = (): Notice[] =>
    spy.mock.calls.map((call) => {
      const [id, options] = call as unknown as [string, Omit<Notice, 'id'>];
      return { id, ...options };
    });
  return { spy, list };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const rejection = (code: string, message: string, authenticate: string | null = null) => new ApiError(400, code, message, authenticate);
const policyFailed = (rule: string) => rejection('RoleAssignmentRequestPolicyValidationFailed', `The following policy rules failed: ["${rule}"]`);

describe('refresh', () => {
  it('loads both sources, applies the policies and stores the snapshot', async () => {
    const admin = role('ABC', { rank: 90 });
    const reader = role('DEF', { rank: 20 });
    const team = group('g1');
    const entraPolicy: Requirements = { ...DEFAULT_REQUIREMENTS, source: 'policy', mfa: true, maxDurationMinutes: 120 };
    const groupPolicy: Requirements = { ...DEFAULT_REQUIREMENTS, source: 'policy', approval: true };
    graph.loadEntra.mockResolvedValue({ items: [reader, admin], active: [active(admin.key)] });
    graph.loadGroups.mockResolvedValue({ items: [team], active: [] });
    graph.loadEntraPolicies.mockResolvedValue(new Map([['abc', entraPolicy]]));
    graph.loadGroupPolicies.mockResolvedValue(new Map([[team.key, groupPolicy]]));

    const result = await refresh();

    expect(result.items.map((i) => i.key)).toEqual([admin.key, reader.key, team.key]);
    expect(result.items[0].requirements).toEqual(entraPolicy);
    expect(result.items[1].requirements).toEqual(reader.requirements);
    expect(result.items[2].requirements).toEqual(groupPolicy);
    expect(result).toMatchObject({ errors: {}, needsSignIn: false, active: [{ key: admin.key, state: 'active' }] });
    expect(graph.loadGroupPolicies).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ key: team.key })]));
    expect(await getSnapshot()).toEqual(result);
    expect(await local('requirements')).toMatchObject({ map: { [admin.key]: entraPolicy, [team.key]: groupPolicy } });
  });

  it('shares a running refresh and runs a forced one again after it', async () => {
    const gate = deferred<void>();
    graph.loadEntra.mockImplementationOnce(async () => {
      await gate.promise;
      return { items: [], active: [] };
    });
    const first = refresh();
    const second = refresh();
    const forced = refresh(true);
    expect(second).toBe(first);
    expect(forced).not.toBe(first);
    gate.resolve();
    await first;
    await forced;
    expect(graph.loadEntra).toHaveBeenCalledTimes(2);
    expect(graph.loadEntraPolicies).toHaveBeenCalledTimes(2);
  });

  it('lets every call share a forced refresh that is running', async () => {
    const forced = refresh(true);
    expect(refresh(true)).toBe(forced);
    expect(refresh()).toBe(forced);
    await forced;
    expect(graph.loadEntra).toHaveBeenCalledTimes(1);
  });

  it('keeps the previous items of a source that failed to load', async () => {
    const kept = role('r1');
    const replaced = group('old');
    const fresh = group('g1');
    await fakeBrowser.storage.local.set({ snapshot: snapshot([kept, replaced], [active(kept.key), active(replaced.key)]) });
    graph.loadEntra.mockRejectedValue(new ApiError(503, 'ServiceUnavailable', 'Try again later.'));
    graph.loadGroups.mockResolvedValue({ items: [fresh], active: [] });

    const result = await refresh();

    expect(result.items.map((i) => i.key)).toEqual([kept.key, fresh.key]);
    expect(result.active.map((a) => a.key)).toEqual([kept.key]);
    expect(result.errors).toEqual({ entra: 'Try again later.' });
    expect(result.needsSignIn).toBe(false);
  });

  it('asks to sign in again instead of showing an error when the session expired', async () => {
    graph.loadEntra.mockRejectedValue(new InteractionRequiredError());
    graph.loadGroups.mockRejectedValue(new InteractionRequiredError());
    expect(await refresh()).toMatchObject({ needsSignIn: true, errors: {}, items: [], active: [] });
  });

  it('explains a denied request and shows other errors as they are', async () => {
    graph.loadEntra.mockRejectedValue('offline');
    graph.loadGroups.mockRejectedValue(new ApiError(403, 'Authorization_RequestDenied', 'Insufficient privileges to complete the operation.'));
    expect((await refresh()).errors).toEqual({
      entra: 'offline',
      group: 'Access denied. Admin consent for the PIM permissions may be missing.',
    });
  });

  it('reloads policies at most once an hour unless forced', async () => {
    await refresh();
    await refresh();
    expect(graph.loadEntraPolicies).toHaveBeenCalledTimes(1);
    await refresh(true);
    expect(graph.loadEntraPolicies).toHaveBeenCalledTimes(2);
    const cache = await local<{ at: number }>('requirements');
    await fakeBrowser.storage.local.set({ requirements: { ...cache, at: Date.now() - 61 * 60_000 } });
    await refresh();
    expect(graph.loadEntraPolicies).toHaveBeenCalledTimes(3);
    expect(graph.loadGroupPolicies).toHaveBeenCalledTimes(3);
  });

  it('applies cached requirements between policy loads and when a policy fails to load', async () => {
    const item = role('r1', {}, { source: 'default' });
    const known: Requirements = { ...DEFAULT_REQUIREMENTS, source: 'learned', ticket: true };
    graph.loadEntra.mockImplementation(async () => ({ items: [structuredClone(item)], active: [] }));
    await fakeBrowser.storage.local.set({ requirements: { at: Date.now(), map: { [item.key]: known } } });

    expect((await refresh()).items[0].requirements).toEqual(known);
    expect(graph.loadEntraPolicies).not.toHaveBeenCalled();

    graph.loadEntraPolicies.mockRejectedValue(new Error('Policy read failed'));
    expect((await refresh(true)).items[0].requirements).toEqual(known);
  });

  it('notifies once when a request that waited for approval became active', async () => {
    const approved = role('r1');
    const waiting = role('r2');
    const permanent = role('r3');
    const other = role('r4');
    const end = new Date(Date.now() + 2 * 3_600_000).toISOString();
    await fakeBrowser.storage.local.set({
      snapshot: snapshot(
        [approved, waiting, permanent, other],
        [pending(approved.key), pending(waiting.key), pending(permanent.key), active(other.key)],
      ),
    });
    graph.loadEntra.mockResolvedValue({
      items: [approved, waiting, permanent, other],
      active: [
        active(approved.key, { endDateTime: end }),
        active(approved.key, { endDateTime: end }),
        // A second request for the same item still waits.
        active(waiting.key),
        pending(waiting.key, 'second-request'),
        active(permanent.key, { permanent: true, endDateTime: null }),
        active(other.key),
      ],
    });
    const { list } = watchNotices();

    await refresh();

    expect(list()).toEqual([
      expect.objectContaining({ id: `approved|${approved.key}`, title: 'Request approved', message: approvedMessage(approved.name, end) }),
    ]);
  });

  it('does not notify about approvals on the first load', async () => {
    const item = role('r1');
    graph.loadEntra.mockResolvedValue({ items: [item], active: [active(item.key)] });
    const { list } = watchNotices();
    await refresh();
    expect(list()).toEqual([]);
  });

  it('schedules a reminder before each activation ends and removes old reminders', async () => {
    const later = role('r1');
    const permanent = role('r2');
    const almostOver = role('r3');
    const end = Date.now() + 3 * 3_600_000;
    await fakeBrowser.alarms.create('expiry|entra:gone:/', { when: Date.now() + 60_000 });
    await fakeBrowser.alarms.create('refresh', { periodInMinutes: 15 });
    graph.loadEntra.mockResolvedValue({
      items: [later, permanent, almostOver],
      active: [
        active(later.key, { endDateTime: new Date(end).toISOString() }),
        active(permanent.key, { permanent: true, endDateTime: null }),
        active(almostOver.key, { endDateTime: new Date(Date.now() + 5 * 60_000).toISOString() }),
      ],
    });

    await refresh();

    const alarms = await fakeBrowser.alarms.getAll();
    expect(alarms.map((a) => a.name).sort()).toEqual([`expiry|${later.key}`, 'refresh']);
    expect(alarms.find((a) => a.name === `expiry|${later.key}`)?.scheduledTime).toBe(end - 10 * 60_000);
  });

  it('schedules no reminders when they are turned off', async () => {
    const item = role('r1');
    await fakeBrowser.storage.sync.set({ settings: { ...DEFAULT_SETTINGS, notifyBeforeMinutes: 0 } });
    graph.loadEntra.mockResolvedValue({ items: [item], active: [active(item.key)] });
    await refresh();
    expect(await fakeBrowser.alarms.getAll()).toEqual([]);
  });

  it('polls every minute while a request waits for approval, and stops after', async () => {
    const item = role('r1');
    graph.loadEntra.mockResolvedValue({ items: [item], active: [pending(item.key)] });
    const create = vi.spyOn(fakeBrowser.alarms, 'create');

    await refresh();
    await refresh();

    // Creating it again on every refresh would push the first poll back each time.
    const polls = (create.mock.calls as unknown as [string, unknown][]).filter(([name]) => name === 'poll');
    expect(polls).toEqual([['poll', { periodInMinutes: 1 }]]);
    expect(await fakeBrowser.alarms.get('poll')).toMatchObject({ periodInMinutes: 1 });

    graph.loadEntra.mockResolvedValue({ items: [item], active: [active(item.key)] });
    await refresh();
    expect(await fakeBrowser.alarms.get('poll')).toBeUndefined();
  });
});

describe('alarm upkeep', () => {
  it('schedules the reminders again from the stored snapshot', async () => {
    await rescheduleAlarms();
    expect(await fakeBrowser.alarms.getAll()).toEqual([]);

    const item = role('r1');
    const entry = active(item.key);
    const end = new Date(entry.endDateTime!).getTime();
    await fakeBrowser.storage.local.set({ snapshot: snapshot([item], [entry]) });
    await rescheduleAlarms();
    expect((await fakeBrowser.alarms.get(`expiry|${item.key}`))?.scheduledTime).toBe(end - 10 * 60_000);

    await fakeBrowser.storage.sync.set({ settings: { ...DEFAULT_SETTINGS, notifyBeforeMinutes: 30 } });
    await rescheduleAlarms();
    expect((await fakeBrowser.alarms.get(`expiry|${item.key}`))?.scheduledTime).toBe(end - 30 * 60_000);
  });

  it('removes reminders and polling but keeps the refresh alarm', async () => {
    await fakeBrowser.alarms.create('expiry|a', { when: Date.now() + 60_000 });
    await fakeBrowser.alarms.create('poll', { periodInMinutes: 1 });
    await fakeBrowser.alarms.create('refresh', { periodInMinutes: 15 });
    await clearActivityAlarms();
    expect((await fakeBrowser.alarms.getAll()).map((a) => a.name)).toEqual(['refresh']);
  });
});

describe('notifyExpiry', () => {
  it('shows a reminder with a Reactivate button', async () => {
    const item = role('r1');
    const entry = active(item.key);
    await fakeBrowser.storage.local.set({ snapshot: snapshot([item], [entry]) });
    await notifyExpiry(item.key);
    expect(fakeBrowser.notifications.getAllCreateOptions()[`expiry|${item.key}`]).toMatchObject({
      title: 'Activation ending soon',
      message: expiryMessage(item.name, entry.endDateTime),
      buttons: [{ title: 'Reactivate' }, { title: 'Dismiss' }],
    });
  });

  it('names an item that is no longer listed as an activation', async () => {
    const entry = active('entra:gone:/');
    await fakeBrowser.storage.local.set({ snapshot: snapshot([], [entry]) });
    await notifyExpiry(entry.key);
    expect(fakeBrowser.notifications.getAllCreateOptions()[`expiry|${entry.key}`]?.message).toBe(expiryMessage('An activation', entry.endDateTime));
  });

  it('stays quiet when the activation ended, changed or reminders are off', async () => {
    const item = role('r1');
    await notifyExpiry(item.key);
    const variants: ActiveEntry[] = [
      active(item.key, { endDateTime: new Date(Date.now() - 1_000).toISOString() }),
      pending(item.key),
      active(item.key, { permanent: true }),
      active(item.key, { endDateTime: null }),
    ];
    for (const entry of variants) {
      await fakeBrowser.storage.local.set({ snapshot: snapshot([item], [entry]) });
      await notifyExpiry(item.key);
    }
    await fakeBrowser.storage.local.set({ snapshot: snapshot([item], [active(item.key)]) });
    await fakeBrowser.storage.sync.set({ settings: { ...DEFAULT_SETTINGS, notifyBeforeMinutes: 0 } });
    await notifyExpiry(item.key);
    expect(fakeBrowser.notifications.getAllCreateOptions()).toEqual({});
  });
});

describe('buildInputs', () => {
  it('builds inputs from the template, the marker and the duration defaults', async () => {
    const admin = role('r1', {}, { maxDurationMinutes: 240 });
    const team = group('g1');
    await fakeBrowser.storage.local.set({ account: ACCOUNT, snapshot: snapshot([admin, team]) });
    await fakeBrowser.storage.sync.set({
      settings: {
        ...DEFAULT_SETTINGS,
        template: '{role} for {user} {preset}',
        marker: '#pim',
        markerPosition: 'prefix',
        ticketSystem: 'ServiceNow',
        defaultDurationMinutes: 60,
      },
      itemPrefs: { [team.key]: { durationMinutes: 30 } },
    });

    const inputs = await buildInputs([admin.key, 'entra:gone:/', team.key], { presetName: 'Morning', ticketNumber: 'INC1' });

    const shared = { template: '{role} for {user} {preset}', presetName: 'Morning', ticketNumber: 'INC1', ticketSystem: 'ServiceNow' };
    expect(inputs).toEqual([
      { key: admin.key, justification: '#pim Role r1 for Admin Morning', ...shared, durationMinutes: 60 },
      { key: team.key, justification: '#pim Group g1 for Admin Morning', ...shared, durationMinutes: 30 },
    ]);
  });

  it('prefers a shared justification over a template, and a template over the setting', async () => {
    const item = role('r1');
    await fakeBrowser.storage.local.set({ snapshot: snapshot([item]) });
    expect((await buildInputs([item.key], { template: 'Template {role}' }))[0]).toMatchObject({ justification: 'Template Role r1', template: 'Template {role}' });
    expect((await buildInputs([item.key], { template: 'Template {role}', justification: 'Shared {role}' }))[0]).toMatchObject({
      justification: 'Shared Role r1',
      template: 'Shared {role}',
    });

    const [plain] = await buildInputs([item.key]);
    expect(plain.justification).toMatch(/^Activated Role r1 via M365 PIM Manager on \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    expect(plain.ticketNumber).toBeUndefined();
    expect(plain.ticketSystem).toBeUndefined();
    expect(plain.durationMinutes).toBe(480);
  });

  it('returns nothing before the first refresh', async () => {
    expect(await buildInputs(['entra:r1:/'])).toEqual([]);
  });
});

describe('activateMany', () => {
  it('activates an item and replaces the start notice with the result', async () => {
    const item = role('r1');
    await setup({ items: [item] });
    const { list } = watchNotices();
    const request = input(item, { ticketNumber: 'INC1', ticketSystem: 'ServiceNow' });

    const before = Date.now();
    const [result] = await activateMany([request], 'Role r1');
    const after = Date.now();

    expect(result).toMatchObject({ key: item.key, name: item.name, status: 'activated', durationMinutes: 60 });
    const end = new Date(result.endDateTime!).getTime();
    expect(end).toBeGreaterThanOrEqual(before + 60 * 60_000);
    expect(end).toBeLessThanOrEqual(after + 60 * 60_000);
    expect(auth.getToken).toHaveBeenCalledWith();
    expect(graph.activateGraph).toHaveBeenCalledWith(
      {
        principalId: ACCOUNT.oid,
        item: expect.objectContaining({ key: item.key }),
        justification: 'Routine work',
        durationMinutes: 60,
        ticketNumber: 'INC1',
        ticketSystem: 'ServiceNow',
      },
      { claims: undefined, interactive: true },
    );

    const job = await storedJob();
    expect(job).toMatchObject({ label: 'Role r1', running: false, total: 1, results: [result] });
    const id = `job|${job.id}`;
    const [start, done] = list();
    expect(list()).toHaveLength(2);
    expect(start).toMatchObject({ id, title: 'Role r1', message: 'Requesting activation...', silent: true });
    expect(done).toMatchObject({ id, title: 'Role r1', message: resultMessage(job) });
    expect(done.message).toMatch(/^Active for 1h, until /);
    expect(done).not.toHaveProperty('silent');
    expect(await local('lastInputs')).toEqual({ [item.key]: request });
  });

  it('reports the result before it refreshes the list', async () => {
    const item = role('r1');
    await setup({ items: [item] });
    const { spy } = watchNotices();
    await activateMany([input(item)], 'Role r1');
    expect(graph.loadEntra).toHaveBeenCalledTimes(1);
    expect(spy.mock.invocationCallOrder[1]).toBeLessThan(graph.loadEntra.mock.invocationCallOrder[0]);
  });

  it('says a sign-in window may open when an item needs a step-up', async () => {
    const plain = role('r1');
    const guarded = role('r2', {}, { mfa: true });
    await setup({ items: [plain, guarded] });
    const { list } = watchNotices();
    await activateMany([input(plain), input(guarded)], 'Morning');
    expect(list()[0].message).toBe(startMessage('Morning', [plain.name, guarded.name], true));
    expect(list()[0].message).toBe('Requesting activation of Role r1 and Role r2... A sign-in window may open first.');
  });

  it('shows only failures when activation notices are turned off', async () => {
    const ok = role('r1');
    const broken = role('r2');
    await setup({ items: [ok, broken], settings: { notifyOnActivation: false } });
    const { list } = watchNotices();

    await activateMany([input(ok)], 'Role r1');
    expect(list()).toEqual([]);

    graph.activateGraph.mockRejectedValueOnce(rejection('BadRequest', 'PIM said no.'));
    await activateMany([input(broken)], 'Role r2');
    expect(list()).toEqual([expect.objectContaining({ title: 'Role r2', message: 'Failed: PIM said no.' })]);
    expect(list()[0]).not.toHaveProperty('silent');
  });

  it('fails every item when nobody is signed in', async () => {
    const a = role('r1');
    const b = group('g1');
    await setup({ items: [a, b], signedIn: false });
    const { list } = watchNotices();

    const results = await activateMany([input(a), input(b), { ...input(a), key: 'entra:gone:/' }], 'Morning');

    expect(results).toEqual([
      { key: a.key, name: a.name, status: 'failed', message: 'Sign in first.' },
      { key: b.key, name: b.name, status: 'failed', message: 'Sign in first.' },
      { key: 'entra:gone:/', name: 'entra:gone:/', status: 'failed', message: 'Sign in first.' },
    ]);
    expect(auth.getToken).not.toHaveBeenCalled();
    expect(graph.activateGraph).not.toHaveBeenCalled();
    expect(list()).toHaveLength(1);
    expect(list()[0].message).toMatch(/^3 failed\./);
    expect(await storedJob()).toMatchObject({ running: false, total: 3 });
  });

  it('fails every item when the Graph sign-in fails', async () => {
    const item = role('r1');
    await setup({ items: [item] });
    auth.getToken.mockRejectedValueOnce(new Error('Sign-in was cancelled.'));
    expect(await activateMany([input(item)], 'Role r1')).toEqual([
      { key: item.key, name: item.name, status: 'failed', message: 'Sign-in was cancelled.' },
    ]);
    expect(graph.activateGraph).not.toHaveBeenCalled();
  });

  it('skips active items and reports waiting requests without asking PIM again', async () => {
    const on = role('r1');
    const waiting = role('r2');
    const ended = role('r3');
    await setup({
      items: [on, waiting, ended],
      active: [active(on.key), pending(waiting.key), active(ended.key, { endDateTime: new Date(Date.now() - 60_000).toISOString() })],
    });

    const results = await activateMany([input(on), input(waiting), input(ended)], 'Morning');

    expect(results.map((r) => [r.key, r.status, r.message])).toEqual([
      [on.key, 'skipped', 'Already active.'],
      [waiting.key, 'pending', 'A request is already waiting for approval.'],
      [ended.key, 'activated', undefined],
    ]);
    expect(graph.activateGraph).toHaveBeenCalledTimes(1);
    expect(Object.keys(await local<object>('lastInputs')).sort()).toEqual([waiting.key, ended.key].sort());
  });

  it('reports an item that is no longer eligible', async () => {
    await setup({ items: [role('r1')] });
    expect(await activateMany([{ key: 'entra:gone:/', justification: 'x', durationMinutes: 60 }], 'Gone')).toEqual([
      { key: 'entra:gone:/', name: 'entra:gone:/', status: 'failed', message: 'No longer eligible.' },
    ]);
  });

  it('activates each item once', async () => {
    const item = role('r1');
    await setup({ items: [item] });
    const results = await activateMany([input(item), input(item, { justification: 'Second' })], 'Role r1');
    expect(results).toHaveLength(1);
    expect((await storedJob()).total).toBe(1);
    expect(graph.activateGraph).toHaveBeenCalledTimes(1);
    expect(graph.activateGraph.mock.calls[0][0].justification).toBe('Routine work');
  });

  it('activates plain items first and groups the rest by the sign-in they need', async () => {
    const c2 = role('second', {}, { authContext: 'c2' });
    const mfa = role('mfa', {}, { mfa: true });
    const plain = role('plain');
    const c1 = role('first', {}, { authContext: 'c1' });
    await setup({ items: [c2, mfa, plain, c1] });

    await activateMany([c2, mfa, plain, c1].map((i) => input(i)), 'All');

    expect(graph.activateGraph.mock.calls.map(([r, opts]) => [r.item.key, opts.claims])).toEqual([
      [plain.key, undefined],
      [mfa.key, mfaClaims()],
      [c1.key, authContextClaims('c1')],
      [c2.key, authContextClaims('c2')],
    ]);
  });

  it('asks Entra again for an authentication context on every run, once for all items of a run', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const morning = Date.parse('2026-11-22T09:00:00Z');
    const helpdesk = group('helpdesk', {}, { authContext: 'c1' });
    const authAdmin = role('auth-admin', {}, { authContext: 'c1' });
    await setup({ items: [helpdesk, authAdmin] });

    vi.setSystemTime(morning);
    await activateMany([input(helpdesk), input(authAdmin)], 'Morning');
    vi.setSystemTime(morning + 20 * 60_000);
    await activateMany([input(helpdesk)], 'Again');

    expect(graph.activateGraph.mock.calls.map(([r, opts]) => [r.item.key, opts.claims, opts.freshSince])).toEqual([
      [helpdesk.key, authContextClaims('c1'), morning],
      [authAdmin.key, authContextClaims('c1'), morning],
      [helpdesk.key, authContextClaims('c1'), morning + 20 * 60_000],
    ]);
  });

  it('gives each authentication context of a run the same start', async () => {
    const c1 = role('first', {}, { authContext: 'c1' });
    const c2 = group('second', {}, { authContext: 'c2' });
    await setup({ items: [c1, c2] });
    await activateMany([input(c2), input(c1)], 'Both');
    const since = Date.parse((await storedJob()).startedAt);
    expect(graph.activateGraph.mock.calls.map(([r, opts]) => [r.item.key, opts.claims, opts.freshSince])).toEqual([
      [c1.key, authContextClaims('c1'), since],
      [c2.key, authContextClaims('c2'), since],
    ]);
  });

  it('loads the items first when there is no snapshot yet', async () => {
    const item = role('r1');
    await setup({ items: [item], stored: false });
    expect((await activateMany([input(item)], 'Role r1'))[0].status).toBe('activated');
    expect(graph.loadEntra).toHaveBeenCalledTimes(2);
  });

  it('runs one activation at a time', async () => {
    const a = role('r1');
    const b = role('r2');
    await setup({ items: [a, b] });
    const gate = deferred<{ id: string; status: string }>();
    graph.activateGraph.mockImplementationOnce(() => gate.promise);

    const first = activateMany([input(a)], 'First');
    const second = activateMany([input(b)], 'Second');
    await vi.waitFor(() => expect(graph.activateGraph).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(graph.activateGraph).toHaveBeenCalledTimes(1);

    gate.resolve({ id: 'request-1', status: 'Provisioned' });
    expect((await first)[0]).toMatchObject({ key: a.key, status: 'activated' });
    expect((await second)[0]).toMatchObject({ key: b.key, status: 'activated' });
    expect(graph.activateGraph.mock.calls.map(([r]) => r.item.key)).toEqual([a.key, b.key]);
  });

  it('names the items and the kind of run in the job', async () => {
    const a = role('r1');
    const b = role('r2');
    await setup({ items: [a, b] });
    await activateMany([input(a), input(b), input(a)], 'Two roles');
    expect(await storedJob()).toMatchObject({ label: 'Two roles', total: 2, keys: [a.key, b.key], kind: 'activate', running: false });
  });

  it('keeps the job running until the list is loaded again', async () => {
    const item = role('r1');
    await setup({ items: [item] });
    const seen: Job[] = [];
    graph.loadEntra.mockImplementation(async () => {
      seen.push(await storedJob());
      return { items: [item], active: [active(item.key)] };
    });
    await activateMany([input(item)], 'Role r1');
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ running: true, results: [expect.objectContaining({ key: item.key, status: 'activated' })] });
    expect(await storedJob()).toMatchObject({ id: seen[0].id, running: false });
  });

  it('ends the job when loading the list afterwards fails', async () => {
    const item = role('r1');
    await setup({ items: [item] });
    graph.loadEntra.mockRejectedValue(new Error('Graph is down.'));
    graph.loadGroups.mockRejectedValue(new Error('Graph is down.'));
    expect((await activateMany([input(item)], 'Role r1'))[0].status).toBe('activated');
    expect(await storedJob()).toMatchObject({ running: false, results: [expect.objectContaining({ status: 'activated' })] });
  });
});

describe('activation outcomes', () => {
  async function activateOne(item: EligibleItem, overrides: Partial<ActivationInput> = {}) {
    await setup({ items: [item] });
    const [result] = await activateMany([input(item, overrides)], item.name);
    return result;
  }

  it('waits for approval when PIM asks for it', async () => {
    graph.activateGraph.mockResolvedValue({ id: 'request-1', status: 'PendingApproval' });
    const item = role('r1');
    expect(await activateOne(item)).toMatchObject({ status: 'pending', message: 'Waiting for approval.' });
    expect(Object.keys(await local<object>('lastInputs'))).toEqual([item.key]);
  });

  it('reports a request that PIM refused', async () => {
    graph.activateGraph.mockResolvedValue({ id: 'request-1', status: 'Denied' });
    expect(await activateOne(role('r1'))).toMatchObject({ status: 'failed', message: 'PIM answered with status Denied.' });
    expect(await local('lastInputs')).toEqual({});
  });

  it('treats a request that is still provisioning as activated', async () => {
    graph.activateGraph.mockResolvedValue({ id: 'request-1', status: 'PendingProvisioning' });
    expect((await activateOne(role('r1'))).status).toBe('activated');
  });

  it('needs a ticket number or a justification before asking PIM', async () => {
    expect(await activateOne(role('r1', {}, { ticket: true }))).toMatchObject({
      status: 'failed',
      message: 'This role needs a ticket number.',
    });
    expect(await activateOne(role('r2', {}, { justification: true }), { justification: '   ' })).toMatchObject({
      status: 'failed',
      message: 'This role needs a justification.',
    });
    expect(graph.activateGraph).not.toHaveBeenCalled();
    expect((await activateOne(role('r3', {}, { justification: false }), { justification: '' })).status).toBe('activated');
  });

  it('never asks for more than the policy maximum', async () => {
    const result = await activateOne(role('r1', {}, { maxDurationMinutes: 120 }), { durationMinutes: 600 });
    expect(graph.activateGraph.mock.calls[0][0].durationMinutes).toBe(120);
    expect(result.durationMinutes).toBe(120);
  });

  it('asks for the authentication context up front, with a token from this run', async () => {
    await activateOne(role('r1', {}, { authContext: 'c1' }));
    const since = Date.parse((await storedJob()).startedAt);
    expect(graph.activateGraph.mock.calls[0][1]).toEqual({ claims: authContextClaims('c1'), interactive: true, freshSince: since });
  });

  it('lets an MFA sign-in and the normal token serve later runs, as PIM does', async () => {
    await activateOne(role('r1', {}, { mfa: true }));
    await activateOne(role('r2'));
    expect(graph.activateGraph.mock.calls.map(([, opts]) => opts)).toEqual([
      { claims: mfaClaims(), interactive: true },
      { claims: undefined, interactive: true },
    ]);
    expect(graph.activateGraph.mock.calls.map(([, opts]) => opts.freshSince)).toEqual([undefined, undefined]);
  });

  it('asks for a token from this run once it learns the authentication context', async () => {
    graph.activateGraph.mockRejectedValueOnce(rejection('RoleAssignmentRequestAcrsValidationFailed', 'The role requires authentication context c3.'));
    await activateOne(role('r1'));
    const since = Date.parse((await storedJob()).startedAt);
    expect(graph.activateGraph.mock.calls.map(([, opts]) => opts)).toEqual([
      { claims: undefined, interactive: true },
      { claims: authContextClaims('c3'), interactive: true, freshSince: since },
    ]);
  });

  it('asks Entra for a newer sign-in once when PIM refuses the token for the authentication context', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = Date.parse('2026-11-22T09:00:00Z');
    vi.setSystemTime(start);
    graph.activateGraph.mockImplementationOnce(async () => {
      vi.setSystemTime(start + 90_000);
      throw rejection('RoleAssignmentRequestAcrsValidationFailed', 'Authentication context c1 is required.');
    });

    expect((await activateOne(role('r1', {}, { authContext: 'c1' }))).status).toBe('activated');

    expect(graph.activateGraph.mock.calls.map(([, opts]) => opts)).toEqual([
      { claims: authContextClaims('c1'), interactive: true, freshSince: start },
      { claims: authContextClaims('c1'), interactive: true, freshSince: start + 90_000 },
    ]);
  });

  it('keeps using the newer sign-in for the retries that follow it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = Date.parse('2026-11-22T09:00:00Z');
    vi.setSystemTime(start);
    graph.activateGraph
      .mockImplementationOnce(async () => {
        vi.setSystemTime(start + 60_000);
        throw rejection('RoleAssignmentRequestAcrsValidationFailed', 'Authentication context c1 is required.');
      })
      .mockImplementationOnce(async () => {
        vi.setSystemTime(start + 120_000);
        throw policyFailed('ExpirationRule');
      });

    const result = await activateOne(role('r1', {}, { authContext: 'c1', source: 'default' }), { durationMinutes: 480 });

    expect(result).toMatchObject({ status: 'activated', durationMinutes: 240 });
    expect(graph.activateGraph.mock.calls.map(([, opts]) => opts.freshSince)).toEqual([start, start + 60_000, start + 60_000]);
  });

  it('asks for MFA up front only when the current token lacks it', async () => {
    const item = role('r1', {}, { mfa: true });
    await activateOne(item);
    expect(graph.activateGraph.mock.calls[0][1].claims).toBe(mfaClaims());

    auth.cachedClaims.mockResolvedValue({ amr: ['pwd', 'mfa'] });
    await activateOne(item);
    expect(graph.activateGraph.mock.calls[1][1].claims).toBeUndefined();
  });

  it('learns an authentication context from the error and signs in for it', async () => {
    const item = role('r1');
    graph.activateGraph.mockRejectedValueOnce(rejection('RoleAssignmentRequestAcrsValidationFailed', 'The role requires authentication context c3.'));

    expect((await activateOne(item)).status).toBe('activated');

    expect(graph.activateGraph.mock.calls.map(([, opts]) => opts.claims)).toEqual([undefined, authContextClaims('c3')]);
    expect(await learned(item.key)).toMatchObject({ authContext: 'c3', source: 'policy' });
  });

  it('reads the authentication context from a claims challenge', async () => {
    const challenge = btoa(authContextClaims('c4'));
    graph.activateGraph.mockRejectedValueOnce(
      new ApiError(401, 'InvalidAuthenticationToken', 'Claims challenge.', `Bearer realm="", error="insufficient_claims", claims="${challenge}"`),
    );
    await activateOne(role('r1'));
    expect(graph.activateGraph.mock.calls[1][1].claims).toBe(authContextClaims('c4'));
  });

  it('stops when PIM refuses the authentication context after the newer sign-in too', async () => {
    graph.activateGraph.mockRejectedValue(rejection('RoleAssignmentRequestAcrsValidationFailed', 'Authentication context c1 is required.'));
    expect(await activateOne(role('r1', {}, { authContext: 'c1' }))).toMatchObject({
      status: 'failed',
      message: 'Authentication context c1 is required.',
    });
    expect(graph.activateGraph.mock.calls.map(([, opts]) => opts.claims)).toEqual([authContextClaims('c1'), authContextClaims('c1')]);
  });

  it('stops when PIM wants an authentication context but names none and the policy has none', async () => {
    graph.activateGraph.mockRejectedValue(rejection('RoleAssignmentRequestAcrsValidationFailed', 'Conditional Access blocked this.'));
    expect(await activateOne(role('r2'))).toMatchObject({ status: 'failed', message: 'Conditional Access blocked this.' });
    expect(graph.activateGraph).toHaveBeenCalledTimes(1);
  });

  it('learns a different authentication context than the one it asked for', async () => {
    graph.activateGraph.mockRejectedValueOnce(rejection('RoleAssignmentRequestAcrsValidationFailed', 'Authentication context c4 is required.'));
    const item = role('r1', {}, { authContext: 'c2' });
    expect((await activateOne(item)).status).toBe('activated');
    expect(graph.activateGraph.mock.calls.map(([, opts]) => opts.claims)).toEqual([authContextClaims('c2'), authContextClaims('c4')]);
    expect(await learned(item.key)).toMatchObject({ authContext: 'c4' });
  });

  it('reads a percent encoded claims request from the PIM error', async () => {
    const encoded = encodeURIComponent(authContextClaims('c9'));
    graph.activateGraph.mockRejectedValueOnce(
      rejection('RoleAssignmentRequestAcrsValidationFailed', `Sign in again at https://login.microsoftonline.com/common/oauth2/v2.0/authorize?claims=${encoded}`),
    );
    const item = role('r1', {}, { source: 'default' });
    expect((await activateOne(item)).status).toBe('activated');
    expect(graph.activateGraph.mock.calls[1][1].claims).toBe(authContextClaims('c9'));
    expect(await learned(item.key)).toMatchObject({ authContext: 'c9', source: 'learned' });
  });

  it('signs in with MFA once when PIM asks for it and remembers that', async () => {
    const item = role('r1', {}, { source: 'default' });
    graph.activateGraph.mockRejectedValueOnce(policyFailed('MfaRule'));

    expect((await activateOne(item)).status).toBe('activated');

    expect(graph.activateGraph.mock.calls.map(([, opts]) => opts.claims)).toEqual([undefined, mfaClaims()]);
    expect(await learned(item.key)).toMatchObject({ mfa: true, source: 'learned' });
  });

  it('fails when PIM still wants MFA after signing in with it', async () => {
    graph.activateGraph.mockRejectedValue(policyFailed('MfaRule'));
    expect(await activateOne(role('r1'))).toMatchObject({ status: 'failed', message: 'The following policy rules failed: ["MfaRule"]' });
    expect(graph.activateGraph).toHaveBeenCalledTimes(2);
  });

  it('tries shorter durations and remembers the one that worked', async () => {
    const item = role('r1', {}, { source: 'default', maxDurationMinutes: 480 });
    graph.activateGraph.mockRejectedValueOnce(policyFailed('ExpirationRule')).mockRejectedValueOnce(policyFailed('ExpirationRule'));

    const result = await activateOne(item, { durationMinutes: 480 });

    expect(graph.activateGraph.mock.calls.map(([r]) => r.durationMinutes)).toEqual([480, 240, 120]);
    expect(result).toMatchObject({ status: 'activated', durationMinutes: 120 });
    expect(await learned(item.key)).toMatchObject({ maxDurationMinutes: 120, source: 'learned' });
  });

  it('does not overwrite a maximum that came from the policy', async () => {
    const item = role('r1', {}, { maxDurationMinutes: 480 });
    graph.activateGraph.mockRejectedValueOnce(policyFailed('ExpirationRule'));
    expect((await activateOne(item, { durationMinutes: 480 })).durationMinutes).toBe(240);
    expect(await learned(item.key)).toBeUndefined();
  });

  it('stops when even the shortest duration is refused', async () => {
    graph.activateGraph.mockRejectedValue(policyFailed('ExpirationRule'));
    expect(await activateOne(role('r1'), { durationMinutes: 480 })).toMatchObject({
      status: 'failed',
      message: 'The requested duration is longer than the policy allows.',
    });
    expect(graph.activateGraph.mock.calls.map(([r]) => r.durationMinutes)).toEqual([480, 240, 120, 60, 30]);
  });

  it('learns that a justification or a ticket is required', async () => {
    const justified = role('r1', {}, { source: 'default', justification: false });
    graph.activateGraph.mockRejectedValueOnce(policyFailed('JustificationRule'));
    expect(await activateOne(justified)).toMatchObject({ status: 'failed', message: 'This role needs a justification.' });
    expect(await learned(justified.key)).toMatchObject({ justification: true, source: 'learned' });

    const ticketed = role('r2', {}, { source: 'default' });
    graph.activateGraph.mockRejectedValueOnce(policyFailed('TicketingRule'));
    expect(await activateOne(ticketed)).toMatchObject({ status: 'failed', message: 'This role needs a ticket number.' });
    expect(await learned(ticketed.key)).toMatchObject({ ticket: true, source: 'learned' });
  });

  it('reports an item that PIM says is already active as skipped', async () => {
    graph.activateGraph.mockRejectedValueOnce(rejection('RoleAssignmentExists', 'The Role assignment already exists.'));
    expect(await activateOne(role('r1'))).toMatchObject({ status: 'skipped', message: 'Already active.' });
    expect(graph.activateGraph).toHaveBeenCalledTimes(1);
  });

  it('reports a request that already waits for approval', async () => {
    graph.activateGraph.mockRejectedValueOnce(rejection('PendingRoleAssignmentRequest', 'There is already a pending request.'));
    expect(await activateOne(role('r1'))).toMatchObject({ status: 'pending', message: 'A request is already waiting for approval.' });
  });

  it('passes on other errors', async () => {
    graph.activateGraph.mockRejectedValueOnce(rejection('InvalidRequest', 'The request is invalid.'));
    expect(await activateOne(role('r1'))).toMatchObject({ status: 'failed', message: 'The request is invalid.' });
    graph.activateGraph.mockRejectedValueOnce(new Error('Sign-in was cancelled.'));
    expect(await activateOne(role('r2'))).toMatchObject({ status: 'failed', message: 'Sign-in was cancelled.' });
  });

  it('gives up after eight attempts', async () => {
    let n = 0;
    graph.activateGraph.mockImplementation(async () => {
      n++;
      throw rejection('RoleAssignmentRequestAcrsValidationFailed', `Authentication context c${n} is required.`);
    });
    expect(await activateOne(role('r1'))).toMatchObject({ status: 'failed', message: 'Gave up after several attempts.' });
    expect(graph.activateGraph).toHaveBeenCalledTimes(8);
  });
});

describe('deactivate', () => {
  const item = role('r1');
  const notFound = new ApiError(404, 'RoleAssignmentDoesNotExist', 'The role assignment does not exist.');

  beforeEach(async () => {
    await setup({ items: [item], active: [active(item.key)] });
  });

  it('deactivates with a justification that carries the marker, then refreshes', async () => {
    await fakeBrowser.storage.sync.set({ settings: { ...DEFAULT_SETTINGS, marker: '#pim', markerPosition: 'prefix' } });
    await deactivate(item.key);
    expect(graph.deactivateGraph).toHaveBeenCalledWith(
      ACCOUNT.oid,
      expect.objectContaining({ key: item.key }),
      '#pim Deactivated Role r1 via M365 PIM Manager',
    );
    expect(graph.loadEntra).toHaveBeenCalledTimes(1);
  });

  it('explains that PIM needs five minutes before a deactivation, and still refreshes', async () => {
    graph.deactivateGraph.mockRejectedValueOnce(rejection('ActiveDurationTooShort', 'The activation is too recent.'));
    await expect(deactivate(item.key)).rejects.toThrow('PIM only allows deactivation 5 minutes after activation. Try again shortly.');
    expect(graph.loadEntra).toHaveBeenCalledTimes(1);
  });

  it('adds the code to other Graph errors and passes on the rest', async () => {
    graph.deactivateGraph.mockRejectedValueOnce(rejection('InvalidRequest', 'The request is invalid.'));
    await expect(deactivate(item.key)).rejects.toThrow('The request is invalid. (InvalidRequest)');
    graph.deactivateGraph.mockRejectedValueOnce(new ApiError(500, '', 'Server error'));
    await expect(deactivate(item.key)).rejects.toThrow(/^Server error$/);
    graph.deactivateGraph.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(deactivate(item.key)).rejects.toThrow(TypeError);
  });

  it('deactivates the activation PIM reports when it could not match the assignment', async () => {
    graph.deactivateGraph.mockRejectedValueOnce(notFound);
    graph.findActivation.mockResolvedValueOnce({ principalId: 'group-1' });
    await deactivate(item.key);
    expect(graph.findActivation).toHaveBeenCalledWith(expect.objectContaining({ key: item.key }));
    expect(graph.deactivateGraph.mock.calls.map(([principal, , justification]) => [principal, justification])).toEqual([
      [ACCOUNT.oid, 'Deactivated Role r1 via M365 PIM Manager'],
      ['group-1', 'Deactivated Role r1 via M365 PIM Manager'],
    ]);
  });

  it('treats an activation PIM no longer reports as ended', async () => {
    graph.deactivateGraph.mockRejectedValueOnce(notFound);
    await expect(deactivate(item.key)).resolves.toBeUndefined();
    expect(graph.deactivateGraph).toHaveBeenCalledTimes(1);
  });

  it('fails when PIM reports the activation for the same principal or none', async () => {
    graph.deactivateGraph.mockRejectedValue(notFound);
    graph.findActivation.mockResolvedValueOnce({ principalId: ACCOUNT.oid });
    await expect(deactivate(item.key)).rejects.toThrow('PIM could not find the activation to deactivate (RoleAssignmentDoesNotExist).');
    graph.findActivation.mockResolvedValueOnce({});
    await expect(deactivate(item.key)).rejects.toThrow('PIM could not find the activation to deactivate (RoleAssignmentDoesNotExist).');

    graph.deactivateGraph.mockRejectedValue(new ApiError(404, '', 'The assignment does not exist.'));
    graph.findActivation.mockResolvedValueOnce({});
    await expect(deactivate(item.key)).rejects.toThrow('PIM could not find the activation to deactivate (not found).');
  });

  it('needs an item and an account it knows', async () => {
    await expect(deactivate('entra:gone:/')).rejects.toThrow('Item or account not found. Refresh and try again.');
    await fakeBrowser.storage.local.remove('account');
    await expect(deactivate(item.key)).rejects.toThrow('Item or account not found. Refresh and try again.');
    expect(graph.deactivateGraph).not.toHaveBeenCalled();
  });
});

describe('cancelRequest', () => {
  it('cancels the waiting request and refreshes', async () => {
    const item = group('g1');
    await setup({ items: [item], active: [pending(item.key, 'request-9')] });
    await cancelRequest(item.key);
    expect(graph.cancelGraphRequest).toHaveBeenCalledWith(expect.objectContaining({ key: item.key }), 'request-9');
    expect(graph.loadGroups).toHaveBeenCalledTimes(1);
  });

  it('fails when no request with an id is waiting', async () => {
    const item = group('g1');
    await setup({ items: [item], active: [active(item.key), { ...pending(item.key), requestId: undefined }] });
    await expect(cancelRequest(item.key)).rejects.toThrow('No pending request found.');
    expect(graph.cancelGraphRequest).not.toHaveBeenCalled();
  });
});

describe('reactivate', () => {
  const exists = rejection('RoleAssignmentExists', 'The Role assignment already exists.');

  it('ends the activation and starts it again for the default duration', async () => {
    const item = role('r1');
    await setup({ items: [item], active: [active(item.key)] });
    await fakeBrowser.storage.sync.set({ itemPrefs: { [item.key]: { durationMinutes: 120 } } });
    const previous: ActivationInput = {
      key: item.key,
      justification: 'Earlier reason for Role r1',
      template: 'Earlier reason for {role}',
      durationMinutes: 30,
      ticketNumber: 'INC7',
      ticketSystem: 'ServiceNow',
    };
    await fakeBrowser.storage.local.set({ lastInputs: { [item.key]: previous } });
    const { list } = watchNotices();

    const [result] = await reactivate(item.key);

    expect(result).toMatchObject({ key: item.key, status: 'activated', durationMinutes: 120 });
    expect(auth.getToken).toHaveBeenCalledWith({ claims: undefined, interactive: true });
    expect(graph.deactivateGraph).toHaveBeenCalledWith(ACCOUNT.oid, expect.objectContaining({ key: item.key }), 'Deactivated Role r1 via M365 PIM Manager');
    expect(graph.activateGraph).toHaveBeenCalledWith(
      expect.objectContaining({ justification: 'Earlier reason for Role r1', durationMinutes: 120, ticketNumber: 'INC7' }),
      { claims: undefined, interactive: true },
    );
    expect(graph.deactivateGraph.mock.invocationCallOrder[0]).toBeLessThan(graph.activateGraph.mock.invocationCallOrder[0]);

    // One notice follows the whole reactivation: ending, requesting, then the result.
    const job = await storedJob();
    const label = 'Reactivate Role r1';
    expect(job.label).toBe(label);
    expect(list()).toEqual([
      expect.objectContaining({ id: `job|${job.id}`, title: label, message: reactivateMessage(false), silent: true }),
      expect.objectContaining({ id: `job|${job.id}`, title: label, message: startMessage(label, [item.name], false), silent: true }),
      expect.objectContaining({ id: `job|${job.id}`, title: label, message: resultMessage(job) }),
    ]);
    expect(list()[2].message).toMatch(/^Role r1: active for 2h, until /);
  });

  it('retries while PIM still reports the activation that just ended', async () => {
    vi.useFakeTimers();
    const item = role('r1');
    await setup({ items: [item], active: [active(item.key)] });
    graph.activateGraph.mockRejectedValueOnce(exists).mockRejectedValueOnce(exists);

    const run = reactivate(item.key);
    for (let i = 0; i < 3; i++) await vi.advanceTimersByTimeAsync(5_000);

    expect((await run)[0].status).toBe('activated');
    expect(graph.activateGraph).toHaveBeenCalledTimes(3);
  });

  it('stops retrying after three tries and reports the item as active', async () => {
    vi.useFakeTimers();
    const item = role('r1');
    await setup({ items: [item], active: [active(item.key)] });
    graph.activateGraph.mockRejectedValue(exists);

    const run = reactivate(item.key);
    for (let i = 0; i < 4; i++) await vi.advanceTimersByTimeAsync(5_000);

    expect((await run)[0]).toMatchObject({ status: 'skipped', message: 'Already active.' });
    expect(graph.activateGraph).toHaveBeenCalledTimes(4);
  });

  it('says the activation ended when activating it again fails', async () => {
    const item = role('r1');
    await setup({ items: [item], active: [active(item.key)] });
    graph.activateGraph.mockRejectedValueOnce(rejection('InvalidRequest', 'The request is invalid.'));
    expect((await reactivate(item.key))[0]).toMatchObject({
      status: 'failed',
      message: 'Deactivated, but activating again failed: The request is invalid.',
    });
  });

  it('renders the earlier text again, with the marker and the date and time of now', async () => {
    const item = role('r1');
    await setup({ items: [item], active: [active(item.key)], settings: { marker: '[PIMX-C8854F9370]' } });
    // Activated before the marker was set, on another day.
    const previous: ActivationInput = {
      key: item.key,
      justification: 'Activated Role r1 via M365 PIM Manager on 2026-11-16 08:05',
      template: DEFAULT_SETTINGS.template,
      durationMinutes: 60,
    };
    await fakeBrowser.storage.local.set({ lastInputs: { [item.key]: previous } });

    const before = Date.now();
    await reactivate(item.key);
    await reactivate(item.key);
    const after = Date.now();

    const sent = graph.activateGraph.mock.calls.map((call) => (call[0] as { justification: string }).justification);
    expect(sent).toHaveLength(2);
    for (const text of sent) {
      expect(text).toMatch(/^Activated Role r1 via M365 PIM Manager on \d{4}-\d{2}-\d{2} \d{2}:\d{2} \[PIMX-C8854F9370\]$/);
      const [, day, time] = /on (\S+) (\S+) /.exec(text)!;
      const at = new Date(`${day}T${time}`).getTime();
      expect(at).toBeGreaterThanOrEqual(before - 60_000);
      expect(at).toBeLessThanOrEqual(after);
    }
    expect((await local<Record<string, ActivationInput>>('lastInputs'))[item.key]).toMatchObject({ template: DEFAULT_SETTINGS.template, justification: sent[1] });
  });

  it('renders the template from the settings for an earlier activation saved without its text', async () => {
    const item = role('r1');
    await setup({ items: [item], active: [active(item.key)], settings: { marker: '[M]', template: 'Again {role} {ticket}' } });
    const legacy: ActivationInput = { key: item.key, justification: 'Stale reason', ticketNumber: 'INC7', durationMinutes: 30 };
    await fakeBrowser.storage.local.set({ lastInputs: { [item.key]: legacy } });
    await reactivate(item.key);
    expect(graph.activateGraph).toHaveBeenCalledWith(expect.objectContaining({ justification: 'Again Role r1 INC7 [M]', ticketNumber: 'INC7' }), expect.anything());
  });

  it('uses the template and the policy maximum when there was no earlier activation here', async () => {
    const item = role('r1', {}, { maxDurationMinutes: 240 });
    await setup({ items: [item], active: [active(item.key)], settings: { template: 'Again {role}' } });
    await reactivate(item.key);
    expect(graph.activateGraph).toHaveBeenCalledWith(expect.objectContaining({ justification: 'Again Role r1', durationMinutes: 240 }), expect.anything());
  });

  it('needs a ticket number from the earlier activation when the item requires one', async () => {
    const item = role('r1', {}, { ticket: true });
    await setup({ items: [item], active: [active(item.key)] });
    const { list } = watchNotices();
    const message = 'Role r1 needs a ticket number. Deactivate it and activate it from the dialog instead.';

    await expect(reactivate(item.key)).rejects.toThrow(message);

    expect(graph.deactivateGraph).not.toHaveBeenCalled();
    expect(graph.activateGraph).not.toHaveBeenCalled();
    expect(list().map((n) => n.message)).toEqual([reactivateMessage(false), `Failed: ${message}`]);
    expect(new Set(list().map((n) => n.id)).size).toBe(1);
    expect(list()[1]).toMatchObject({ title: 'Reactivate Role r1' });
    expect(list()[1]).not.toHaveProperty('silent');
  });

  it('stops before deactivating when the step-up sign-in fails', async () => {
    const item = role('r1', {}, { mfa: true });
    await setup({ items: [item], active: [active(item.key)] });
    auth.getToken.mockRejectedValueOnce(new Error('Sign-in was cancelled.'));
    const { list } = watchNotices();

    await expect(reactivate(item.key)).rejects.toThrow('Sign-in was cancelled.');

    expect(auth.getToken).toHaveBeenCalledWith({ claims: mfaClaims(), interactive: true });
    expect(graph.deactivateGraph).not.toHaveBeenCalled();
    expect(list().map((n) => n.message)).toEqual([reactivateMessage(true), 'Failed: Sign-in was cancelled.']);
  });

  it('signs in for the authentication context before deactivating and activates with that sign-in', async () => {
    const item = group('helpdesk', {}, { authContext: 'c1' });
    await setup({ items: [item], active: [active(item.key)] });

    expect((await reactivate(item.key))[0].status).toBe('activated');

    const since = Date.parse((await storedJob()).startedAt);
    const stepUp = { claims: authContextClaims('c1'), interactive: true, freshSince: since };
    expect(auth.getToken).toHaveBeenCalledWith(stepUp);
    expect(graph.activateGraph.mock.calls.map(([, opts]) => opts)).toEqual([stepUp]);
    const signIn = auth.getToken.mock.calls.findIndex(([opts]) => opts?.claims);
    expect(auth.getToken.mock.invocationCallOrder[signIn]).toBeLessThan(graph.deactivateGraph.mock.invocationCallOrder[0]);
  });

  it('asks Entra again for the authentication context on the next reactivation', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const first = Date.parse('2026-11-22T09:00:00Z');
    vi.setSystemTime(first);
    const item = group('helpdesk', {}, { authContext: 'c1' });
    await setup({ items: [item], active: [active(item.key)] });

    await reactivate(item.key);
    vi.setSystemTime(first + 30 * 60_000);
    await reactivate(item.key);

    const stepUps = auth.getToken.mock.calls.filter(([opts]) => opts?.claims).map(([opts]) => opts.freshSince);
    expect(stepUps).toEqual([first, first + 30 * 60_000]);
    expect(graph.activateGraph.mock.calls.map(([, opts]) => opts.freshSince)).toEqual([first, first + 30 * 60_000]);
  });

  it('activates without deactivating when the item is no longer active', async () => {
    const item = role('r1');
    await setup({ items: [item] });
    expect((await reactivate(item.key))[0].status).toBe('activated');
    expect(graph.deactivateGraph).not.toHaveBeenCalled();
  });

  it('shows only a failure when activation notices are turned off', async () => {
    const item = role('r1');
    await setup({ items: [item], active: [active(item.key)], settings: { notifyOnActivation: false } });
    const { list } = watchNotices();

    await reactivate(item.key);
    expect(list()).toEqual([]);

    graph.deactivateGraph.mockRejectedValueOnce(rejection('ActiveDurationTooShort', 'Too soon.'));
    const message = 'PIM only allows deactivation 5 minutes after activation. Try again shortly.';
    await expect(reactivate(item.key)).rejects.toThrow(message);
    expect(list()).toEqual([expect.objectContaining({ title: 'Reactivate Role r1', message: `Failed: ${message}` })]);
  });

  it('shows the reactivation as a running job from the start, before the activation ends', async () => {
    const item = role('r1');
    await setup({ items: [item], active: [active(item.key)] });
    let seen: Job | undefined;
    graph.deactivateGraph.mockImplementation(async () => {
      seen = await storedJob();
    });

    await reactivate(item.key);

    expect(seen).toMatchObject({ label: 'Reactivate Role r1', running: true, total: 1, keys: [item.key], kind: 'reactivate', results: [] });
    expect(await storedJob()).toMatchObject({
      id: seen!.id,
      startedAt: seen!.startedAt,
      label: 'Reactivate Role r1',
      running: false,
      kind: 'reactivate',
      results: [expect.objectContaining({ key: item.key, status: 'activated' })],
    });
  });

  it('ends the job with the reason when the reactivation stops early', async () => {
    const item = role('r1', {}, { mfa: true });
    await setup({ items: [item], active: [active(item.key)] });
    auth.getToken.mockRejectedValueOnce(new Error('Sign-in was cancelled.'));

    await expect(reactivate(item.key)).rejects.toThrow('Sign-in was cancelled.');

    expect(await storedJob()).toMatchObject({
      label: 'Reactivate Role r1',
      running: false,
      keys: [item.key],
      kind: 'reactivate',
      results: [{ key: item.key, name: 'Role r1', status: 'failed', message: 'Sign-in was cancelled.' }],
    });
  });

  it('fails for an item it does not know, and the queue keeps going', async () => {
    const item = role('r1');
    await setup({ items: [item] });
    const { list } = watchNotices();

    await expect(reactivate('entra:gone:/')).rejects.toThrow('Item or account not found. Refresh and try again.');
    expect(list().at(-1)).toMatchObject({ title: 'Reactivate activation', message: 'Failed: Item or account not found. Refresh and try again.' });

    expect((await activateMany([input(item)], 'Role r1'))[0].status).toBe('activated');
  });
});

describe('settleInterruptedJob', () => {
  const STOPPED = 'Stopped before it finished. Refresh to see what is active.';
  const job = (overrides: Partial<Job> = {}): Job => ({
    id: 'old',
    label: 'Two roles',
    running: true,
    startedAt: new Date(Date.now() - 60_000).toISOString(),
    total: 2,
    keys: ['entra:r1:/', 'entra:r2:/'],
    kind: 'activate',
    results: [],
    ...overrides,
  });

  it('closes a job an earlier service worker left running, failing the items without a result', async () => {
    await setup({ items: [role('r1'), role('r2')] });
    const done = { key: 'entra:r1:/', name: 'Role r1', status: 'activated' as const };
    const old = job({ results: [done] });
    await fakeBrowser.storage.local.set({ job: old });

    await settleInterruptedJob();

    expect(await storedJob()).toEqual({
      ...old,
      running: false,
      results: [done, { key: 'entra:r2:/', name: 'Role r2', status: 'failed', message: STOPPED }],
    });
  });

  it('names an item it no longer knows by its key, and closes jobs saved without keys', async () => {
    await setup();
    await fakeBrowser.storage.local.set({ job: job({ keys: ['entra:gone:/'] }) });
    await settleInterruptedJob();
    expect((await storedJob()).results).toEqual([{ key: 'entra:gone:/', name: 'entra:gone:/', status: 'failed', message: STOPPED }]);

    await fakeBrowser.storage.local.set({ job: job({ keys: undefined }) });
    await settleInterruptedJob();
    expect(await storedJob()).toMatchObject({ running: false, results: [] });
  });

  it('leaves a finished job, or no job at all, alone', async () => {
    const set = vi.spyOn(fakeBrowser.storage.local, 'set');
    await settleInterruptedJob();
    expect(set).not.toHaveBeenCalled();
    expect(await storedJob()).toBeUndefined();

    const finished = job({ running: false });
    await fakeBrowser.storage.local.set({ job: finished });
    set.mockClear();
    await settleInterruptedJob();
    expect(set).not.toHaveBeenCalled();
    expect(await storedJob()).toEqual(finished);
  });

  it('leaves alone a job that starts while it reads the stored one', async () => {
    const item = role('r1');
    await setup({ items: [item] });
    await fakeBrowser.storage.local.set({ job: job() });
    const read = deferred<void>();
    const get = fakeBrowser.storage.local.get.bind(fakeBrowser.storage.local);
    vi.spyOn(fakeBrowser.storage.local, 'get').mockImplementationOnce((async (keys: never) => {
      await read.promise;
      return get(keys);
    }) as never);
    const gate = deferred<{ id: string; status: string }>();
    graph.activateGraph.mockImplementationOnce(() => gate.promise);

    const settling = settleInterruptedJob();
    const run = activateMany([input(item)], 'Role r1');
    await vi.waitFor(() => expect(graph.activateGraph).toHaveBeenCalled());
    read.resolve();
    await settling;

    expect(await storedJob()).toMatchObject({ label: 'Role r1', running: true, results: [] });
    gate.resolve({ id: 'request-1', status: 'Provisioned' });
    expect((await run)[0].status).toBe('activated');
    expect(await storedJob()).toMatchObject({ label: 'Role r1', running: false });
  });
});

describe('presets', () => {
  const preset = (overrides: Partial<Preset> = {}): Preset => ({ id: 'p1', name: 'Morning', itemKeys: [], slot: 1, ...overrides });

  it('activates the items of a preset with its own template', async () => {
    const a = role('r1');
    const b = group('g1');
    await setup({ items: [a, b] });
    await fakeBrowser.storage.sync.set({ presets: [preset({ itemKeys: [a.key, 'entra:gone:/', b.key], template: '{preset}: {role}' })] });

    const results = await runPreset('p1');

    expect(results.map((r) => [r.key, r.status])).toEqual([
      [a.key, 'activated'],
      [b.key, 'activated'],
    ]);
    expect(graph.activateGraph.mock.calls.map(([r]) => r.justification)).toEqual(['Morning: Role r1', 'Morning: Group g1']);
    expect((await storedJob()).label).toBe('Morning');
  });

  it('falls back to the global template', async () => {
    const a = role('r1');
    await setup({ items: [a], settings: { template: 'Global {role}' } });
    await fakeBrowser.storage.sync.set({ presets: [preset({ itemKeys: [a.key], template: '' })] });
    await runPreset('p1');
    expect(graph.activateGraph.mock.calls[0][0].justification).toBe('Global Role r1');
  });

  it('loads the items first when there is no snapshot yet', async () => {
    const a = role('r1');
    await setup({ items: [a], stored: false });
    await fakeBrowser.storage.sync.set({ presets: [preset({ itemKeys: [a.key] })] });
    expect((await runPreset('p1'))[0].status).toBe('activated');
  });

  it('explains why a preset cannot run', async () => {
    await setup({ items: [role('r1')], signedIn: false });
    await expect(runPreset('p1')).rejects.toThrow('Preset not found.');
    await fakeBrowser.storage.sync.set({ presets: [preset({ itemKeys: ['entra:gone:/'] })] });
    await expect(runPreset('p1')).rejects.toThrow('Sign in to M365 PIM Manager first.');
    await fakeBrowser.storage.local.set({ account: ACCOUNT });
    await expect(runPreset('p1')).rejects.toThrow('None of the items in Morning are eligible.');
    expect(graph.activateGraph).not.toHaveBeenCalled();
  });

  it('runs the preset assigned to a shortcut slot', async () => {
    const a = role('r1');
    await setup({ items: [a] });
    await fakeBrowser.storage.sync.set({
      presets: [preset({ id: 'p1', slot: 1 }), preset({ id: 'p2', name: 'Admin', slot: 2, itemKeys: [a.key] })],
    });
    await runPresetSlot(2);
    expect(graph.activateGraph).toHaveBeenCalledTimes(1);
    expect((await storedJob()).label).toBe('Admin');
  });

  it('says when no preset is assigned to a shortcut slot', async () => {
    await runPresetSlot(3);
    expect(fakeBrowser.notifications.getAllCreateOptions()['slot|3']).toMatchObject({
      title: 'M365 PIM Manager',
      message: 'No preset is assigned to shortcut slot 3.',
    });
  });
});
