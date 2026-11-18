import { formatMinutes } from '@/lib/format';

export { formatClock, formatMinutes } from '@/lib/format';

/** Time left until an ISO date, for example "2h 10m left". */
export function timeLeft(end: string | null, now: number): string {
  if (!end) return 'Permanent';
  const minutes = Math.max(0, Math.round((new Date(end).getTime() - now) / 60000));
  if (minutes === 0) return 'Ending';
  return `${formatMinutes(minutes)} left`;
}

const DURATION_STEPS = [30, 60, 120, 180, 240, 360, 480, 600, 720, 1440];

/**
 * Duration choices up to the policy maximum. `include` adds a value that is not one of the steps,
 * such as a saved default of 90 minutes, so the dialog can preselect it.
 */
export function durationOptions(max: number, include?: number): number[] {
  const list = DURATION_STEPS.filter((s) => s < max);
  if (include && include > 0 && include < max && !list.includes(include)) list.push(include);
  list.push(max);
  return list.sort((a, b) => a - b);
}

function isEdge(userAgent: string): boolean {
  return userAgent.includes('Edg/');
}

export function shortcutsUrl(userAgent = navigator.userAgent): string {
  return isEdge(userAgent) ? 'edge://extensions/shortcuts' : 'chrome://extensions/shortcuts';
}

/** Where to look when notifications do not show up, for the user's system and browser. */
export function notificationHint(userAgent = navigator.userAgent): string {
  const browserName = isEdge(userAgent) ? 'Microsoft Edge' : 'Google Chrome';
  if (/Windows/i.test(userAgent)) {
    return `Nothing showing up? In Windows Settings, open System > Notifications, make sure ${browserName} is allowed and turn off Do not disturb.`;
  }
  if (/Mac OS X|Macintosh/i.test(userAgent)) {
    return `Nothing showing up? In System Settings, open Notifications, select ${browserName} and allow notifications. Also check Focus.`;
  }
  return `Nothing showing up? Check that your system allows notifications from ${browserName}.`;
}
