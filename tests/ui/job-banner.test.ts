import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { flushSync } from 'svelte';
import JobBanner from '@/ui/components/JobBanner.svelte';
import { formatClock } from '@/lib/format';
import type { Job } from '@/lib/model';
import { app } from '@/ui/state.svelte';
import { cleanup, render, resetApp, text } from '../helpers/ui';

function job(overrides: Partial<Job> = {}): Job {
  return {
    id: 'job-1',
    label: 'Global Administrator',
    running: true,
    startedAt: new Date().toISOString(),
    total: 1,
    results: [],
    ...overrides,
  };
}

describe('JobBanner', () => {
  beforeEach(resetApp);
  afterEach(cleanup);

  it('shows nothing without a job', () => {
    const { target } = render(JobBanner);
    expect(target.querySelector('.job')).toBeNull();
  });

  it('shows progress and the sign-in hint while running, with nothing to dismiss', () => {
    app.job = job({ total: 3, results: [{ key: 'a', name: 'A', status: 'activated' }] });
    const { target } = render(JobBanner);
    expect(text(target)).toContain('Working 1/3...');
    expect(text(target)).toContain('A sign-in window may open');
    expect(target.querySelector('button')).toBeNull();
  });

  it('lists the results so far, with the end time for an activation and the message otherwise', () => {
    const end = new Date(Date.now() + 2 * 3_600_000).toISOString();
    app.job = job({
      total: 4,
      results: [
        { key: 'a', name: 'Role A', status: 'activated', endDateTime: end, message: 'ignored' },
        { key: 'b', name: 'Role B', status: 'pending', message: 'Waiting for approval.' },
        { key: 'c', name: 'Role C', status: 'failed', message: 'Denied by policy.' },
      ],
    });
    const { target } = render(JobBanner);
    const rows = [...target.querySelectorAll('li')];
    expect(rows.map((r) => r.className)).toEqual(['activated', 'pending', 'failed']);
    expect(text(rows[0])).toBe(`Activated Role A Until ${formatClock(end, app.now)}`);
    expect(text(rows[1])).toBe('Waiting for approval Role B Waiting for approval.');
    expect(text(rows[2])).toBe('Failed Role C Denied by policy.');
    expect(text(target.querySelector('.progress')!)).toBe('Working 3/4...');
  });

  it('leaves out the result list until the first result is in', () => {
    app.job = job({ total: 2 });
    const { target } = render(JobBanner);
    expect(target.querySelector('.job')).not.toBeNull();
    expect(target.querySelector('ul')).toBeNull();
  });

  it('shows nothing for a finished job, whose result the notification gives', () => {
    app.job = job({ running: false, results: [{ key: 'a', name: 'A', status: 'activated' }] });
    const { target } = render(JobBanner);
    expect(target.querySelector('.job')).toBeNull();
  });

  it('shows nothing for a failed job either', () => {
    app.job = job({ running: false, results: [{ key: 'a', name: 'A', status: 'failed', message: 'Denied.' }] });
    const { target } = render(JobBanner);
    expect(target.querySelector('.job')).toBeNull();
  });

  it('disappears once the job ends and comes back for the next one', () => {
    app.job = job();
    const { target } = render(JobBanner);
    expect(target.querySelector('.job')).not.toBeNull();
    app.job = job({ running: false, results: [{ key: 'a', name: 'A', status: 'activated' }] });
    flushSync();
    expect(target.querySelector('.job')).toBeNull();
    app.job = job({ id: 'job-2', label: 'Helpdesk' });
    flushSync();
    expect(text(target.querySelector('.job-head')!)).toBe('Helpdesk Working 0/1...');
  });

  it('keeps showing an old job while it still runs', () => {
    app.job = job({ startedAt: new Date(Date.now() - 30 * 60_000).toISOString() });
    const { target } = render(JobBanner);
    expect(target.querySelector('.job')).not.toBeNull();
  });

  it('shows a spinner next to the progress while running', () => {
    app.job = job({ total: 2 });
    const { target } = render(JobBanner);
    const progress = target.querySelector('.progress');
    expect(progress?.getAttribute('role')).toBe('status');
    expect(progress?.querySelector('.spinner')).not.toBeNull();
    expect(text(progress!)).toBe('Working 0/2...');
  });

  it('says it updates the list once every item has a result', () => {
    app.job = job({ results: [{ key: 'a', name: 'A', status: 'activated' }] });
    const { target } = render(JobBanner);
    expect(text(target.querySelector('.progress')!)).toBe('Updating the list...');
  });

  it('says Reactivating while a reactivation runs', () => {
    app.job = job({ kind: 'reactivate', keys: ['a'] });
    const { target } = render(JobBanner);
    expect(text(target.querySelector('.progress')!)).toBe('Reactivating...');
  });

  it('gives up on a job that claims to have run for over an hour', () => {
    app.job = job({ startedAt: new Date(app.now - 61 * 60_000).toISOString() });
    const { target } = render(JobBanner);
    expect(target.querySelector('.job')).toBeNull();
  });
});
