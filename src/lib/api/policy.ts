import { DEFAULT_REQUIREMENTS, type Requirements } from '../model';

/** A PIM policy rule as returned by Microsoft Graph for Entra roles and PIM for Groups. */
export interface PolicyRule {
  id?: string;
  enabledRules?: string[];
  isExpirationRequired?: boolean;
  maximumDuration?: string;
  isEnabled?: boolean;
  claimValue?: string;
  setting?: { isApprovalRequired?: boolean };
  target?: { caller?: string; level?: string };
}

/** Parses an ISO 8601 duration such as PT8H, PT1H30M or P1D into minutes. */
export function parseIsoDuration(value: string | undefined | null): number | null {
  if (!value) return null;
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(value.trim());
  if (!m) return null;
  const [, d, h, min, s] = m;
  const total = Number(d ?? 0) * 1440 + Number(h ?? 0) * 60 + Number(min ?? 0) + Math.floor(Number(s ?? 0) / 60);
  return total > 0 ? total : null;
}

/** Formats minutes as an ISO 8601 duration, for example 90 becomes PT1H30M. */
export function toIsoDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return `PT${h ? `${h}H` : ''}${m || !h ? `${m}M` : ''}`;
}

/** Reads the end user activation requirements from a list of policy rules. */
export function requirementsFromRules(rules: PolicyRule[]): Requirements {
  const req: Requirements = { ...DEFAULT_REQUIREMENTS, justification: false, source: 'policy' };
  for (const rule of rules) {
    switch (rule.id) {
      case 'Enablement_EndUser_Assignment': {
        const enabled = rule.enabledRules ?? [];
        req.justification = enabled.includes('Justification');
        req.ticket = enabled.includes('Ticketing');
        req.mfa = enabled.includes('MultiFactorAuthentication');
        break;
      }
      case 'Expiration_EndUser_Assignment': {
        const max = parseIsoDuration(rule.maximumDuration);
        if (max) req.maxDurationMinutes = max;
        break;
      }
      case 'AuthenticationContext_EndUser_Assignment':
        req.authContext = rule.isEnabled && rule.claimValue ? rule.claimValue : null;
        break;
      case 'Approval_EndUser_Assignment':
        req.approval = !!rule.setting?.isApprovalRequired;
        break;
    }
  }
  return req;
}

export type ActivationProblem =
  | { kind: 'authContext'; claimValue: string | null }
  | { kind: 'mfa' }
  | { kind: 'justification' }
  | { kind: 'ticket' }
  | { kind: 'duration' }
  | { kind: 'alreadyActive' }
  | { kind: 'pendingExists' }
  | { kind: 'tooSoon' }
  | { kind: 'notFound' }
  | { kind: 'other' };

/** Undoes percent encoding, as in a claims parameter inside a URL. Only the ASCII characters of JSON matter here. */
function unescapeUrl(text: string): string {
  return text.replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

/**
 * Finds an authentication context claim value (c1 to c99) in an error message or claims challenge.
 * The claims request can be plain, escaped inside another JSON string, or percent encoded in a URL.
 */
export function findClaimValue(text: string): string | null {
  const json = /\\?"value\\?"\s*:\s*\\?"(c\d{1,2})\\?"/i.exec(unescapeUrl(text));
  if (json) return json[1].toLowerCase();
  const plain = /\b(c\d{1,2})\b/i.exec(text.replace(/https?:\/\/\S+/g, ''));
  return plain ? plain[1].toLowerCase() : null;
}

/** Decodes the claims parameter of a WWW-Authenticate header, which Entra sends base64 encoded. */
export function claimsFromAuthenticate(header: string | null): string | null {
  if (!header) return null;
  const m = /claims="([^"]+)"/i.exec(header);
  if (!m) return null;
  try {
    return atob(m[1]);
  } catch {
    return m[1];
  }
}

/** Classifies a failed PIM activation from its error code and message. */
export function classifyActivationError(code: string, message: string, authenticate: string | null = null): ActivationProblem {
  const text = `${code} ${message}`;
  if (/AcrsValidationFailed|AuthenticationContext|acrs/i.test(text) || authenticate?.includes('claims=')) {
    const challenge = claimsFromAuthenticate(authenticate);
    return { kind: 'authContext', claimValue: findClaimValue(challenge ?? message) };
  }
  if (/MfaRule|MultiFactorAuthentication/i.test(text)) return { kind: 'mfa' };
  if (/JustificationRule/i.test(text)) return { kind: 'justification' };
  if (/TicketingRule/i.test(text)) return { kind: 'ticket' };
  if (/ExpirationRule/i.test(text)) return { kind: 'duration' };
  if (/RoleAssignmentExists|AlreadyExists|already (exists|active)/i.test(text)) return { kind: 'alreadyActive' };
  if (/PendingRoleAssignmentRequest|RoleAssignmentRequestExisting|pending request/i.test(text)) return { kind: 'pendingExists' };
  if (/ActiveDurationTooShort/i.test(text)) return { kind: 'tooSoon' };
  if (/RoleAssignmentDoesNotExist|assignment does not exist/i.test(text)) return { kind: 'notFound' };
  return { kind: 'other' };
}

/**
 * What the status of a new activation request means for the user. Only the approval states mean
 * waiting; provisioning and schedule creation finish on their own within moments.
 */
export function classifyRequestStatus(status: string | undefined | null): 'activated' | 'pending' | 'failed' {
  const s = (status ?? '').toLowerCase();
  if (s.startsWith('pendingapproval') || s === 'pendingadmindecision') return 'pending';
  if (s === 'failed' || s === 'denied' || s === 'canceled' || s === 'revoked') return 'failed';
  return 'activated';
}

/** Folds what a failed activation taught us into the cached requirements. */
export function learnFromProblem(req: Requirements, problem: ActivationProblem): Requirements {
  const next: Requirements = { ...req, source: req.source === 'policy' ? 'policy' : 'learned' };
  switch (problem.kind) {
    case 'authContext':
      if (problem.claimValue) next.authContext = problem.claimValue;
      break;
    case 'mfa':
      next.mfa = true;
      break;
    case 'justification':
      next.justification = true;
      break;
    case 'ticket':
      next.ticket = true;
      break;
  }
  return next;
}

/** Shorter durations to try when the policy maximum is unknown and the requested one was refused. */
export function fallbackDurations(requested: number): number[] {
  return [240, 120, 60, 30].filter((d) => d < requested);
}
