/**
 * Desktop notifications and their texts. Activations started from a keyboard shortcut or a
 * notification button have no window to show progress in, so the notification is the feedback.
 */
import { browser } from 'wxt/browser';
import type { ActivationResult, ActivationStatus, Job } from './model';
import { formatClock, formatMinutes } from './format';

export interface NotifyOptions {
  buttons?: { title: string }[];
  /** No sound, for a progress notice that the result replaces a moment later. */
  silent?: boolean;
}

/**
 * Shows a desktop notification. A second call with the same id replaces the first one, which is
 * how the result of an activation takes the place of its progress notice. Returns false when the
 * browser refused to show it.
 */
export async function notify(id: string, title: string, message: string, opts: NotifyOptions = {}): Promise<boolean> {
  try {
    await browser.notifications.create(id, {
      type: 'basic',
      iconUrl: browser.runtime.getURL('/icon/128.png'),
      title,
      message,
      priority: 1,
      ...(opts.buttons?.length ? { buttons: opts.buttons } : {}),
      ...(opts.silent ? { silent: true } : {}),
    });
    return true;
  } catch (e) {
    console.warn('Could not show a notification', e);
    return false;
  }
}

const TEST_PREFIX = 'test|';

export function isTestNotification(id: string): boolean {
  return id.startsWith(TEST_PREFIX);
}

/**
 * Shows a sample notification. Fails when notifications are blocked for the extension.
 *
 * Every test gets a new id. With a fixed id, a second test only updated the first one, which
 * Windows keeps in its notification center, so nothing appeared on screen.
 */
export async function sendTestNotification(now = Date.now()): Promise<void> {
  const level = await browser.notifications.getPermissionLevel().catch(() => 'granted');
  if (level === 'denied') {
    throw new Error('Notifications are blocked for this extension. Allow them in the browser settings and try again.');
  }
  // Earlier tests would otherwise pile up in the notification center.
  const open = await browser.notifications.getAll().catch(() => ({}));
  await Promise.all(Object.keys(open).filter(isTestNotification).map((id) => browser.notifications.clear(id).catch(() => false)));
  const shown = await notify(
    `${TEST_PREFIX}${now}`,
    'M365 PIM Manager',
    'Notifications work. You get one like this when an activation starts and when it finishes.',
  );
  if (!shown) throw new Error('The browser did not show the notification.');
}

export function jobNotificationId(jobId: string): string {
  return `job|${jobId}`;
}

/** Joins names as "A", "A and B" or "A, B, C and 2 more". */
export function listNames(names: string[], max = 3): string {
  if (names.length > max) return `${names.slice(0, max).join(', ')} and ${names.length - max} more`;
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** Message of the notice shown while an activation runs. */
export function startMessage(label: string, names: string[], signInLikely: boolean): string {
  const self = names.length === 0 || (names.length === 1 && names[0] === label);
  const what = self ? 'Requesting activation...' : `Requesting activation of ${listNames(names)}...`;
  return signInLikely ? `${what} A sign-in window may open first.` : what;
}

/** Message of the notice shown while a reactivation ends the current activation. */
export function reactivateMessage(signInLikely: boolean): string {
  const what = 'Ending the current activation to start a new one...';
  return signInLikely ? `${what} A sign-in window may open first.` : what;
}

function activeFor(r: ActivationResult, now: number): string {
  const parts: string[] = [];
  if (r.durationMinutes) parts.push(`for ${formatMinutes(r.durationMinutes)}`);
  if (r.endDateTime) parts.push(`until ${formatClock(r.endDateTime, now)}`);
  return parts.join(', ');
}

/** One result as a sentence, for a job with a single item named like the job. */
function sentence(r: ActivationResult, now: number): string {
  switch (r.status) {
    case 'activated': {
      const when = activeFor(r, now);
      return when ? `Active ${when}.` : 'Active.';
    }
    case 'pending':
      return 'Waiting for approval.';
    case 'skipped':
      return 'Already active.';
    case 'failed':
      return `Failed: ${r.message ?? 'unknown error'}`;
  }
}

/** One result as a line that starts with the item name. */
function line(r: ActivationResult, now: number): string {
  switch (r.status) {
    case 'activated': {
      const when = activeFor(r, now);
      return `${r.name}: active${when ? ` ${when}` : ''}`;
    }
    case 'pending':
      return `${r.name}: waiting for approval`;
    case 'skipped':
      return `${r.name}: already active`;
    case 'failed':
      return `${r.name}: failed. ${r.message ?? 'Unknown error.'}`;
  }
}

const COUNT_LABEL: Record<ActivationStatus, string> = {
  activated: 'activated',
  pending: 'waiting for approval',
  skipped: 'already active',
  failed: 'failed',
};

/** Problems first, so they are visible when the notification cuts the text off. */
const LINE_ORDER: ActivationStatus[] = ['failed', 'pending', 'activated', 'skipped'];
const MAX_LINES = 3;

/** Message of the notification shown when an activation finished. */
export function resultMessage(job: Pick<Job, 'label' | 'results'>, now = Date.now()): string {
  const { results } = job;
  if (results.length === 0) return 'Nothing to activate.';
  if (results.length === 1) {
    const [r] = results;
    return r.name === job.label ? sentence(r, now) : line(r, now);
  }
  const counts = (Object.keys(COUNT_LABEL) as ActivationStatus[])
    .map((s) => [s, results.filter((r) => r.status === s).length] as const)
    .filter(([, n]) => n > 0)
    .map(([s, n]) => `${n} ${COUNT_LABEL[s]}`);
  const sorted = [...results].sort((a, b) => LINE_ORDER.indexOf(a.status) - LINE_ORDER.indexOf(b.status));
  const lines = sorted.slice(0, MAX_LINES).map((r) => line(r, now));
  if (sorted.length > MAX_LINES) lines.push(`and ${sorted.length - MAX_LINES} more`);
  return [`${counts.join(', ')}.`, ...lines].join('\n');
}

/** Message of the reminder shown shortly before an activation ends. */
export function expiryMessage(name: string, endDateTime: string | null | undefined, now = Date.now()): string {
  if (!endDateTime) return `${name} expires soon.`;
  const left = Math.max(0, Math.round((new Date(endDateTime).getTime() - now) / 60_000));
  return `${name} ends in ${formatMinutes(left)}, at ${formatClock(endDateTime, now)}.`;
}

/** Message of the notification shown when a request that waited for approval became active. */
export function approvedMessage(name: string, endDateTime: string | null | undefined, now = Date.now()): string {
  return endDateTime ? `${name} is now active, until ${formatClock(endDateTime, now)}.` : `${name} is now active.`;
}
