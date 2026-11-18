import { describe, expect, it } from 'vitest';
import {
  classifyActivationError,
  classifyRequestStatus,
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

describe('classifyRequestStatus', () => {
  it('treats approval states as pending', () => {
    expect(classifyRequestStatus('PendingApproval')).toBe('pending');
    expect(classifyRequestStatus('PendingApprovalProvisioning')).toBe('pending');
    expect(classifyRequestStatus('PendingAdminDecision')).toBe('pending');
    expect(classifyRequestStatus('pendingapproval')).toBe('pending');
  });

  it('treats provisioning and granted states as activated', () => {
    for (const s of ['Provisioned', 'PendingProvisioning', 'Granted', 'ScheduleCreated', 'PendingScheduleCreation', 'Accepted']) {
      expect(classifyRequestStatus(s)).toBe('activated');
    }
  });

  it('treats refused states as failed', () => {
    for (const s of ['Failed', 'Denied', 'Canceled', 'Revoked', 'denied']) expect(classifyRequestStatus(s)).toBe('failed');
  });

  it('assumes success when Graph sends no status', () => {
    expect(classifyRequestStatus(undefined)).toBe('activated');
    expect(classifyRequestStatus(null)).toBe('activated');
    expect(classifyRequestStatus('')).toBe('activated');
  });
});

describe('more policy parsing', () => {
  it('parses seconds, lowercase and combined durations', () => {
    expect(parseIsoDuration('PT90S')).toBe(1);
    expect(parseIsoDuration('pt2h')).toBe(120);
    expect(parseIsoDuration('P1DT2H')).toBe(1560);
    expect(parseIsoDuration(' PT30M ')).toBe(30);
    expect(parseIsoDuration('')).toBeNull();
    expect(parseIsoDuration(null)).toBeNull();
  });

  it('formats durations that are not whole hours', () => {
    expect(toIsoDuration(1440)).toBe('PT24H');
    expect(toIsoDuration(61)).toBe('PT1H1M');
    expect(toIsoDuration(0)).toBe('PT0M');
  });

  it('round trips the durations the dialog offers', () => {
    for (const minutes of [30, 45, 60, 90, 120, 480, 600, 1440]) expect(parseIsoDuration(toIsoDuration(minutes))).toBe(minutes);
  });

  it('starts from no justification requirement and keeps defaults for missing rules', () => {
    expect(requirementsFromRules([])).toEqual({ ...DEFAULT_REQUIREMENTS, justification: false, source: 'policy' });
    const req = requirementsFromRules([
      { id: 'Enablement_EndUser_Assignment' },
      { id: 'Expiration_EndUser_Assignment', maximumDuration: 'bad' },
      { id: 'Approval_EndUser_Assignment' },
    ]);
    expect(req.justification).toBe(false);
    expect(req.maxDurationMinutes).toBe(DEFAULT_REQUIREMENTS.maxDurationMinutes);
    expect(req.approval).toBe(false);
  });

  it('ignores an enabled authentication context without a claim value', () => {
    expect(requirementsFromRules([{ id: 'AuthenticationContext_EndUser_Assignment', isEnabled: true }]).authContext).toBeNull();
  });

  it('classifies pending, MFA and already active errors by code and message', () => {
    expect(classifyActivationError('PendingRoleAssignmentRequest', '').kind).toBe('pendingExists');
    expect(classifyActivationError('RoleAssignmentRequestExisting', '').kind).toBe('pendingExists');
    expect(classifyActivationError('', 'There is already a pending request for this role').kind).toBe('pendingExists');
    expect(classifyActivationError('', 'MultiFactorAuthentication is required').kind).toBe('mfa');
    expect(classifyActivationError('', 'The role is already active').kind).toBe('alreadyActive');
  });

  it('finds an authentication context without a claim value', () => {
    expect(classifyActivationError('RoleAssignmentRequestAcrsValidationFailed', 'no claim here')).toEqual({
      kind: 'authContext',
      claimValue: null,
    });
  });

  it('reads plain claim values and keeps raw claims that are not base64', () => {
    expect(findClaimValue('Requires authentication context C12 to continue')).toBe('c12');
    expect(findClaimValue('nothing')).toBeNull();
    expect(claimsFromAuthenticate('Bearer claims="%%%"')).toBe('%%%');
    expect(claimsFromAuthenticate('Bearer error="invalid_token"')).toBeNull();
    expect(claimsFromAuthenticate(null)).toBeNull();
  });

  it('learns MFA and justification and keeps the policy source', () => {
    const policy = { ...DEFAULT_REQUIREMENTS, source: 'policy' as const, justification: false };
    expect(learnFromProblem(policy, { kind: 'mfa' })).toMatchObject({ mfa: true, source: 'policy' });
    expect(learnFromProblem(policy, { kind: 'justification' })).toMatchObject({ justification: true, source: 'policy' });
    expect(learnFromProblem(policy, { kind: 'authContext', claimValue: null }).authContext).toBeNull();
    expect(learnFromProblem(policy, { kind: 'other' })).toEqual(policy);
  });

  it('offers no shorter durations at or below 30 minutes', () => {
    expect(fallbackDurations(30)).toEqual([]);
    expect(fallbackDurations(1440)).toEqual([240, 120, 60, 30]);
  });
});
