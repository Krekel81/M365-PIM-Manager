/** Formats minutes as "8h", "1h 30m" or "45m". */
export function formatMinutes(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  if (h && m) return `${h}h ${m}m`;
  return h ? `${h}h` : `${m}m`;
}

/** Time left until an ISO date, for example "2h 10m left". */
export function timeLeft(end: string | null, now: number): string {
  if (!end) return 'Permanent';
  const minutes = Math.max(0, Math.round((new Date(end).getTime() - now) / 60000));
  if (minutes === 0) return 'Ending';
  return `${formatMinutes(minutes)} left`;
}

/** Duration choices up to the policy maximum. */
export function durationOptions(max: number): number[] {
  const steps = [30, 60, 120, 180, 240, 360, 480, 600, 720, 1440];
  const list = steps.filter((s) => s < max);
  list.push(max);
  return list;
}

export function shortcutsUrl(): string {
  return navigator.userAgent.includes('Edg/') ? 'edge://extensions/shortcuts' : 'chrome://extensions/shortcuts';
}
