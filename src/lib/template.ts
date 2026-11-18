import type { Account, EligibleItem } from './model';

export const JUSTIFICATION_MAX = 500;

export interface TemplateContext {
  item: Pick<EligibleItem, 'name' | 'kind' | 'detail'>;
  account?: Pick<Account, 'name' | 'upn'> | null;
  preset?: string;
  ticket?: string;
  now?: Date;
}

const KIND_LABEL = { entra: 'Entra role', group: 'Group' } as const;

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** Replaces {variables} in a template. Unknown variables are left as they are. */
export function renderTemplate(template: string, ctx: TemplateContext): string {
  const now = ctx.now ?? new Date();
  const values: Record<string, string> = {
    role: ctx.item.name,
    type: KIND_LABEL[ctx.item.kind],
    scope: ctx.item.detail,
    preset: ctx.preset ?? '',
    date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    time: `${pad(now.getHours())}:${pad(now.getMinutes())}`,
    user: ctx.account?.name ?? '',
    upn: ctx.account?.upn ?? '',
    ticket: ctx.ticket ?? '',
  };
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => values[name.toLowerCase()] ?? whole);
}

/**
 * Adds the marker to a justification and keeps the result within the PIM limit. The marker is
 * never cut off; the text is shortened instead, so the marker always survives.
 */
export function withMarker(text: string, marker: string, position: 'prefix' | 'suffix'): string {
  let body = text.trim();
  const mark = marker.trim();
  if (!mark) return body.slice(0, JUSTIFICATION_MAX);
  if (body.includes(mark)) {
    if (body.length <= JUSTIFICATION_MAX) return body;
    // Too long: cutting the end could drop the marker, so take it out and add it again below.
    body = body.split(mark).join(' ').replace(/\s+/g, ' ').trim();
  }
  const room = Math.max(0, JUSTIFICATION_MAX - mark.length - 1);
  const short = body.slice(0, room).trim();
  if (!short) return mark.slice(0, JUSTIFICATION_MAX);
  return position === 'prefix' ? `${mark} ${short}` : `${short} ${mark}`;
}

export function buildJustification(
  template: string,
  ctx: TemplateContext,
  marker: string,
  position: 'prefix' | 'suffix',
): string {
  return withMarker(renderTemplate(template, ctx), marker, position);
}
