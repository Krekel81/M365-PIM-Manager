import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { flushSync } from 'svelte';
import Cooldown from '@/ui/components/Cooldown.svelte';
import Spinner from '@/ui/components/Spinner.svelte';
import { app } from '@/ui/state.svelte';
import { cleanup, render, resetApp } from '../helpers/ui';

beforeEach(resetApp);
afterEach(cleanup);

describe('Spinner', () => {
  it('stays hidden from screen readers without a label', () => {
    const spinner = render(Spinner).target.querySelector('.spinner');
    expect(spinner?.getAttribute('aria-hidden')).toBe('true');
    expect(spinner?.hasAttribute('role')).toBe(false);
  });

  it('reads out its label', () => {
    const spinner = render(Spinner, { label: 'Refreshing' }).target.querySelector('.spinner');
    expect(spinner?.getAttribute('role')).toBe('img');
    expect(spinner?.getAttribute('aria-label')).toBe('Refreshing');
    expect(spinner?.hasAttribute('aria-hidden')).toBe(false);
  });
});

describe('Cooldown', () => {
  const ago = (ms: number) => new Date(app.now - ms).toISOString();

  it('counts down to five minutes after the start in whole minutes, rounded up', () => {
    const { target } = render(Cooldown, { start: ago(60_000) });
    const badge = () => target.querySelector('.badge.wait');
    expect(badge()?.textContent?.trim()).toBe('ready in 4m');
    expect(badge()?.getAttribute('title')).toBe('PIM allows deactivating and reactivating 5 minutes after activation');
    expect(badge()?.querySelector('.spinner')).not.toBeNull();
    app.now += 3 * 60_000 + 1;
    flushSync();
    expect(badge()?.textContent?.trim()).toBe('ready in 1m');
    app.now += 59_999;
    flushSync();
    expect(badge()).toBeNull();
  });

  it('shows nothing without a start or once the wait is over', () => {
    expect(render(Cooldown, { start: null }).target.querySelector('.badge')).toBeNull();
    expect(render(Cooldown, { start: ago(5 * 60_000) }).target.querySelector('.badge')).toBeNull();
  });
});
