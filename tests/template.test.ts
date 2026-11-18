import { describe, expect, it } from 'vitest';
import { buildJustification, JUSTIFICATION_MAX, renderTemplate, withMarker } from '../src/lib/template';

const item = { name: 'Global Administrator', kind: 'entra' as const, detail: 'Directory' };
const now = new Date(2026, 10, 18, 9, 5);

describe('template', () => {
  it('fills variables', () => {
    const text = renderTemplate('{role} ({type}, {scope}) by {user} <{upn}> on {date} {time} #{ticket} {preset}', {
      item,
      account: { name: 'Admin', upn: 'admin@contoso.com' },
      ticket: 'INC1',
      preset: 'Daily',
      now,
    });
    expect(text).toBe('Global Administrator (Entra role, Directory) by Admin <admin@contoso.com> on 2026-11-18 09:05 #INC1 Daily');
  });

  it('leaves unknown variables alone', () => {
    expect(renderTemplate('{nope} {ROLE}', { item, now })).toBe('{nope} Global Administrator');
  });

  it('adds the marker as prefix or suffix', () => {
    expect(withMarker('Fix issue', '[M]', 'suffix')).toBe('Fix issue [M]');
    expect(withMarker('Fix issue', '[M]', 'prefix')).toBe('[M] Fix issue');
    expect(withMarker('Fix issue', '', 'suffix')).toBe('Fix issue');
  });

  it('does not add the marker twice', () => {
    expect(withMarker('Fix [M] issue', '[M]', 'suffix')).toBe('Fix [M] issue');
  });

  it('keeps the marker when the text is too long', () => {
    const out = buildJustification('x'.repeat(600), { item, now }, '[MARKER]', 'suffix');
    expect(out.length).toBeLessThanOrEqual(JUSTIFICATION_MAX);
    expect(out.endsWith('[MARKER]')).toBe(true);
  });
});
