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
  type PolicyRule,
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

describe('findClaimValue', () => {
  const claims = '{"access_token":{"acrs":{"essential":true,"value":"c7"}}}';
  const authorizeUrl = `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=x&claims=${encodeURIComponent(claims)}`;

  it('reads a claims request in plain JSON', () => {
    expect(findClaimValue(`Claims: ${claims}`)).toBe('c7');
  });

  it('reads a claims request escaped inside another JSON string', () => {
    expect(findClaimValue(JSON.stringify({ claims }))).toBe('c7');
  });

  it('reads a percent encoded claims request, also inside a URL it would otherwise skip', () => {
    expect(findClaimValue(`Sign in again: ${authorizeUrl}`)).toBe('c7');
    expect(findClaimValue(encodeURIComponent(claims))).toBe('c7');
  });

  it('reads spaced out and upper case values', () => {
    expect(findClaimValue('{"access_token":{"acrs":{"essential":true, "value" : "C21"}}}')).toBe('c21');
  });

  it('copes with percent signs that are not an encoding', () => {
    expect(findClaimValue('100% of requests need c4, see %zz and %')).toBe('c4');
    expect(findClaimValue('%E0%A4%A broken sequence, needs C5')).toBe('c5');
  });

  it('prefers the claims request over other values in the text', () => {
    expect(findClaimValue(`Policy c2 failed. ${claims}`)).toBe('c7');
  });

  it('only knows c1 to c99', () => {
    expect(findClaimValue('{"value":"c100"}')).toBeNull();
    expect(findClaimValue('needs c100 or abc1')).toBeNull();
    expect(findClaimValue('needs c99')).toBe('c99');
  });

  it('classifies an authentication context failure with the claims in a URL', () => {
    expect(classifyActivationError('RoleAssignmentRequestAcrsValidationFailed', `Sign in again at ${authorizeUrl}`)).toEqual({
      kind: 'authContext',
      claimValue: 'c7',
    });
  });

  it('classifies a failure that only names the authentication context rule', () => {
    expect(classifyActivationError('RoleAssignmentRequestPolicyValidationFailed', 'The following policy rules failed: ["AuthenticationContextRule"]')).toEqual({
      kind: 'authContext',
      claimValue: null,
    });
    expect(classifyActivationError('', 'Token is missing the acrs claim c3')).toEqual({ kind: 'authContext', claimValue: 'c3' });
  });

  it('prefers the claims challenge over the message', () => {
    const challenge = btoa(claims);
    expect(classifyActivationError('', 'Needs c2', `Bearer error="insufficient_claims", claims="${challenge}"`)).toEqual({
      kind: 'authContext',
      claimValue: 'c7',
    });
  });
});

describe('PIM for Groups policies', () => {
  it('reads the member policy of a helpdesk group that needs an authentication context', () => {
    const rules: PolicyRule[] = [
      { id: 'Enablement_EndUser_Assignment', enabledRules: ['Justification'] },
      { id: 'Expiration_EndUser_Assignment', isExpirationRequired: true, maximumDuration: 'PT8H' },
      { id: 'AuthenticationContext_EndUser_Assignment', isEnabled: true, claimValue: 'c1' },
      { id: 'Approval_EndUser_Assignment', setting: { isApprovalRequired: false } },
      { id: 'Enablement_Admin_Assignment', enabledRules: ['Justification', 'MultiFactorAuthentication'] },
      { id: 'Expiration_Admin_Eligibility', isExpirationRequired: false, maximumDuration: 'P365D' },
    ];
    expect(requirementsFromRules(rules)).toEqual({
      justification: true,
      ticket: false,
      mfa: false,
      authContext: 'c1',
      approval: false,
      maxDurationMinutes: 480,
      source: 'policy',
    });
  });

  it('lets the last authentication context rule win', () => {
    const rules: PolicyRule[] = [
      { id: 'AuthenticationContext_EndUser_Assignment', isEnabled: true, claimValue: 'c1' },
      { id: 'AuthenticationContext_EndUser_Assignment', isEnabled: false, claimValue: 'c1' },
    ];
    expect(requirementsFromRules(rules).authContext).toBeNull();
  });

  it('ignores rules for admins and for eligibility', () => {
    const req = requirementsFromRules([
      { id: 'AuthenticationContext_Admin_Assignment', isEnabled: true, claimValue: 'c3' },
      { id: 'Expiration_EndUser_Eligibility', maximumDuration: 'PT1H' },
      { id: 'Approval_Admin_Assignment', setting: { isApprovalRequired: true } },
    ]);
    expect(req).toMatchObject({ authContext: null, maxDurationMinutes: 480, approval: false });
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
