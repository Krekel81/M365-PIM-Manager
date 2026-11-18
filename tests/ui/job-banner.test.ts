import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { flushSync } from 'svelte';
import JobBanner from '@/ui/components/JobBanner.svelte';
import { formatClock } from '@/lib/format';
import type { Job } from '@/lib/model';
import { app } from '@/ui/state.svelte';
import { button, cleanup, click, render, resetApp, text } from '../helpers/ui';

function job(overrides: Partial<Job> = {}): Job {
  return {
    id: 'job-1',
    label: 'Global Administrator',
    running: false,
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

  it('shows progress and the sign-in hint while running', () => {
    app.job = job({ running: true, total: 3, results: [{ key: 'a', name: 'A', status: 'activated' }] });
    const { target } = render(JobBanner);
    expect(text(target)).toContain('Working 1/3...');
    expect(text(target)).toContain('A sign-in window may open');
    expect(button(target, /✕/)).toBeNull();
  });

  it('shows the end time for an activation and the message otherwise', () => {
    const end = new Date(Date.now() + 2 * 3_600_000).toISOString();
    app.job = job({
      total: 3,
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
    expect(text(target)).toContain('Done');
  });

  it('hides once dismissed, and shows again for the next job', () => {
    app.job = job();
    const { target } = render(JobBanner);
    click(target.querySelector('button[aria-label="Dismiss"]'));
    expect(target.querySelector('.job')).toBeNull();
    app.job = job({ id: 'job-2' });
    flushSync();
    expect(target.querySelector('.job')).not.toBeNull();
  });

  it('hides a finished job after ten minutes', () => {
    app.job = job({ startedAt: new Date(Date.now() - 11 * 60_000).toISOString() });
    const { target } = render(JobBanner);
    expect(target.querySelector('.job')).toBeNull();
  });

  it('keeps showing an old job while it still runs', () => {
    app.job = job({ running: true, startedAt: new Date(Date.now() - 30 * 60_000).toISOString() });
    const { target } = render(JobBanner);
    expect(target.querySelector('.job.running')).not.toBeNull();
  });

  it('shows a spinner next to the progress while running', () => {
    app.job = job({ running: true, total: 2 });
    const { target } = render(JobBanner);
    const progress = target.querySelector('.progress');
    expect(progress?.getAttribute('role')).toBe('status');
    expect(progress?.querySelector('.spinner')).not.toBeNull();
    expect(text(progress!)).toBe('Working 0/2...');
  });

  it('says it updates the list once every item has a result', () => {
    app.job = job({ running: true, results: [{ key: 'a', name: 'A', status: 'activated' }] });
    const { target } = render(JobBanner);
    expect(text(target.querySelector('.progress')!)).toBe('Updating the list...');
    expect(target.querySelector('button[aria-label="Dismiss"]')).toBeNull();
  });

  it('says Reactivating while a reactivation runs', () => {
    app.job = job({ running: true, kind: 'reactivate', keys: ['a'] });
    const { target } = render(JobBanner);
    expect(text(target.querySelector('.progress')!)).toBe('Reactivating...');
  });

  it('shows Done once the job ends', () => {
    app.job = job({ running: true });
    const { target } = render(JobBanner);
    expect(target.querySelector('.job.running')).not.toBeNull();
    app.job = job({ results: [{ key: 'a', name: 'A', status: 'activated' }] });
    flushSync();
    expect(target.querySelector('.job.running')).toBeNull();
    expect(target.querySelector('.progress')).toBeNull();
    expect(text(target.querySelector('.job-head')!)).toContain('Done');
  });

  it('gives up on a job that claims to have run for over an hour', () => {
    app.job = job({ running: true, startedAt: new Date(app.now - 61 * 60_000).toISOString() });
    const { target } = render(JobBanner);
    expect(target.querySelector('.job')).toBeNull();
  });
});
