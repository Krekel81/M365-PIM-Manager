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
} from './api/graph';
import { ApiError } from './api/http';
import { classifyActivationError, classifyRequestStatus, fallbackDurations, learnFromProblem } from './api/policy';
import {
  authContextClaims,
  cachedClaims,
  getAccount,
  getToken,
  InteractionRequiredError,
  mfaClaims,
  type TokenOptions,
} from './auth/tokens';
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
import { activationInput, reactivationInput } from './inputs';
import {
  approvedMessage,
  expiryMessage,
  jobNotificationId,
  notify,
  reactivateMessage,
  resultMessage,
  startMessage,
} from './notifications';
import { DEFAULT_SETTINGS, loadSyncState, type Settings } from './settings';
import { sortItems } from './sorting';
import { withMarker } from './template';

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

let refreshing: { run: Promise<Snapshot>; force: boolean } | null = null;

/**
 * Reloads eligible items and active assignments. Policies are reloaded at most once an hour unless
 * forced. Calls during a refresh share it, and a forced call during a normal one runs again
 * afterwards so the policy reload it asked for is not skipped.
 */
export function refresh(force = false): Promise<Snapshot> {
  if (refreshing && (refreshing.force || !force)) return refreshing.run;
  if (refreshing) return refreshing.run.catch(() => undefined).then(() => refresh(true));
  const current = { run: doRefresh(force), force };
  refreshing = current;
  current.run
    .finally(() => {
      if (refreshing === current) refreshing = null;
    })
    .catch(() => undefined);
  return current.run;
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
  const failed: ItemKind[] = [];
  let needsSignIn = false;
  results.forEach((r, i) => {
    const kind = sources[i][0];
    if (r.status === 'fulfilled') {
      items.push(...r.value.items);
      active.push(...r.value.active);
      return;
    }
    failed.push(kind);
    if (r.reason instanceof InteractionRequiredError) needsSignIn = true;
    else errors[kind] = errorText(r.reason);
  });

  // Keep the previous data of a source that failed, so a hiccup or an expired session does not
  // empty the list.
  const previous = await getSnapshot();
  for (const kind of failed) {
    const kept = previous?.items.filter((i) => i.kind === kind) ?? [];
    const keys = new Set(kept.map((i) => i.key));
    items.push(...kept);
    active.push(...(previous?.active.filter((a) => keys.has(a.key)) ?? []));
  }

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
  const pendingKeys = (s: Snapshot) => new Set(s.active.filter((a) => a.state === 'pending').map((a) => a.key));
  const wasPending = pendingKeys(before);
  const stillPending = pendingKeys(after);
  const done = new Set<string>();
  for (const a of after.active) {
    if (a.state !== 'active' || a.permanent || done.has(a.key)) continue;
    if (!wasPending.has(a.key) || stillPending.has(a.key)) continue;
    done.add(a.key);
    const item = after.items.find((i) => i.key === a.key);
    await notify(`approved|${a.key}`, 'Request approved', approvedMessage(item?.name ?? 'Your request', a.endDateTime));
  }
}

async function scheduleAlarms(snapshot: Snapshot): Promise<void> {
  const { settings } = await loadSyncState();
  const existing = await browser.alarms.getAll();
  for (const a of existing) if (a.name.startsWith('expiry|')) await browser.alarms.clear(a.name);
  if (settings.notifyBeforeMinutes > 0) {
    for (const a of snapshot.active) {
      if (a.state !== 'active' || a.permanent || !a.endDateTime) continue;
      const when = new Date(a.endDateTime).getTime() - settings.notifyBeforeMinutes * 60_000;
      if (when > Date.now()) await browser.alarms.create(`expiry|${a.key}`, { when });
    }
  }
  if (!snapshot.active.some((a) => a.state === 'pending')) await browser.alarms.clear('poll');
  // Creating it again would push its first run back by a minute every time.
  else if (!existing.some((a) => a.name === 'poll')) await browser.alarms.create('poll', { periodInMinutes: 1 });
}

/** Schedules the expiry reminders again, for example after the reminder setting changed. */
export async function rescheduleAlarms(): Promise<void> {
  const snapshot = await getSnapshot();
  if (snapshot) await scheduleAlarms(snapshot);
}

/** Removes expiry reminders and approval polling, for example after signing out. */
export async function clearActivityAlarms(): Promise<void> {
  for (const a of await browser.alarms.getAll()) {
    if (a.name.startsWith('expiry|') || a.name === 'poll') await browser.alarms.clear(a.name);
  }
}

/** Shows the reminder for an activation that ends soon, with a Reactivate button. */
export async function notifyExpiry(key: string): Promise<void> {
  const [snapshot, { settings }] = await Promise.all([getSnapshot(), loadSyncState()]);
  if (settings.notifyBeforeMinutes <= 0) return;
  const entry = snapshot?.active.find((a) => a.key === key && a.state === 'active' && !a.permanent && a.endDateTime);
  // Deactivated or ended since the reminder was scheduled, for example while the computer slept.
  if (!snapshot || !entry?.endDateTime || new Date(entry.endDateTime).getTime() <= Date.now()) return;
  const name = snapshot.items.find((i) => i.key === key)?.name ?? 'An activation';
  await notify(`expiry|${key}`, 'Activation ending soon', expiryMessage(name, entry.endDateTime), {
    buttons: [{ title: 'Reactivate' }, { title: 'Dismiss' }],
  });
}

/** Keeps the service worker alive during long work such as waiting for the user to sign in. */
function keepAlive(): () => void {
  const timer = setInterval(() => void browser.runtime.getPlatformInfo(), 20_000);
  return () => clearInterval(timer);
}

async function setJob(job: Job): Promise<void> {
  await browser.storage.local.set({ job });
}

/** Counts the jobs this service worker started, see settleInterruptedJob. */
let jobsStarted = 0;

async function startJob(job: Job): Promise<void> {
  jobsStarted++;
  await setJob(job);
}

/**
 * Closes a job that an earlier service worker left running when it stopped, so the UI does not
 * wait for it forever. Call it when the service worker starts. A job this one started meanwhile is
 * left alone.
 */
export async function settleInterruptedJob(): Promise<void> {
  const before = jobsStarted;
  const [stored, snapshot] = await Promise.all([browser.storage.local.get('job'), getSnapshot()]);
  const job = stored.job as Job | undefined;
  if (!job?.running || jobsStarted !== before) return;
  const done = new Set(job.results.map((r) => r.key));
  for (const key of job.keys ?? []) {
    if (done.has(key)) continue;
    const name = snapshot?.items.find((i) => i.key === key)?.name ?? key;
    job.results.push({ key, name, status: 'failed', message: 'Stopped before it finished. Refresh to see what is active.' });
  }
  job.running = false;
  await setJob(job);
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
  const text = { text: opts.justification ?? opts.template, presetName: opts.presetName, ticketNumber: opts.ticketNumber };
  const out: ActivationInput[] = [];
  for (const key of keys) {
    const item = snapshot?.items.find((i) => i.key === key);
    if (item) out.push(activationInput(item, sync, account, text));
  }
  return out;
}

function needsStepUp(item: EligibleItem): boolean {
  return item.requirements.mfa || !!item.requirements.authContext;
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

/**
 * Token options for a request that may need a step-up, in a run that started at `since`. MFA, once
 * done, holds for the whole sign-in session, as it does in PIM itself. A token for an authentication
 * context only serves the run that got it: Conditional Access can want a sign-in every time, and
 * Entra can only ask for one when the extension asks it for a new token.
 */
function stepUp(claims: string | undefined, since: number): TokenOptions {
  return { claims, interactive: true, freshSince: claims && claims !== mfaClaims() ? since : undefined };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Activates one item, learning requirements from errors and stepping up when needed. `since` is
 * when the run started, see stepUp. `afterDeactivate` retries a few times when PIM still reports
 * the old activation.
 */
async function activateOne(
  item: EligibleItem,
  input: ActivationInput,
  principalId: string,
  since: number,
  afterDeactivate = false,
): Promise<ActivationResult> {
  const base = { key: item.key, name: item.name };
  let req = item.requirements;
  let activeRetries = afterDeactivate ? 3 : 0;
  let signedInAgain = false;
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
      const started = Date.now();
      const outcome = await activateGraph(
        {
          principalId,
          item,
          justification: input.justification,
          durationMinutes: duration,
          ticketNumber: input.ticketNumber,
          ticketSystem: input.ticketSystem,
        },
        stepUp(claims, since),
      );
      if (shortened && req.source !== 'policy') {
        await learn({ ...req, maxDurationMinutes: duration, source: 'learned' });
      }
      switch (classifyRequestStatus(outcome?.status)) {
        case 'pending':
          return { ...base, status: 'pending', message: 'Waiting for approval.' };
        case 'failed':
          return { ...base, status: 'failed', message: `PIM answered with status ${outcome.status}.` };
        default:
          return {
            ...base,
            status: 'activated',
            durationMinutes: duration,
            endDateTime: new Date(started + duration * 60_000).toISOString(),
          };
      }
    } catch (e) {
      if (!(e instanceof ApiError)) return { ...base, status: 'failed', message: errorText(e) };
      const problem = classifyActivationError(e.code, e.message, e.authenticate);
      switch (problem.kind) {
        case 'authContext': {
          const value = problem.claimValue ?? req.authContext;
          const next = value ? authContextClaims(value) : undefined;
          if (!next) return { ...base, status: 'failed', message: e.message };
          if (next === claims) {
            // The token already asked for this context, so PIM wants a newer sign-in. Ask Entra once more.
            if (signedInAgain) return { ...base, status: 'failed', message: e.message };
            signedInAgain = true;
            since = Date.now();
            continue;
          }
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

function uniqueByKey(inputs: ActivationInput[]): ActivationInput[] {
  const seen = new Set<string>();
  return inputs.filter((i) => {
    if (seen.has(i.key)) return false;
    seen.add(i.key);
    return true;
  });
}

interface RunOptions {
  /** The items were just deactivated, so the cached snapshot may still show them as active. */
  reactivate?: boolean;
  /** The job a reactivation already started. Its notice and banner carry on with this run. */
  job?: Pick<Job, 'id' | 'startedAt'>;
}

async function runActivation(requested: ActivationInput[], label: string, opts: RunOptions = {}): Promise<ActivationResult[]> {
  const stop = keepAlive();
  const inputs = uniqueByKey(requested);
  const job: Job = {
    id: opts.job?.id ?? crypto.randomUUID(),
    label,
    running: true,
    startedAt: opts.job?.startedAt ?? new Date().toISOString(),
    total: inputs.length,
    keys: inputs.map((i) => i.key),
    kind: opts.reactivate ? 'reactivate' : 'activate',
    results: [],
  };
  let settings: Settings = DEFAULT_SETTINGS;
  let snapshot: Snapshot | null = null;
  const nameOf = (key: string) => snapshot?.items.find((i) => i.key === key)?.name ?? key;
  try {
    await startJob(job);
    [settings, snapshot] = await Promise.all([loadSyncState().then((s) => s.settings), getSnapshot()]);
    const account = await getAccount();
    if (!account) throw new InteractionRequiredError('Sign in first.');
    if (settings.notifyOnActivation && inputs.length > 0) await notifyStart(job, inputs, snapshot);
    // Make sure the base Graph token exists before asking for step-ups.
    await getToken();
    const snap = snapshot ?? (await refresh());
    snapshot = snap;
    const since = Date.parse(job.startedAt);
    const byKey = new Map(snap.items.map((i) => [i.key, i]));
    const ordered = [...inputs].sort((a, b) => claimOrder(byKey.get(a.key)) - claimOrder(byKey.get(b.key)));
    const lastInputs = ((await browser.storage.local.get('lastInputs')).lastInputs ?? {}) as Record<string, ActivationInput>;

    for (const input of ordered) {
      const item = byKey.get(input.key);
      let result: ActivationResult;
      if (!item) result = { key: input.key, name: input.key, status: 'failed', message: 'No longer eligible.' };
      else if (opts.reactivate) {
        result = await activateOne(item, input, account.oid, since, true);
        if (result.status === 'failed') result.message = `Deactivated, but activating again failed: ${result.message ?? 'unknown error'}`;
      } else if (snap.active.some((a) => a.key === item.key && isActiveNow(a)))
        result = { key: item.key, name: item.name, status: 'skipped', message: 'Already active.' };
      else if (snap.active.some((a) => a.key === item.key && a.state === 'pending'))
        result = { key: item.key, name: item.name, status: 'pending', message: 'A request is already waiting for approval.' };
      else result = await activateOne(item, input, account.oid, since);
      if (result.status === 'activated' || result.status === 'pending') lastInputs[input.key] = input;
      job.results.push(result);
      await setJob(job);
    }
    await browser.storage.local.set({ lastInputs });
  } catch (e) {
    const done = new Set(job.results.map((r) => r.key));
    for (const input of inputs) {
      if (!done.has(input.key)) job.results.push({ key: input.key, name: nameOf(input.key), status: 'failed', message: errorText(e) });
    }
  }
  try {
    await setJob(job).catch(() => undefined);
    // Report before refreshing, which can take a few seconds.
    await notifyResult(job, settings.notifyOnActivation);
    await refresh().catch(() => undefined);
  } finally {
    // The job ends once the list shows its outcome, so the UI keeps its spinners until then.
    job.running = false;
    await setJob(job).catch(() => undefined);
    stop();
  }
  return job.results;
}

function claimOrder(item: EligibleItem | undefined): number {
  if (!item) return 0;
  const ac = item.requirements.authContext;
  return ac ? 2 + Number(ac.replace(/\D/g, '')) : item.requirements.mfa ? 1 : 0;
}

/** Progress notice, so an activation started from a shortcut is visibly under way. */
async function notifyStart(job: Job, inputs: ActivationInput[], snapshot: Snapshot | null): Promise<void> {
  const items = inputs.map((input) => snapshot?.items.find((i) => i.key === input.key));
  const names = inputs.map((input, n) => items[n]?.name ?? input.key);
  const signIn = items.some((i) => !!i && needsStepUp(i));
  await notify(jobNotificationId(job.id), job.label, startMessage(job.label, names, signIn), { silent: true });
}

/** Replaces the progress notice with the outcome. With notifications turned off, only failures show. */
async function notifyResult(job: Job, enabled: boolean): Promise<void> {
  if (!enabled && !job.results.some((r) => r.status === 'failed')) return;
  await notify(jobNotificationId(job.id), job.label, resultMessage(job));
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
  running = running.catch(() => []).then(() => runReactivation(key));
  return running;
}

async function runReactivation(key: string): Promise<ActivationResult[]> {
  const [snapshot, { settings }] = await Promise.all([getSnapshot(), loadSyncState()]);
  const item = snapshot?.items.find((i) => i.key === key);
  const label = `Reactivate ${item?.name ?? 'activation'}`;
  // Shown from the start, so the UI marks the item as busy during the sign-in and the deactivation too.
  const job: Job = {
    id: crypto.randomUUID(),
    label,
    running: true,
    startedAt: new Date().toISOString(),
    total: 1,
    keys: [key],
    kind: 'reactivate',
    results: [],
  };
  const stop = keepAlive();
  let input: ActivationInput;
  try {
    await startJob(job);
    if (settings.notifyOnActivation) {
      await notify(jobNotificationId(job.id), label, reactivateMessage(!!item && needsStepUp(item)), { silent: true });
    }
    input = (await prepareReactivation(key, Date.parse(job.startedAt))).input;
  } catch (e) {
    job.running = false;
    job.results = [{ key, name: item?.name ?? key, status: 'failed', message: errorText(e) }];
    await setJob(job).catch(() => undefined);
    await notify(jobNotificationId(job.id), label, `Failed: ${errorText(e)}`);
    throw e;
  } finally {
    stop();
  }
  return runActivation([input], label, { reactivate: true, job });
}

/** Prepares a reactivation that started at `since`. The step-up it does serves the activation after it. */
async function prepareReactivation(key: string, since: number): Promise<{ item: EligibleItem; input: ActivationInput }> {
  const { item, account, snapshot } = await itemAndAccount(key);
  const sync = await loadSyncState();
  const lastInputs = ((await browser.storage.local.get('lastInputs')).lastInputs ?? {}) as Record<string, ActivationInput>;
  const input = reactivationInput(item, sync, account, lastInputs[key]);
  if (item.requirements.ticket && !input.ticketNumber) {
    throw new Error(`${item.name} needs a ticket number. Deactivate it and activate it from the dialog instead.`);
  }
  // Finish any step-up sign-in while the current activation still runs, so cancelling it costs nothing.
  await getToken(stepUp(await initialClaims(item), since));
  const current = snapshot.active.find((a) => a.key === key && a.state === 'active' && !a.permanent);
  if (current) await deactivateItem(item, account.oid);
  return { item, input };
}

/** Runs a preset by id: builds the inputs from its template and activates everything in it. */
export async function runPreset(id: string): Promise<ActivationResult[]> {
  const { presets } = await loadSyncState();
  const preset = presets.find((p) => p.id === id);
  if (!preset) throw new Error('Preset not found.');
  if (!(await getAccount())) throw new Error('Sign in to M365 PIM Manager first.');
  if (!(await getSnapshot())) await refresh();
  const inputs = await buildInputs(preset.itemKeys, { template: preset.template || undefined, presetName: preset.name });
  if (inputs.length === 0) throw new Error(`None of the items in ${preset.name} are eligible.`);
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
