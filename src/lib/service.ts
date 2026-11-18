/**
 * Background logic: loading eligible items, activating, deactivating and reactivating. Runs in the
 * service worker so that work continues when the popup closes, for example when a sign-in
 * window takes focus.
 */
import { browser } from 'wxt/browser';
import {
  activateGraph,
  cancelGraphRequest,
  deactivateGraph,
  findActivation,
  loadEntra,
  loadEntraPolicies,
  loadGroupPolicies,
  loadGroups,
  type ActivateRequest,
  type RequestOutcome,
} from './api/graph';
import { ApiError } from './api/http';
import { classifyActivationError, fallbackDurations, learnFromProblem } from './api/policy';
import { authContextClaims, cachedClaims, getAccount, getToken, InteractionRequiredError, mfaClaims } from './auth/tokens';
import { hasMfa } from './auth/jwt';
import type {
  ActivationInput,
  ActivationResult,
  ActiveEntry,
  EligibleItem,
  ItemKind,
  Job,
  Requirements,
  Snapshot,
} from './model';
import { defaultDuration, reactivationInput } from './duration';
import { loadSyncState } from './settings';
import { sortItems } from './sorting';
import { buildJustification, withMarker } from './template';

const POLICY_TTL_MS = 60 * 60 * 1000;

export async function getSnapshot(): Promise<Snapshot | null> {
  return ((await browser.storage.local.get('snapshot')).snapshot as Snapshot | undefined) ?? null;
}

async function getRequirementCache(): Promise<{ at: number; map: Record<string, Requirements> }> {
  const raw = (await browser.storage.local.get('requirements')).requirements as
    | { at: number; map: Record<string, Requirements> }
    | undefined;
  return raw ?? { at: 0, map: {} };
}

async function saveRequirement(key: string, req: Requirements): Promise<void> {
  const cache = await getRequirementCache();
  cache.map[key] = req;
  await browser.storage.local.set({ requirements: cache });
}

function errorText(e: unknown): string {
  if (e instanceof ApiError && e.status === 403) return 'Access denied. Admin consent for the PIM permissions may be missing.';
  return e instanceof Error ? e.message : String(e);
}

let refreshing: Promise<Snapshot> | null = null;

/** Reloads eligible items and active assignments. Policies are reloaded at most once an hour unless forced. */
export function refresh(force = false): Promise<Snapshot> {
  refreshing ??= doRefresh(force).finally(() => (refreshing = null));
  return refreshing;
}

async function doRefresh(force: boolean): Promise<Snapshot> {
  const sources: [ItemKind, () => Promise<{ items: EligibleItem[]; active: ActiveEntry[] }>][] = [
    ['entra', loadEntra],
    ['group', loadGroups],
  ];

  const results = await Promise.allSettled(sources.map(([, load]) => load()));
  const items: EligibleItem[] = [];
  const active: ActiveEntry[] = [];
  const errors: Snapshot['errors'] = {};
  let needsSignIn = false;
  results.forEach((r, i) => {
    const kind = sources[i][0];
    if (r.status === 'fulfilled') {
      items.push(...r.value.items);
      active.push(...r.value.active);
    } else if (r.reason instanceof InteractionRequiredError) {
      needsSignIn = true;
    } else {
      errors[kind] = errorText(r.reason);
    }
  });

  const cache = await getRequirementCache();
  if (force || Date.now() - cache.at > POLICY_TTL_MS) {
    const policies = await Promise.allSettled([loadEntraPolicies(), loadGroupPolicies(items)]);
    const [entra, groups] = policies.map((p) => (p.status === 'fulfilled' ? p.value : new Map<string, Requirements>()));
    for (const item of items) {
      const fromPolicy = item.kind === 'entra' ? entra.get(item.roleDefinitionId.toLowerCase()) : groups.get(item.key);
      if (fromPolicy) cache.map[item.key] = fromPolicy;
    }
    cache.at = Date.now();
    await browser.storage.local.set({ requirements: cache });
  }
  for (const item of items) if (cache.map[item.key]) item.requirements = cache.map[item.key];

  // Keep the previous data for a source that failed, so a hiccup does not empty the list.
  const previous = await getSnapshot();
  if (previous) {
    for (const kind of Object.keys(errors) as ItemKind[]) {
      items.push(...previous.items.filter((i) => i.kind === kind));
      const keys = new Set(previous.items.filter((i) => i.kind === kind).map((i) => i.key));
      active.push(...previous.active.filter((a) => keys.has(a.key)));
    }
  }

  const snapshot: Snapshot = {
    items: sortItems(items),
    active,
    errors,
    needsSignIn,
    loadedAt: new Date().toISOString(),
  };
  await browser.storage.local.set({ snapshot });
  await notifyApprovals(previous, snapshot);
  await scheduleAlarms(snapshot);
  return snapshot;
}

/** Shows a notification when a request that was pending approval became active. */
async function notifyApprovals(before: Snapshot | null, after: Snapshot): Promise<void> {
  if (!before) return;
  const wasPending = new Set(before.active.filter((a) => a.state === 'pending').map((a) => a.key));
  for (const a of after.active) {
    if (a.state !== 'active' || !wasPending.has(a.key)) continue;
    const item = after.items.find((i) => i.key === a.key);
    await notify(`approved|${a.key}`, 'Request approved', `${item?.name ?? 'Your request'} is now active.`);
  }
}

export async function notify(id: string, title: string, message: string, buttons?: { title: string }[]): Promise<void> {
  await browser.notifications
    .create(id, { type: 'basic', iconUrl: browser.runtime.getURL('/icon/128.png'), title, message, buttons, priority: 1 })
    .catch(() => undefined);
}

async function scheduleAlarms(snapshot: Snapshot): Promise<void> {
  const { settings } = await loadSyncState();
  const existing = await browser.alarms.getAll();
  for (const a of existing) if (a.name.startsWith('expiry|')) await browser.alarms.clear(a.name);
  if (settings.notifyBeforeMinutes > 0) {
    for (const a of snapshot.active) {
      if (a.state !== 'active' || a.permanent || !a.endDateTime) continue;
      const when = new Date(a.endDateTime).getTime() - settings.notifyBeforeMinutes * 60_000;
      if (when > Date.now()) browser.alarms.create(`expiry|${a.key}`, { when });
    }
  }
  if (snapshot.active.some((a) => a.state === 'pending')) browser.alarms.create('poll', { periodInMinutes: 1 });
  else await browser.alarms.clear('poll');
}

/** Keeps the service worker alive during long work such as waiting for the user to sign in. */
function keepAlive(): () => void {
  const timer = setInterval(() => void browser.runtime.getPlatformInfo(), 20_000);
  return () => clearInterval(timer);
}

async function setJob(job: Job): Promise<void> {
  await browser.storage.local.set({ job });
}

export interface InputOptions {
  template?: string;
  presetName?: string;
  /** Shared justification text; may contain template variables. */
  justification?: string;
  ticketNumber?: string;
}

/** Builds activation inputs for the given keys from settings, per-item defaults and the template. */
export async function buildInputs(keys: string[], opts: InputOptions = {}): Promise<ActivationInput[]> {
  const [sync, snapshot, account] = await Promise.all([loadSyncState(), getSnapshot(), getAccount()]);
  const { settings } = sync;
  const out: ActivationInput[] = [];
  for (const key of keys) {
    const item = snapshot?.items.find((i) => i.key === key);
    if (!item) continue;
    const text = opts.justification ?? opts.template ?? settings.template;
    out.push({
      key,
      justification: buildJustification(
        text,
        { item, account, preset: opts.presetName, ticket: opts.ticketNumber },
        settings.marker,
        settings.markerPosition,
      ),
      ticketNumber: opts.ticketNumber,
      ticketSystem: settings.ticketSystem || undefined,
      durationMinutes: defaultDuration(item, sync),
    });
  }
  return out;
}

/** Picks the claims to ask for up front, so a known step-up does not cost a failed request first. */
async function initialClaims(item: EligibleItem): Promise<string | undefined> {
  const req = item.requirements;
  if (req.authContext) return authContextClaims(req.authContext);
  if (req.mfa) {
    const claims = await cachedClaims();
    if (!claims || !hasMfa(claims)) return mfaClaims();
  }
  return undefined;
}

function submit(r: ActivateRequest, claims: string | undefined): Promise<RequestOutcome> {
  return activateGraph(r, { claims, interactive: true });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Activates one item, learning requirements from errors and stepping up when needed.
 * `afterDeactivate` retries a few times when PIM still reports the old activation.
 */
async function activateOne(
  item: EligibleItem,
  input: ActivationInput,
  principalId: string,
  afterDeactivate = false,
): Promise<ActivationResult> {
  const base = { key: item.key, name: item.name };
  let req = item.requirements;
  let activeRetries = afterDeactivate ? 3 : 0;
  if (req.ticket && !input.ticketNumber) return { ...base, status: 'failed', message: 'This role needs a ticket number.' };
  if (req.justification && !input.justification.trim()) return { ...base, status: 'failed', message: 'This role needs a justification.' };

  let claims = await initialClaims(item);
  let duration = Math.min(input.durationMinutes, req.maxDurationMinutes);
  const shorter = fallbackDurations(duration);
  let shortened = false;
  const learn = async (next: Requirements) => {
    req = next;
    item.requirements = next;
    await saveRequirement(item.key, next);
  };

  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const outcome = await submit(
        {
          principalId,
          item,
          justification: input.justification,
          durationMinutes: duration,
          ticketNumber: input.ticketNumber,
          ticketSystem: input.ticketSystem,
        },
        claims,
      );
      if (shortened && req.source !== 'policy') {
        await learn({ ...req, maxDurationMinutes: duration });
      }
      const pending = /Pending/i.test(outcome.status);
      return { ...base, status: pending ? 'pending' : 'activated', message: pending ? 'Waiting for approval.' : undefined };
    } catch (e) {
      if (!(e instanceof ApiError)) return { ...base, status: 'failed', message: errorText(e) };
      const problem = classifyActivationError(e.code, e.message, e.authenticate);
      switch (problem.kind) {
        case 'authContext': {
          const value = problem.claimValue ?? req.authContext;
          const next = value ? authContextClaims(value) : undefined;
          if (!next || next === claims) return { ...base, status: 'failed', message: e.message };
          await learn(learnFromProblem(req, { kind: 'authContext', claimValue: value }));
          claims = next;
          continue;
        }
        case 'mfa': {
          await learn(learnFromProblem(req, problem));
          if (claims) return { ...base, status: 'failed', message: e.message };
          claims = mfaClaims();
          continue;
        }
        case 'duration': {
          const next = shorter.shift();
          if (!next) return { ...base, status: 'failed', message: 'The requested duration is longer than the policy allows.' };
          duration = next;
          shortened = true;
          continue;
        }
        case 'justification':
          await learn(learnFromProblem(req, problem));
          return { ...base, status: 'failed', message: 'This role needs a justification.' };
        case 'ticket':
          await learn(learnFromProblem(req, problem));
          return { ...base, status: 'failed', message: 'This role needs a ticket number.' };
        case 'alreadyActive':
          if (activeRetries-- > 0) {
            await sleep(5_000);
            continue;
          }
          return { ...base, status: 'skipped', message: 'Already active.' };
        case 'pendingExists':
          return { ...base, status: 'pending', message: 'A request is already waiting for approval.' };
        default:
          return { ...base, status: 'failed', message: e.message };
      }
    }
  }
  return { ...base, status: 'failed', message: 'Gave up after several attempts.' };
}

function isActiveNow(entry: ActiveEntry): boolean {
  return entry.state === 'active' && (!entry.endDateTime || new Date(entry.endDateTime).getTime() > Date.now());
}

let running: Promise<ActivationResult[]> = Promise.resolve([]);

/** Activates several items one after another. Items that need the same sign-in claims run together. */
export function activateMany(inputs: ActivationInput[], label: string): Promise<ActivationResult[]> {
  running = running.catch(() => []).then(() => runActivation(inputs, label));
  return running;
}

/** `reactivate` means the items were just deactivated, so the cached snapshot may still show them as active. */
async function runActivation(inputs: ActivationInput[], label: string, reactivate = false): Promise<ActivationResult[]> {
  const stop = keepAlive();
  const job: Job = { id: crypto.randomUUID(), label, running: true, startedAt: new Date().toISOString(), total: inputs.length, results: [] };
  await setJob(job);
  try {
    const account = await getAccount();
    if (!account) throw new InteractionRequiredError('Sign in first.');
    // Make sure the base Graph token exists before asking for step-ups.
    await getToken();
    const snapshot = (await getSnapshot()) ?? (await refresh());
    const byKey = new Map(snapshot.items.map((i) => [i.key, i]));
    const ordered = [...inputs].sort((a, b) => claimOrder(byKey.get(a.key)) - claimOrder(byKey.get(b.key)));
    const lastInputs = ((await browser.storage.local.get('lastInputs')).lastInputs ?? {}) as Record<string, ActivationInput>;

    for (const input of ordered) {
      const item = byKey.get(input.key);
      let result: ActivationResult;
      if (!item) result = { key: input.key, name: input.key, status: 'failed', message: 'No longer eligible.' };
      else if (reactivate) {
        result = await activateOne(item, input, account.oid, true);
        if (result.status === 'failed') result.message = `Deactivated, but activating again failed: ${result.message ?? 'unknown error'}`;
      } else if (snapshot.active.some((a) => a.key === item.key && isActiveNow(a)))
        result = { key: item.key, name: item.name, status: 'skipped', message: 'Already active.' };
      else if (snapshot.active.some((a) => a.key === item.key && a.state === 'pending'))
        result = { key: item.key, name: item.name, status: 'pending', message: 'A request is already waiting for approval.' };
      else result = await activateOne(item, input, account.oid);
      if (result.status === 'activated' || result.status === 'pending') lastInputs[input.key] = input;
      job.results.push(result);
      await setJob(job);
    }
    await browser.storage.local.set({ lastInputs });
  } catch (e) {
    for (const input of inputs.slice(job.results.length)) {
      job.results.push({ key: input.key, name: input.key, status: 'failed', message: errorText(e) });
    }
  } finally {
    job.running = false;
    await setJob(job);
    stop();
  }
  await refresh().catch(() => undefined);
  await notifySummary(job);
  return job.results;
}

function claimOrder(item: EligibleItem | undefined): number {
  if (!item) return 0;
  const ac = item.requirements.authContext;
  return ac ? 2 + Number(ac.replace(/\D/g, '')) : item.requirements.mfa ? 1 : 0;
}

async function notifySummary(job: Job): Promise<void> {
  const count = (s: string) => job.results.filter((r) => r.status === s).length;
  const parts = [
    count('activated') && `${count('activated')} activated`,
    count('pending') && `${count('pending')} waiting for approval`,
    count('skipped') && `${count('skipped')} already active`,
    count('failed') && `${count('failed')} failed`,
  ].filter(Boolean);
  const failed = job.results.find((r) => r.status === 'failed');
  const detail = failed ? `\n${failed.name}: ${failed.message ?? 'failed'}` : '';
  await notify(`job|${job.id}`, job.label, `${parts.join(', ')}${detail}`);
}

async function itemAndAccount(key: string) {
  const [snapshot, account] = await Promise.all([getSnapshot(), getAccount()]);
  const item = snapshot?.items.find((i) => i.key === key);
  if (!item || !account) throw new Error('Item or account not found. Refresh and try again.');
  return { item, account, snapshot: snapshot! };
}

async function deactivateItem(item: EligibleItem, principalId: string): Promise<void> {
  const { settings } = await loadSyncState();
  const justification = withMarker(
    `Deactivated ${item.name} via M365 PIM Manager`,
    settings.marker,
    settings.markerPosition,
  );
  try {
    await deactivateGraph(principalId, item, justification);
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    const kind = classifyActivationError(e.code, e.message).kind;
    if (kind === 'tooSoon') throw new Error('PIM only allows deactivation 5 minutes after activation. Try again shortly.');
    if (kind !== 'notFound') throw new Error(`${e.message}${e.code ? ` (${e.code})` : ''}`);
    // PIM could not match the assignment. Ask it what is active right now and act on that.
    const current = await findActivation(item);
    if (!current) return;
    if (!current.principalId || current.principalId === principalId) {
      throw new Error(`PIM could not find the activation to deactivate (${e.code || 'not found'}).`);
    }
    await deactivateGraph(current.principalId, item, justification);
  }
}

export async function deactivate(key: string): Promise<void> {
  const { item, account } = await itemAndAccount(key);
  try {
    await deactivateItem(item, account.oid);
  } finally {
    await refresh().catch(() => undefined);
  }
}

export async function cancelRequest(key: string): Promise<void> {
  const { item, snapshot } = await itemAndAccount(key);
  const pending = snapshot.active.find((a) => a.key === key && a.state === 'pending' && a.requestId);
  if (!pending?.requestId) throw new Error('No pending request found.');
  await cancelGraphRequest(item, pending.requestId);
  await refresh().catch(() => undefined);
}

/**
 * Reactivates an item: deactivates the running activation and activates it again for the item's
 * configured default duration, so the clock starts over. Runs in the same queue as other activations.
 */
export function reactivate(key: string): Promise<ActivationResult[]> {
  running = running.catch(() => []).then(async () => {
    const stop = keepAlive();
    const { item, input } = await prepareReactivation(key).finally(stop);
    return runActivation([input], `Reactivate ${item.name}`, true);
  });
  return running;
}

async function prepareReactivation(key: string): Promise<{ item: EligibleItem; input: ActivationInput }> {
  const { item, account, snapshot } = await itemAndAccount(key);
  const sync = await loadSyncState();
  const lastInputs = ((await browser.storage.local.get('lastInputs')).lastInputs ?? {}) as Record<string, ActivationInput>;
  const base = lastInputs[key] ?? (await buildInputs([key]))[0];
  if (!base) throw new Error('Nothing to reactivate.');
  const input = reactivationInput(item, sync, base);
  if (item.requirements.ticket && !input.ticketNumber) {
    throw new Error(`${item.name} needs a ticket number. Deactivate it and activate it from the dialog instead.`);
  }
  // Finish any step-up sign-in while the current activation still runs, so cancelling it costs nothing.
  await getToken({ claims: await initialClaims(item), interactive: true });
  const current = snapshot.active.find((a) => a.key === key && a.state === 'active' && !a.permanent);
  if (current) await deactivateItem(item, account.oid);
  return { item, input };
}

/** Runs a preset by id: builds the inputs from its template and activates everything in it. */
export async function runPreset(id: string): Promise<ActivationResult[]> {
  const { presets } = await loadSyncState();
  const preset = presets.find((p) => p.id === id);
  if (!preset) throw new Error('Preset not found.');
  if (!(await getSnapshot())) await refresh();
  const inputs = await buildInputs(preset.itemKeys, { template: preset.template || undefined, presetName: preset.name });
  if (inputs.length === 0) {
    await notify(`preset|${id}`, preset.name, 'None of the items in this preset are eligible.');
    return [];
  }
  return activateMany(inputs, preset.name);
}

export async function runPresetSlot(slot: number): Promise<void> {
  const { presets } = await loadSyncState();
  const preset = presets.find((p) => p.slot === slot);
  if (!preset) {
    await notify(`slot|${slot}`, 'M365 PIM Manager', `No preset is assigned to shortcut slot ${slot}.`);
    return;
  }
  await runPreset(preset.id);
}
