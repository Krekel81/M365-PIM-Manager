import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { flushSync } from 'svelte';
import Cooldown from '@/ui/components/Cooldown.svelte';
import { app } from '@/ui/state.svelte';
import { cleanup, render, resetApp } from '../helpers/ui';

beforeEach(resetApp);
afterEach(cleanup);

const ago = (ms: number) => new Date(app.now - ms).toISOString();
const note = (target: Element) => target.querySelector('.cooldown');

describe('Cooldown', () => {
  it('says PIM cannot deactivate yet and counts down in whole minutes, rounded up', () => {
    const { target } = render(Cooldown, { start: ago(60_000) });
    expect(note(target)?.textContent?.trim()).toBe('PIM cannot deactivate in the first 5 minutes. Possible in 4m.');
    app.now += 3 * 60_000 + 1;
    flushSync();
    expect(note(target)?.textContent?.trim()).toBe('PIM cannot deactivate in the first 5 minutes. Possible in 1m.');
    app.now += 59_999;
    flushSync();
    expect(note(target)).toBeNull();
  });

  it('shows a still clock instead of a spinner, since nothing is loading', () => {
    const { target } = render(Cooldown, { start: ago(60_000) });
    expect(target.querySelector('.spinner')).toBeNull();
    expect(note(target)?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('shows nothing without a start or once the wait is over', () => {
    expect(note(render(Cooldown, { start: null }).target)).toBeNull();
    expect(note(render(Cooldown, { start: ago(5 * 60_000) }).target)).toBeNull();
  });
});
