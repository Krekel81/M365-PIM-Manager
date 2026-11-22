import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import {
  authContextClaims,
  cachedClaims,
  getAccount,
  getToken,
  InteractionRequiredError,
  mfaClaims,
  signIn,
  signOut,
  TokenError,
} from '@/lib/auth/tokens';
import { DEFAULT_SETTINGS, GRAPH_POWERSHELL_CLIENT_ID, NATIVE_CLIENT_REDIRECT } from '@/lib/settings';
import { installFetch, json, textResponse, type FetchMock } from './helpers/fetch';
import { fakeJwt, USER_CLAIMS } from './helpers/jwt';

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(async (_opts: Record<string, unknown>) => ({ code: 'code-1', verifier: 'verifier-1' })),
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

const TOKEN_URL = 'https://login.microsoftonline.com/organizations/oauth2/v2.0/token';
/** Exactly what PIM needs. The account comes from the ID token, so there is no User.Read. */
const PIM_SCOPES = [
  'openid',
  'profile',
  'offline_access',
  'RoleManagement.Read.Directory',
  'RoleEligibilitySchedule.Read.Directory',
  'RoleAssignmentSchedule.ReadWrite.Directory',
  'RoleManagementPolicy.Read.Directory',
  'PrivilegedEligibilitySchedule.Read.AzureADGroup',
  'PrivilegedAssignmentSchedule.ReadWrite.AzureADGroup',
  'RoleManagementPolicy.Read.AzureADGroup',
];
let fetchMock: FetchMock;

function tokenResponse(opts: { access?: string; refresh?: string | null; id?: Record<string, unknown> | null; expiresIn?: number } = {}) {
  return json({
    access_token: opts.access ?? fakeJwt({ ...USER_CLAIMS, amr: ['pwd'] }),
    ...(opts.refresh === null ? {} : { refresh_token: opts.refresh ?? 'rt-2' }),
    ...(opts.id === null ? {} : { id_token: fakeJwt(opts.id ?? USER_CLAIMS) }),
    expires_in: opts.expiresIn ?? 3600,
  });
}

function form(index: number): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(String(fetchMock.mock.calls[index][1]?.body)));
}

interface Cached {
  token: string;
  expiresAt: number;
  issuedAt?: number;
}

async function cache(): Promise<Record<string, Cached>> {
  return ((await fakeBrowser.storage.session.get('tokens')).tokens ?? {}) as Record<string, Cached>;
}

async function cacheToken(claims: string | undefined, token: Partial<Cached>): Promise<void> {
  const entry = { token: 'cached', expiresAt: Date.now() + 3_600_000, ...token };
  await fakeBrowser.storage.session.set({ tokens: { ...(await cache()), [`graph|${claims ?? ''}`]: entry } });
}

beforeEach(() => {
  mocks.vault.clear();
  mocks.authorize.mockClear();
  fetchMock = installFetch();
});

describe('claims requests', () => {
  it('asks for an authentication context or MFA', () => {
    expect(JSON.parse(authContextClaims('c1'))).toEqual({ access_token: { acrs: { essential: true, value: 'c1' } } });
    expect(JSON.parse(mfaClaims())).toEqual({ access_token: { amr: { essential: true, values: ['mfa'] } } });
  });
});

describe('TokenError', () => {
  it('knows which errors need the user', () => {
    for (const code of ['interaction_required', 'invalid_grant', 'consent_required']) expect(new TokenError(code, '').needsInteraction).toBe(true);
    expect(new TokenError('invalid_client', '').needsInteraction).toBe(false);
  });

  it('uses the first line of the description as the message', () => {
    expect(new TokenError('invalid_grant', 'AADSTS70043: expired.\r\nTrace ID: 1').message).toBe('AADSTS70043: expired.');
    expect(new TokenError('invalid_grant', '').message).toBe('invalid_grant');
  });

  it('says how to fix errors that come from the app registration', () => {
    const error = new TokenError('invalid_request', 'AADSTS50194: Application is not configured as a multi-tenant application.\r\nTrace ID: 1');
    expect(error.message).toBe('This app registration is single tenant. Enter your tenant ID or domain under Tenant in Settings. (AADSTS50194)');
    expect(error.needsInteraction).toBe(false);
  });
});

describe('getToken', () => {
  it('returns a cached token without a network call', async () => {
    await fakeBrowser.storage.session.set({ tokens: { 'graph|': { token: 'cached', expiresAt: Date.now() + 3_600_000 } } });
    expect(await getToken()).toBe('cached');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refreshes a token that expires within three minutes', async () => {
    await fakeBrowser.storage.session.set({ tokens: { 'graph|': { token: 'old', expiresAt: Date.now() + 2 * 60_000 } } });
    mocks.vault.set('rt:graph', 'rt-1');
    fetchMock.mockResolvedValueOnce(tokenResponse({ access: 'new-token' }));
    const before = Date.now();
    expect(await getToken()).toBe('new-token');

    expect(String(fetchMock.mock.calls[0][0])).toBe(TOKEN_URL);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'POST', credentials: 'omit', redirect: 'error' });
    const body = form(0);
    expect(body).toMatchObject({ client_id: GRAPH_POWERSHELL_CLIENT_ID, grant_type: 'refresh_token', refresh_token: 'rt-1' });
    expect(body.scope.split(' ')).toEqual(PIM_SCOPES);
    expect(body).not.toHaveProperty('claims');

    expect(mocks.vault.get('rt:graph')).toBe('rt-2');
    const stored = (await cache())['graph|'];
    expect(stored.token).toBe('new-token');
    expect(stored.expiresAt).toBeGreaterThanOrEqual(before + 3_600_000);
  });

  it('keeps the refresh token when the response has no new one', async () => {
    mocks.vault.set('rt:graph', 'rt-1');
    fetchMock.mockResolvedValueOnce(tokenResponse({ refresh: null }));
    await getToken();
    expect(mocks.vault.get('rt:graph')).toBe('rt-1');
  });

  it('uses the tenant of the signed-in account', async () => {
    await fakeBrowser.storage.local.set({ account: { oid: 'oid-1', upn: 'a@b.c', name: 'A', tenantId: 'tenant-9' } });
    mocks.vault.set('rt:graph', 'rt-1');
    fetchMock.mockResolvedValueOnce(tokenResponse());
    await getToken();
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://login.microsoftonline.com/tenant-9/oauth2/v2.0/token');
  });

  it('caches step-up tokens apart from the normal token', async () => {
    mocks.vault.set('rt:graph', 'rt-1');
    await fakeBrowser.storage.session.set({ tokens: { 'graph|': { token: 'plain', expiresAt: Date.now() + 3_600_000 } } });
    fetchMock.mockResolvedValueOnce(tokenResponse({ access: 'stepped-up' }));
    const claims = authContextClaims('c1');
    expect(await getToken({ claims })).toBe('stepped-up');
    expect(form(0).claims).toBe(claims);
    expect(await cache()).toMatchObject({ 'graph|': { token: 'plain' }, [`graph|${claims}`]: { token: 'stepped-up' } });
    expect(await getToken({ claims })).toBe('stepped-up');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('ignores the cache when asked to', async () => {
    await fakeBrowser.storage.session.set({ tokens: { 'graph|': { token: 'cached', expiresAt: Date.now() + 3_600_000 } } });
    mocks.vault.set('rt:graph', 'rt-1');
    fetchMock.mockResolvedValueOnce(tokenResponse({ access: 'fresh' }));
    expect(await getToken({ forceRefresh: true })).toBe('fresh');
  });

  it('needs a sign-in without a refresh token and does not open a window when silent', async () => {
    await expect(getToken({ interactive: false })).rejects.toBeInstanceOf(InteractionRequiredError);
    expect(mocks.authorize).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('signs in interactively without a refresh token', async () => {
    await fakeBrowser.storage.local.set({ account: { oid: 'oid-1', upn: 'admin@contoso.com', name: 'Admin', tenantId: 'tenant-1' } });
    fetchMock.mockResolvedValueOnce(tokenResponse({ access: 'interactive-token' }));
    const claims = mfaClaims();
    expect(await getToken({ claims })).toBe('interactive-token');
    expect(mocks.authorize).toHaveBeenCalledWith({
      tenant: 'tenant-1',
      clientId: GRAPH_POWERSHELL_CLIENT_ID,
      redirectUri: NATIVE_CLIENT_REDIRECT,
      scopes: PIM_SCOPES,
      claims,
      loginHint: 'admin@contoso.com',
      prompt: undefined,
    });
    expect(form(0)).toMatchObject({ grant_type: 'authorization_code', code: 'code-1', code_verifier: 'verifier-1', redirect_uri: NATIVE_CLIENT_REDIRECT });
    expect(form(0)).not.toHaveProperty('client_secret');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ credentials: 'omit', redirect: 'error' });
  });

  it('signs in again when the refresh token expired', async () => {
    mocks.vault.set('rt:graph', 'rt-expired');
    fetchMock
      .mockResolvedValueOnce(json({ error: 'invalid_grant', error_description: 'AADSTS700082: The refresh token has expired.\r\nTrace' }, 400))
      .mockResolvedValueOnce(tokenResponse({ access: 'after-sign-in' }));
    expect(await getToken()).toBe('after-sign-in');
    expect(mocks.authorize).toHaveBeenCalledTimes(1);
  });

  it('reports why a silent refresh needs the user', async () => {
    mocks.vault.set('rt:graph', 'rt-expired');
    fetchMock.mockResolvedValueOnce(json({ error: 'interaction_required', error_description: 'AADSTS50076: MFA required.\r\nTrace' }, 400));
    const error = await getToken({ interactive: false }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(InteractionRequiredError);
    expect((error as Error).message).toBe('AADSTS50076: MFA required.');
    expect(mocks.authorize).not.toHaveBeenCalled();
  });

  it('does not open a sign-in window for other token errors', async () => {
    mocks.vault.set('rt:graph', 'rt-1');
    fetchMock.mockResolvedValueOnce(json({ error: 'invalid_client', error_description: 'AADSTS7000218: bad client' }, 401));
    await expect(getToken()).rejects.toMatchObject({
      name: 'TokenError',
      error: 'invalid_client',
      message: 'The app registration expects a client secret. Register the redirect URI under Mobile and desktop applications, not Web. (AADSTS7000218)',
    });
    expect(mocks.authorize).not.toHaveBeenCalled();
  });

  it('names the HTTP status when the token endpoint sends no JSON', async () => {
    mocks.vault.set('rt:graph', 'rt-1');
    fetchMock.mockResolvedValueOnce(textResponse('Bad gateway', 502));
    await expect(getToken()).rejects.toMatchObject({ error: 'http_502' });
  });

  it('shares one request between parallel callers', async () => {
    mocks.vault.set('rt:graph', 'rt-1');
    fetchMock.mockImplementation(async () => tokenResponse({ access: 'shared' }));
    const results = await Promise.all([getToken(), getToken(), getToken({ interactive: false })]);
    expect(results).toEqual(['shared', 'shared', 'shared']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('signs in when a silent attempt that was already running fails for that reason', async () => {
    fetchMock.mockImplementation(async () => tokenResponse({ access: 'after-sign-in' }));
    const silent = getToken({ interactive: false });
    const loud = getToken();
    await expect(silent).rejects.toBeInstanceOf(InteractionRequiredError);
    expect(await loud).toBe('after-sign-in');
    expect(mocks.authorize).toHaveBeenCalledTimes(1);
  });

  it('lets a silent caller wait for an interactive attempt that is running', async () => {
    fetchMock.mockImplementation(async () => tokenResponse({ access: 'after-sign-in' }));
    const loud = getToken();
    const silent = getToken({ interactive: false });
    expect(await Promise.all([loud, silent])).toEqual(['after-sign-in', 'after-sign-in']);
    expect(mocks.authorize).toHaveBeenCalledTimes(1);
  });

  it('keeps both tokens when two step-ups finish at the same time', async () => {
    mocks.vault.set('rt:graph', 'rt-1');
    fetchMock.mockImplementation(async (_url, init) => {
      const claims = new URLSearchParams(String(init?.body)).get('claims') ?? '';
      return tokenResponse({ access: claims.includes('c1') ? 'token-c1' : 'token-mfa' });
    });
    const [a, b] = await Promise.all([getToken({ claims: authContextClaims('c1') }), getToken({ claims: mfaClaims() })]);
    expect([a, b]).toEqual(['token-c1', 'token-mfa']);
    const stored = await cache();
    expect(stored[`graph|${authContextClaims('c1')}`]?.token).toBe('token-c1');
    expect(stored[`graph|${mfaClaims()}`]?.token).toBe('token-mfa');
  });

  it('drops expired tokens from the cache when it writes', async () => {
    await fakeBrowser.storage.session.set({ tokens: { 'graph|old': { token: 'x', expiresAt: Date.now() - 1000 } } });
    mocks.vault.set('rt:graph', 'rt-1');
    fetchMock.mockResolvedValueOnce(tokenResponse());
    await getToken();
    expect(Object.keys(await cache())).toEqual(['graph|']);
  });

  it('stores the account from the ID token', async () => {
    mocks.vault.set('rt:graph', 'rt-1');
    fetchMock.mockResolvedValueOnce(tokenResponse({ id: { oid: 'oid-7', tid: 'tid-7', upn: 'u@x.y', name: 'User Seven' } }));
    await getToken();
    expect(await getAccount()).toEqual({ oid: 'oid-7', tenantId: 'tid-7', upn: 'u@x.y', name: 'User Seven' });
  });

  it('reads the account from the access token when there is no ID token, and keeps it without an oid', async () => {
    mocks.vault.set('rt:graph', 'rt-1');
    fetchMock.mockResolvedValueOnce(tokenResponse({ id: null, access: fakeJwt({ oid: 'oid-8', tid: 't', unique_name: 'legacy@x.y' }) }));
    await getToken();
    expect(await getAccount()).toMatchObject({ oid: 'oid-8', upn: 'legacy@x.y', name: '' });

    fetchMock.mockResolvedValueOnce(tokenResponse({ id: null, access: fakeJwt({ aud: 'graph' }) }));
    await getToken({ forceRefresh: true });
    expect(await getAccount()).toMatchObject({ oid: 'oid-8' });
  });
});

describe('tokens from a given time on', () => {
  const claims = authContextClaims('c1');

  it('remembers when it got each token', async () => {
    mocks.vault.set('rt:graph', 'rt-1');
    fetchMock.mockImplementation(async () => tokenResponse({ expiresIn: 4000 }));
    const before = Date.now();
    await getToken();
    await getToken({ claims });
    const after = Date.now();
    for (const stored of Object.values(await cache())) {
      expect(stored.issuedAt).toBeGreaterThanOrEqual(before);
      expect(stored.issuedAt).toBeLessThanOrEqual(after);
      expect(stored.expiresAt).toBe(stored.issuedAt! + 4_000_000);
    }
    expect(Object.keys(await cache())).toHaveLength(2);
  });

  it('uses a cached token the extension got at or after the given time', async () => {
    await cacheToken(claims, { token: 'this-run', issuedAt: 5_000 });
    expect(await getToken({ claims, freshSince: 5_000 })).toBe('this-run');
    expect(await getToken({ claims, freshSince: 4_000 })).toBe('this-run');
    expect(await getToken({ claims })).toBe('this-run');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('asks Entra again instead of using a token from before the given time, and keeps the new one', async () => {
    mocks.vault.set('rt:graph', 'rt-1');
    await cacheToken(claims, { token: 'last-run', issuedAt: 5_000 });
    fetchMock.mockResolvedValueOnce(tokenResponse({ access: 'this-run' }));
    const since = Date.now();

    expect(await getToken({ claims, freshSince: since })).toBe('this-run');
    expect(form(0)).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'rt-1', claims });
    expect((await cache())[`graph|${claims}`]).toMatchObject({ token: 'this-run' });

    // The rest of the run gets the same token without asking again.
    expect(await getToken({ claims, freshSince: since })).toBe('this-run');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('treats a cached token without a time, from an older version, as old', async () => {
    mocks.vault.set('rt:graph', 'rt-1');
    await cacheToken(claims, { token: 'unknown-age' });
    fetchMock.mockResolvedValueOnce(tokenResponse({ access: 'fresh' }));
    expect(await getToken({ claims })).toBe('unknown-age');
    expect(await getToken({ claims, freshSince: 1 })).toBe('fresh');
  });

  it('leaves tokens for other claims alone', async () => {
    mocks.vault.set('rt:graph', 'rt-1');
    await cacheToken(undefined, { token: 'plain', issuedAt: 5_000 });
    await cacheToken(mfaClaims(), { token: 'mfa', issuedAt: 5_000 });
    await cacheToken(claims, { token: 'c1-old', issuedAt: 5_000 });
    fetchMock.mockResolvedValueOnce(tokenResponse({ access: 'c1-new' }));

    expect(await getToken({ claims, freshSince: Date.now() })).toBe('c1-new');
    expect(await getToken()).toBe('plain');
    expect(await getToken({ claims: mfaClaims() })).toBe('mfa');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await cache()).toMatchObject({ 'graph|': { token: 'plain' }, [`graph|${mfaClaims()}`]: { token: 'mfa' } });
  });

  it('still refreshes a token that expires soon, however new it is', async () => {
    mocks.vault.set('rt:graph', 'rt-1');
    await cacheToken(claims, { token: 'expiring', issuedAt: Date.now(), expiresAt: Date.now() + 60_000 });
    fetchMock.mockResolvedValueOnce(tokenResponse({ access: 'renewed' }));
    expect(await getToken({ claims, freshSince: 1 })).toBe('renewed');
  });

  it('opens the sign-in window with the claims when Conditional Access wants a new sign-in', async () => {
    mocks.vault.set('rt:graph', 'rt-1');
    await cacheToken(claims, { token: 'last-run', issuedAt: 5_000 });
    fetchMock
      .mockResolvedValueOnce(
        json(
          {
            error: 'invalid_grant',
            error_description: 'AADSTS70043: The refresh token has expired or is invalid due to sign-in frequency checks by conditional access.\r\nTrace',
          },
          400,
        ),
      )
      .mockResolvedValueOnce(tokenResponse({ access: 'after-mfa' }));

    expect(await getToken({ claims, interactive: true, freshSince: Date.now() })).toBe('after-mfa');

    expect(mocks.authorize).toHaveBeenCalledTimes(1);
    expect(mocks.authorize).toHaveBeenCalledWith(expect.objectContaining({ claims, loginHint: undefined, prompt: undefined }));
    expect(form(1)).toMatchObject({ grant_type: 'authorization_code', code: 'code-1' });
    expect((await cache())[`graph|${claims}`]).toMatchObject({ token: 'after-mfa' });
  });

  it('does not open a window for a silent caller that needs a new sign-in', async () => {
    mocks.vault.set('rt:graph', 'rt-1');
    await cacheToken(claims, { token: 'last-run', issuedAt: 5_000 });
    fetchMock.mockResolvedValueOnce(json({ error: 'interaction_required', error_description: 'AADSTS50076: MFA required.\r\nTrace' }, 400));
    await expect(getToken({ claims, interactive: false, freshSince: Date.now() })).rejects.toBeInstanceOf(InteractionRequiredError);
    expect(mocks.authorize).not.toHaveBeenCalled();
    expect((await cache())[`graph|${claims}`]).toMatchObject({ token: 'last-run' });
  });

  it('does not let a caller that wants a newer token share a request that may return an older one', async () => {
    mocks.vault.set('rt:graph', 'rt-1');
    let n = 0;
    fetchMock.mockImplementation(async () => tokenResponse({ access: `token-${++n}` }));
    const [any, newer] = await Promise.all([getToken({ claims }), getToken({ claims, freshSince: Date.now() + 60_000 })]);
    expect(newer).not.toBe(any);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('lets callers share a request that keeps to their time or a later one', async () => {
    mocks.vault.set('rt:graph', 'rt-1');
    fetchMock.mockImplementation(async () => tokenResponse({ access: 'shared' }));
    const since = Date.now();
    const results = await Promise.all([
      getToken({ claims, freshSince: since }),
      getToken({ claims, freshSince: since - 1000 }),
      getToken({ claims }),
      getToken({ claims, freshSince: since, interactive: false }),
    ]);
    expect(results).toEqual(['shared', 'shared', 'shared', 'shared']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('ignores the time for a forced refresh, which always asks Entra', async () => {
    mocks.vault.set('rt:graph', 'rt-1');
    await cacheToken(claims, { token: 'new-enough', issuedAt: Date.now() });
    fetchMock.mockResolvedValueOnce(tokenResponse({ access: 'forced' }));
    expect(await getToken({ claims, freshSince: 1, forceRefresh: true })).toBe('forced');
  });
});

describe('signIn', () => {
  it('lets the user pick an account in the configured tenant', async () => {
    await fakeBrowser.storage.sync.set({ settings: { ...DEFAULT_SETTINGS, tenant: 'contoso.com' } });
    await fakeBrowser.storage.local.set({ account: { oid: 'oid-1', upn: 'old@contoso.com', name: 'Old', tenantId: 'tenant-1' } });
    fetchMock.mockResolvedValueOnce(tokenResponse());
    const account = await signIn();
    expect(account).toEqual({ oid: 'oid-1', tenantId: 'tenant-1', upn: 'admin@contoso.com', name: 'Admin' });
    expect(mocks.authorize).toHaveBeenCalledWith(expect.objectContaining({ tenant: 'contoso.com', prompt: 'select_account', loginHint: undefined }));
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://login.microsoftonline.com/contoso.com/oauth2/v2.0/token');
    expect(mocks.vault.get('rt:graph')).toBe('rt-2');
    expect((await cache())['graph|']).toBeDefined();
  });

  it('clears the data of a previous, different account', async () => {
    await fakeBrowser.storage.local.set({
      account: { oid: 'someone-else', upn: 'x@y.z', name: 'X', tenantId: 't' },
      snapshot: { items: [] },
      requirements: { a: 1 },
      lastInputs: { a: 1 },
      job: { id: 'j' },
    });
    fetchMock.mockResolvedValueOnce(tokenResponse());
    await signIn();
    const local = await fakeBrowser.storage.local.get(null);
    expect(local).not.toHaveProperty('snapshot');
    expect(local).not.toHaveProperty('requirements');
    expect(local).not.toHaveProperty('lastInputs');
    expect(local).not.toHaveProperty('job');
    expect(local.account).toMatchObject({ oid: 'oid-1' });
  });

  it('signs in and refreshes with an own app registration in its tenant', async () => {
    const own = {
      tenant: 'contoso.onmicrosoft.com',
      graphClientId: '6f1b8a52-93d4-4c7e-b0a1-5d2e9c3f7a48',
      graphRedirectUri: 'https://login.microsoftonline.com/organizations/oauth2/nativeclient',
    };
    await fakeBrowser.storage.sync.set({ settings: { ...DEFAULT_SETTINGS, ...own } });
    fetchMock.mockImplementation(async () => tokenResponse());
    await signIn();
    expect(mocks.authorize).toHaveBeenCalledWith(
      expect.objectContaining({ tenant: own.tenant, clientId: own.graphClientId, redirectUri: own.graphRedirectUri, scopes: PIM_SCOPES }),
    );
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://login.microsoftonline.com/contoso.onmicrosoft.com/oauth2/v2.0/token');
    expect(form(0)).toMatchObject({ client_id: own.graphClientId, redirect_uri: own.graphRedirectUri, grant_type: 'authorization_code' });

    // Later tokens come from the tenant of the account, with the same client.
    await getToken({ forceRefresh: true });
    expect(String(fetchMock.mock.calls[1][0])).toBe('https://login.microsoftonline.com/tenant-1/oauth2/v2.0/token');
    expect(form(1)).toMatchObject({ client_id: own.graphClientId, grant_type: 'refresh_token' });
  });

  it('never puts stored sign-in values that are not valid into a sign-in', async () => {
    await fakeBrowser.storage.sync.set({
      settings: { ...DEFAULT_SETTINGS, tenant: 'evil.example/x?', graphClientId: 'not-a-guid', graphRedirectUri: 'https://evil.example/callback' },
    });
    fetchMock.mockResolvedValueOnce(tokenResponse());
    await signIn();
    expect(mocks.authorize).toHaveBeenCalledWith(
      expect.objectContaining({ tenant: 'organizations', clientId: GRAPH_POWERSHELL_CLIENT_ID, redirectUri: NATIVE_CLIENT_REDIRECT }),
    );
    expect(String(fetchMock.mock.calls[0][0])).toBe(TOKEN_URL);
    expect(form(0)).toMatchObject({ client_id: GRAPH_POWERSHELL_CLIENT_ID, redirect_uri: NATIVE_CLIENT_REDIRECT });
  });

  it('uses the tenant of the settings when the account has none', async () => {
    await fakeBrowser.storage.sync.set({ settings: { ...DEFAULT_SETTINGS, tenant: 'contoso.com' } });
    await fakeBrowser.storage.local.set({ account: { oid: 'oid-1', upn: 'a@b.c', name: 'A', tenantId: '' } });
    mocks.vault.set('rt:graph', 'rt-1');
    fetchMock.mockResolvedValueOnce(tokenResponse());
    await getToken();
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://login.microsoftonline.com/contoso.com/oauth2/v2.0/token');
  });

  it('keeps the data when the same account signs in again', async () => {
    await fakeBrowser.storage.local.set({ account: { ...USER_CLAIMS, upn: 'admin@contoso.com', tenantId: 'tenant-1' }, snapshot: { items: [] } });
    fetchMock.mockResolvedValueOnce(tokenResponse());
    await signIn();
    expect((await fakeBrowser.storage.local.get('snapshot')).snapshot).toEqual({ items: [] });
  });

  it('passes a cancelled sign-in on', async () => {
    mocks.authorize.mockRejectedValueOnce(new Error('Sign-in window was closed before sign-in finished.'));
    await expect(signIn()).rejects.toThrow('Sign-in window was closed');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('signOut', () => {
  it('removes tokens and account data but keeps device preferences', async () => {
    mocks.vault.set('rt:graph', 'rt-1');
    await fakeBrowser.storage.session.set({ tokens: { 'graph|': { token: 't', expiresAt: Date.now() + 1000 } } });
    await fakeBrowser.storage.local.set({
      account: {},
      fociClients: {},
      snapshot: {},
      requirements: {},
      lastInputs: {},
      job: {},
      popupSize: { width: 600, height: 700 },
    });
    await signOut();
    expect(mocks.vault.size).toBe(0);
    expect(await cache()).toEqual({});
    expect(await fakeBrowser.storage.local.get(null)).toEqual({ popupSize: { width: 600, height: 700 } });
  });
});

describe('cachedClaims', () => {
  it('decodes the cached token for the given claims request', async () => {
    const claims = mfaClaims();
    await fakeBrowser.storage.session.set({
      tokens: {
        [`graph|${claims}`]: { token: fakeJwt({ amr: ['pwd', 'mfa'] }), expiresAt: Date.now() + 60_000 },
        'graph|': { token: 'not-a-jwt', expiresAt: Date.now() + 60_000 },
        'graph|old': { token: fakeJwt({}), expiresAt: Date.now() - 1 },
      },
    });
    expect(await cachedClaims(claims)).toEqual({ amr: ['pwd', 'mfa'] });
    expect(await cachedClaims()).toBeNull();
    expect(await cachedClaims('old')).toBeNull();
    expect(await cachedClaims('missing')).toBeNull();
  });
});
