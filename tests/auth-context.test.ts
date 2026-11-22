/**
 * Activation with a Conditional Access authentication context, from the service down to the token
 * endpoint. Only fetch, the sign-in window and the vault are fake. The token endpoint acts like
 * Entra with a policy that wants MFA every time for the context, and Graph acts like PIM, which
 * only activates with a token that carries the context.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { decodeJwt } from '@/lib/auth/jwt';
import { authContextClaims } from '@/lib/auth/tokens';
import type { ActivationInput, ActiveEntry, EligibleItem, Requirements } from '@/lib/model';
import { activateMany, reactivate } from '@/lib/service';
import { graphError, installFetch, json } from './helpers/fetch';
import { ACCOUNT, active, group, role, snapshot } from './helpers/items';
import { fakeJwt, USER_CLAIMS } from './helpers/jwt';

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(async (_opts: { claims?: string; loginHint?: string }) => ({ code: '', verifier: '' })),
  vault: new Map<string, string>(),
}));

vi.mock('@/lib/auth/authorize', () => ({ interactiveAuthorize: mocks.authorize }));
vi.mock('@/lib/auth/vault', () => ({
  vaultGet: async (name: string) => mocks.vault.get(name) ?? null,
  vaultSet: async (name: string, value: string | null) => {
    if (value === null) mocks.vault.delete(name);
    else mocks.vault.set(name, value);
  },
  vaultClear: async () => mocks.vault.clear(),
}));

/** Sign-in frequency "every time" still accepts a sign-in from the last five minutes. */
const CLOCK_SKEW_MS = 5 * 60_000;
const START = Date.parse('2026-11-22T09:00:00Z');

interface PimRequest {
  action: string;
  acrs: string[];
  token: string;
}

let pimRequests: PimRequest[];
let tokenRequests: { grant: string; claims: string | null }[];
/** Sign-ins and PIM requests in the order they happened. */
let timeline: string[];
/** When the user last did MFA in the sign-in window. */
let lastMfa: number | null;
let issued: number;
/** Whether PIM puts the claims request it wants into its error, as a sign-in URL. */
let pimNamesContext: boolean;

function contextOf(claims: string | null): string | null {
  if (!claims) return null;
  return (JSON.parse(claims) as { access_token?: { acrs?: { value?: string } } }).access_token?.acrs?.value ?? null;
}

/** Entra: issues tokens, and wants a new sign-in for the context unless the last one was moments ago. */
function tokenEndpoint(body: URLSearchParams): Response {
  const grant = body.get('grant_type') ?? '';
  // A code carries the claims the sign-in window was opened with.
  const claims = grant === 'authorization_code' ? body.get('code')?.split('|')[1] || null : body.get('claims');
  tokenRequests.push({ grant, claims });
  const context = contextOf(claims);
  if (grant === 'refresh_token' && context && (lastMfa === null || Date.now() - lastMfa > CLOCK_SKEW_MS)) {
    return json(
      {
        error: 'invalid_grant',
        error_description: 'AADSTS70043: The refresh token has expired or is invalid due to sign-in frequency checks by conditional access.\r\nTrace ID: 1',
      },
      400,
    );
  }
  issued++;
  return json({
    access_token: fakeJwt({ ...USER_CLAIMS, n: issued, ...(context ? { acrs: [context] } : {}) }),
    refresh_token: `rt-${issued}`,
    id_token: fakeJwt(USER_CLAIMS),
    expires_in: 3600,
  });
}

/** PIM: activates only with a token for authentication context c1. Deactivations need no context. */
function pim(init: RequestInit): Response {
  const token = (init.headers as Record<string, string>).Authorization.replace(/^Bearer /, '');
  const { action } = JSON.parse(String(init.body)) as { action: string };
  const acrs = decodeJwt(token).acrs ?? [];
  pimRequests.push({ action, acrs, token });
  timeline.push(action);
  if (action === 'selfActivate' && !acrs.includes('c1')) {
    const message = pimNamesContext
      ? `Sign in again: https://login.microsoftonline.com/common/oauth2/v2.0/authorize?claims=${encodeURIComponent(authContextClaims('c1'))}`
      : 'The request does not meet the authentication context the policy requires.';
    return graphError(400, 'RoleAssignmentRequestAcrsValidationFailed', message);
  }
  return json({ id: `request-${pimRequests.length}`, status: action === 'selfActivate' ? 'Provisioned' : 'Revoked' }, 201);
}

function route(url: string, init: RequestInit = {}): Response {
  if (url.startsWith('https://login.microsoftonline.com/')) return tokenEndpoint(new URLSearchParams(String(init.body)));
  if (init.method === 'POST' && url.endsWith('ScheduleRequests')) return pim(init);
  // Refreshing the list fails, so it keeps the items of the snapshot.
  return graphError(500, 'NotInThisTest', 'Only activation requests are answered here.');
}

beforeEach(() => {
  pimRequests = [];
  tokenRequests = [];
  timeline = [];
  lastMfa = null;
  issued = 0;
  pimNamesContext = false;
  mocks.vault.clear();
  mocks.vault.set('rt:graph', 'rt-0');
  mocks.authorize.mockReset();
  mocks.authorize.mockImplementation(async (opts) => {
    timeline.push('sign-in');
    lastMfa = Date.now();
    return { code: `code|${opts.claims ?? ''}`, verifier: 'verifier' };
  });
  installFetch().mockImplementation(async (url, init) => route(String(url), init));
});

const helpdesk = group('helpdesk', { name: 'Helpdesk tier 1' }, { authContext: 'c1' });
const authAdmin = role('auth-admin', { name: 'Authentication Administrator' }, { authContext: 'c1' });

async function setup(items: EligibleItem[], entries: ActiveEntry[] = []): Promise<void> {
  await fakeBrowser.storage.local.set({
    account: ACCOUNT,
    snapshot: snapshot(items, entries),
    requirements: { at: Date.now(), map: {} },
  });
}

function input(item: EligibleItem): ActivationInput {
  return { key: item.key, justification: 'Password reset for a user', durationMinutes: 60 };
}

describe('activation with an authentication context', () => {
  it('signs in for the context up front and activates with that token', async () => {
    await setup([helpdesk]);

    const [result] = await activateMany([input(helpdesk)], 'Helpdesk');

    expect(result).toMatchObject({ key: helpdesk.key, status: 'activated' });
    expect(mocks.authorize).toHaveBeenCalledTimes(1);
    expect(mocks.authorize).toHaveBeenCalledWith(expect.objectContaining({ claims: authContextClaims('c1'), loginHint: ACCOUNT.upn }));
    expect(pimRequests.map(({ action, acrs }) => ({ action, acrs }))).toEqual([{ action: 'selfActivate', acrs: ['c1'] }]);
    expect(tokenRequests).toEqual([
      { grant: 'refresh_token', claims: null },
      { grant: 'refresh_token', claims: authContextClaims('c1') },
      { grant: 'authorization_code', claims: authContextClaims('c1') },
    ]);
  });

  it('asks for a new sign-in on the next run, as the policy wants one every time', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START);
    await setup([helpdesk]);

    await activateMany([input(helpdesk)], 'Morning');
    // The token of the first run would be valid for another 40 minutes.
    vi.setSystemTime(START + 20 * 60_000);
    const [later] = await activateMany([input(helpdesk)], 'Later');

    expect(later.status).toBe('activated');
    expect(mocks.authorize).toHaveBeenCalledTimes(2);
    expect(timeline).toEqual(['sign-in', 'selfActivate', 'sign-in', 'selfActivate']);
    expect(pimRequests[1].token).not.toBe(pimRequests[0].token);
    expect(pimRequests.map((r) => r.acrs)).toEqual([['c1'], ['c1']]);
  });

  it('asks Entra on every run and lets it skip the window when the last sign-in was moments ago', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START);
    await setup([helpdesk]);

    await activateMany([input(helpdesk)], 'First');
    vi.setSystemTime(START + 2 * 60_000);
    const [second] = await activateMany([input(helpdesk)], 'Second');

    expect(second.status).toBe('activated');
    expect(mocks.authorize).toHaveBeenCalledTimes(1);
    expect(tokenRequests.filter((r) => r.grant === 'refresh_token' && r.claims)).toHaveLength(2);
    expect(pimRequests[1].token).not.toBe(pimRequests[0].token);
  });

  it('signs in once for all items of a run that need the same context', async () => {
    await setup([helpdesk, authAdmin]);

    const results = await activateMany([input(helpdesk), input(authAdmin)], 'Tier 1');

    expect(results.map((r) => r.status)).toEqual(['activated', 'activated']);
    expect(mocks.authorize).toHaveBeenCalledTimes(1);
    expect(timeline).toEqual(['sign-in', 'selfActivate', 'selfActivate']);
    expect(pimRequests[1].token).toBe(pimRequests[0].token);
  });

  it('reports a cancelled sign-in without asking PIM', async () => {
    mocks.authorize.mockRejectedValueOnce(new Error('Sign-in window was closed before sign-in finished.'));
    await setup([helpdesk]);

    const [result] = await activateMany([input(helpdesk)], 'Helpdesk');

    expect(result).toMatchObject({ status: 'failed', message: 'Sign-in window was closed before sign-in finished.' });
    expect(pimRequests).toEqual([]);
  });

  it('learns the context from PIM when the policy could not be read, and asks for it up front from then on', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START);
    pimNamesContext = true;
    const unknown = group('helpdesk', { name: 'Helpdesk tier 1' }, { source: 'default' });
    await setup([unknown]);

    const [first] = await activateMany([input(unknown)], 'Helpdesk');

    expect(first.status).toBe('activated');
    expect(pimRequests.map((r) => r.acrs)).toEqual([[], ['c1']]);
    const stored = (await fakeBrowser.storage.local.get('requirements')).requirements as { map: Record<string, Requirements> };
    expect(stored.map[unknown.key]).toMatchObject({ authContext: 'c1', source: 'learned' });

    vi.setSystemTime(START + 30 * 60_000);
    const [second] = await activateMany([input(unknown)], 'Helpdesk');

    expect(second.status).toBe('activated');
    expect(pimRequests.map((r) => r.acrs)).toEqual([[], ['c1'], ['c1']]);
    expect(mocks.authorize).toHaveBeenCalledTimes(2);
  });
});

describe('reactivation with an authentication context', () => {
  it('signs in before deactivating and activates with that same sign-in', async () => {
    await setup([helpdesk], [active(helpdesk.key)]);

    const [result] = await reactivate(helpdesk.key);

    expect(result).toMatchObject({ status: 'activated' });
    expect(timeline).toEqual(['sign-in', 'selfDeactivate', 'selfActivate']);
    expect(pimRequests.map((r) => r.acrs)).toEqual([[], ['c1']]);
    expect(mocks.authorize).toHaveBeenCalledTimes(1);
  });

  it('leaves the current activation alone when the sign-in is cancelled', async () => {
    mocks.authorize.mockRejectedValueOnce(new Error('Sign-in window was closed before sign-in finished.'));
    await setup([helpdesk], [active(helpdesk.key)]);

    await expect(reactivate(helpdesk.key)).rejects.toThrow('Sign-in window was closed before sign-in finished.');

    expect(pimRequests).toEqual([]);
  });

  it('asks for a new sign-in on a later reactivation', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START);
    await setup([helpdesk], [active(helpdesk.key)]);

    await reactivate(helpdesk.key);
    vi.setSystemTime(START + 15 * 60_000);
    await reactivate(helpdesk.key);

    expect(timeline).toEqual(['sign-in', 'selfDeactivate', 'selfActivate', 'sign-in', 'selfDeactivate', 'selfActivate']);
  });
});
