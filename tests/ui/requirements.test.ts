import { afterEach, describe, expect, it } from 'vitest';
import Requirements from '@/ui/components/Requirements.svelte';
import { DEFAULT_REQUIREMENTS, type Requirements as Req } from '@/lib/model';
import { cleanup, render, text } from '../helpers/ui';

afterEach(cleanup);

function badges(req: Partial<Req>) {
  const { target } = render(Requirements, { req: { ...DEFAULT_REQUIREMENTS, source: 'policy', ...req } });
  return [...target.querySelectorAll('.req')].map((b) => ({ text: text(b), title: b.getAttribute('title'), classes: [...b.classList] }));
}

describe('Requirements', () => {
  it('shows nothing for a policy that only asks for a justification', () => {
    expect(badges({})).toEqual([]);
  });

  it('shows every requirement with an explanation, in a fixed order', () => {
    expect(badges({ authContext: 'c1', mfa: true, ticket: true, approval: true })).toEqual([
      { text: 'AC c1', title: 'Conditional Access authentication context c1', classes: ['req'] },
      { text: 'MFA', title: 'Multifactor authentication required', classes: ['req'] },
      { text: 'Ticket', title: 'Ticket number required', classes: ['req'] },
      { text: 'Approval', title: 'Activation needs approval', classes: ['req', 'warn'] },
    ]);
  });

  it('marks requirements that are not known yet', () => {
    expect(badges({ source: 'default' })).toEqual([
      {
        text: '?',
        title: 'The policy could not be read yet. Requirements are learned from the first activation.',
        classes: ['req', 'muted'],
      },
    ]);
    expect(badges({ source: 'learned', mfa: true }).map((b) => b.text)).toEqual(['MFA']);
  });

  it('does not show an empty authentication context', () => {
    expect(badges({ authContext: '' })).toEqual([]);
  });
});
