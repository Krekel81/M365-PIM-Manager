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

describe('template edge cases', () => {
  it('uses empty values for missing context', () => {
    expect(renderTemplate('{user}|{upn}|{ticket}|{preset}', { item, now })).toBe('|||');
    expect(renderTemplate('{type}', { item: { ...item, kind: 'group' }, now })).toBe('Group');
  });

  it('pads the date and time', () => {
    expect(renderTemplate('{date} {time}', { item, now: new Date(2026, 0, 2, 3, 4) })).toBe('2026-01-02 03:04');
  });

  it('trims the text and caps it without a marker', () => {
    expect(withMarker('  spaced  ', '', 'suffix')).toBe('spaced');
    expect(withMarker('x'.repeat(600), '   ', 'suffix')).toHaveLength(JUSTIFICATION_MAX);
  });

  it('trims the marker', () => {
    expect(withMarker('Fix', '  [M]  ', 'suffix')).toBe('Fix [M]');
  });

  it('moves the marker to its place when a long text already contains it', () => {
    const out = withMarker(`[M] ${'y'.repeat(600)}`, '[M]', 'suffix');
    expect(out.length).toBeLessThanOrEqual(JUSTIFICATION_MAX);
    expect(out.endsWith(' [M]')).toBe(true);
    expect(out.match(/\[M\]/g)).toHaveLength(1);
  });

  it('keeps the marker at the start when it is a prefix and the text is too long', () => {
    const out = withMarker('z'.repeat(700), '[M]', 'prefix');
    expect(out.startsWith('[M] z')).toBe(true);
    expect(out).toHaveLength(JUSTIFICATION_MAX);
  });

  it('removes every copy of the marker from a long text before adding one back', () => {
    const out = withMarker(`${'a'.repeat(300)} [M] ${'b'.repeat(300)} [M]`, '[M]', 'suffix');
    expect(out.match(/\[M\]/g)).toHaveLength(1);
    expect(out.length).toBeLessThanOrEqual(JUSTIFICATION_MAX);
  });

  it('uses just the marker for an empty text', () => {
    expect(withMarker('', '[M]', 'suffix')).toBe('[M]');
    expect(withMarker('   ', '[M]', 'prefix')).toBe('[M]');
  });

  it('caps a marker that is longer than the limit itself', () => {
    expect(withMarker('text', 'm'.repeat(600), 'suffix')).toHaveLength(JUSTIFICATION_MAX);
  });

  it('builds a justification from the template and the marker', () => {
    expect(buildJustification('Need {role}', { item, now }, '#pim', 'prefix')).toBe('#pim Need Global Administrator');
  });
});
