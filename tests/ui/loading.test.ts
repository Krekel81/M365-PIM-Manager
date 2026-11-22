import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Spinner from '@/ui/components/Spinner.svelte';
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
