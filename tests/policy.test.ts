import { describe, expect, it } from 'vitest';
import {
  classifyActivationError,
  claimsFromAuthenticate,
  fallbackDurations,
  findClaimValue,
  learnFromProblem,
  parseIsoDuration,
  requirementsFromRules,
  toIsoDuration,
} from '../src/lib/api/policy';
import { DEFAULT_REQUIREMENTS } from '../src/lib/model';

describe('durations', () => {
  it('parses ISO 8601 durations', () => {
    expect(parseIsoDuration('PT8H')).toBe(480);
    expect(parseIsoDuration('PT1H30M')).toBe(90);
    expect(parseIsoDuration('P1D')).toBe(1440);
    expect(parseIsoDuration('PT0S')).toBeNull();
    expect(parseIsoDuration('nonsense')).toBeNull();
    expect(parseIsoDuration(undefined)).toBeNull();
  });

  it('formats minutes', () => {
    expect(toIsoDuration(480)).toBe('PT8H');
    expect(toIsoDuration(90)).toBe('PT1H30M');
    expect(toIsoDuration(30)).toBe('PT30M');
  });

  it('suggests shorter durations', () => {
    expect(fallbackDurations(480)).toEqual([240, 120, 60, 30]);
    expect(fallbackDurations(60)).toEqual([30]);
  });
});

describe('requirementsFromRules', () => {
  it('reads PIM policy rules', () => {
    const req = requirementsFromRules([
      { id: 'Enablement_EndUser_Assignment', enabledRules: ['Justification', 'Ticketing', 'MultiFactorAuthentication'] },
      { id: 'Expiration_EndUser_Assignment', maximumDuration: 'PT4H' },
      { id: 'AuthenticationContext_EndUser_Assignment', isEnabled: true, claimValue: 'c2' },
      { id: 'Approval_EndUser_Assignment', setting: { isApprovalRequired: true } },
      { id: 'Expiration_Admin_Assignment', maximumDuration: 'P365D' },
    ]);
    expect(req).toEqual({
      justification: true,
      ticket: true,
      mfa: true,
      authContext: 'c2',
      approval: true,
      maxDurationMinutes: 240,
      source: 'policy',
    });
  });

  it('ignores a disabled authentication context', () => {
    const req = requirementsFromRules([{ id: 'AuthenticationContext_EndUser_Assignment', isEnabled: false, claimValue: 'c1' }]);
    expect(req.authContext).toBeNull();
    expect(req.justification).toBe(false);
  });
});

describe('activation errors', () => {
  it('detects authentication context failures and the claim value', () => {
    const p = classifyActivationError(
      'RoleAssignmentRequestAcrsValidationFailed',
      'The role assignment request failed validation. Claims: {"access_token":{"acrs":{"essential":true,"value":"c3"}}}',
    );
    expect(p).toEqual({ kind: 'authContext', claimValue: 'c3' });
  });

  it('reads the claims challenge from WWW-Authenticate', () => {
    const challenge = btoa('{"access_token":{"acrs":{"essential":true,"value":"c7"}}}');
    expect(claimsFromAuthenticate(`Bearer realm="", error="insufficient_claims", claims="${challenge}"`)).toContain('c7');
    expect(classifyActivationError('', 'Unauthorized', `Bearer claims="${challenge}"`)).toEqual({ kind: 'authContext', claimValue: 'c7' });
  });

  it('classifies policy rule failures', () => {
    const msg = (rule: string) => `The following policy rules failed: ["${rule}"]`;
    const code = 'RoleAssignmentRequestPolicyValidationFailed';
    expect(classifyActivationError(code, msg('MfaRule')).kind).toBe('mfa');
    expect(classifyActivationError(code, msg('JustificationRule')).kind).toBe('justification');
    expect(classifyActivationError(code, msg('TicketingRule')).kind).toBe('ticket');
    expect(classifyActivationError(code, msg('ExpirationRule')).kind).toBe('duration');
    expect(classifyActivationError('RoleAssignmentExists', 'The Role assignment already exists.').kind).toBe('alreadyActive');
    expect(classifyActivationError('ActiveDurationTooShort', '').kind).toBe('tooSoon');
    expect(classifyActivationError('RoleAssignmentDoesNotExist', 'The Role assignment does not exist.').kind).toBe('notFound');
    expect(classifyActivationError('', 'The Role assignment does not exist.').kind).toBe('notFound');
    expect(classifyActivationError('Weird', 'Something else').kind).toBe('other');
  });

  it('does not take claim values from URLs', () => {
    expect(findClaimValue('see https://aka.ms/c1 for details')).toBeNull();
  });

  it('learns requirements from failures', () => {
    const req = learnFromProblem(DEFAULT_REQUIREMENTS, { kind: 'authContext', claimValue: 'c1' });
    expect(req.authContext).toBe('c1');
    expect(req.source).toBe('learned');
    expect(learnFromProblem(req, { kind: 'ticket' }).ticket).toBe(true);
  });
});
