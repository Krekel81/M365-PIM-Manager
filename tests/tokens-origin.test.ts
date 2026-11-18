/**
 * The Origin header rule is module state of tokens.ts, so each scenario loads a fresh copy of the
 * module.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isOriginError, TOKEN_URL_FILTER } from '@/lib/auth/origin-rule';
import { fakes } from './helpers/fake-apis';
import { installFetch, json, type FetchMock } from './helpers/fetch';
import { fakeJwt, USER_CLAIMS } from './helpers/jwt';

const mocks = vi.hoisted(() => ({ vault: new Map<string, string>() }));

vi.mock('@/lib/auth/authorize', () => ({ interactiveAuthorize: vi.fn() }));
vi.mock('@/lib/auth/vault', () => ({
  vaultGet: async (name: string) => mocks.vault.get(name) ?? null,
  vaultSet: async (name: string, value: string | null) => {
    if (value === null) mocks.vault.delete(name);
    else mocks.vault.set(name, value);
  },
  vaultClear: async () => mocks.vault.clear(),
}));

const ORIGIN_ERROR = { error: 'invalid_request', error_description: 'AADSTS9002327: Tokens issued for the Single-Page Application client-type may only be redeemed via cross-origin requests.' };
const ok = () => json({ access_token: fakeJwt(USER_CLAIMS), refresh_token: 'rt-2', expires_in: 3600 });
let fetchMock: FetchMock;

async function freshTokens() {
  vi.resetModules();
  return import('@/lib/auth/tokens');
}

type Rule = { condition: { initiatorDomains?: string[]; tabIds?: number[]; requestMethods?: string[]; urlFilter?: string } };
const installedRules = () =>
  fakes().updateSessionRules.mock.calls.map((c) => (c[0] as { addRules: Rule[]; removeRuleIds: number[] }));

beforeEach(() => {
  mocks.vault.clear();
  mocks.vault.set('rt:graph', 'rt-1');
  fetchMock = installFetch();
});

describe('isOriginError', () => {
  it('recognises the errors Entra sends for an Origin header', () => {
    expect(isOriginError('AADSTS9002326: Cross-origin token redemption is permitted only for the Single-Page Application client-type.')).toBe(true);
    expect(isOriginError(ORIGIN_ERROR.error_description)).toBe(true);
    expect(isOriginError('AADSTS70008: expired')).toBe(false);
    expect(isOriginError(undefined)).toBe(false);
  });
});

/** Reads a declarativeNetRequest urlFilter the way Chrome does, for the parts the rule uses. */
function filterMatches(filter: string, url: string): boolean {
  const body = filter.replace(/^\|/, '').replace(/\|$/, '');
  const pattern = body
    .split('*')
    .map((part) => part.replace(/[.+?^${}()[\]\\/]/g, '\\$&'))
    .join('.*');
  return new RegExp(`${filter.startsWith('|') ? '^' : ''}${pattern}${filter.endsWith('|') ? '$' : ''}`).test(url);
}

describe('token URL filter', () => {
  it('covers the token endpoint of every tenant form the settings allow', () => {
    for (const tenant of ['organizations', 'common', 'contoso.onmicrosoft.com', '72f988bf-86f1-41af-91ab-2d7cd011db47']) {
      expect(filterMatches(TOKEN_URL_FILTER, `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`)).toBe(true);
    }
  });

  it('leaves the sign-in pages and every other host alone', () => {
    for (const url of [
      'https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize?client_id=x',
      'https://login.microsoftonline.com/common/oauth2/nativeclient?code=abc',
      'https://login.microsoftonline.com/organizations/oauth2/v2.0/token?x=1',
      'https://login.microsoftonline.com/organizations/oauth2/token',
      'https://graph.microsoft.com/v1.0/me',
      'https://evil.example/https://login.microsoftonline.com/x/oauth2/v2.0/token',
    ]) {
      expect(filterMatches(TOKEN_URL_FILTER, url)).toBe(false);
    }
  });
});

describe('Origin header rule', () => {
  it('installs a rule for the extension before the first token request, once', async () => {
    const { getToken } = await freshTokens();
    fetchMock.mockImplementation(async () => ok());
    await getToken();
    await getToken({ forceRefresh: true });
    const rules = installedRules();
    expect(rules).toHaveLength(1);
    expect(rules[0].removeRuleIds).toEqual([9001]);
    expect(rules[0].addRules[0].condition).toMatchObject({
      urlFilter: TOKEN_URL_FILTER,
      requestMethods: ['post'],
      tabIds: [-1],
      initiatorDomains: ['test-extension-id'],
    });
  });

  it('retries once with a rule for any initiator when Entra still saw an Origin header', async () => {
    const { getToken } = await freshTokens();
    fetchMock.mockResolvedValueOnce(json(ORIGIN_ERROR, 400)).mockResolvedValueOnce(ok());
    expect(typeof (await getToken())).toBe('string');
    const rules = installedRules();
    expect(rules).toHaveLength(2);
    expect(rules[1].addRules[0].condition).not.toHaveProperty('initiatorDomains');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('explains the problem when the broader rule does not help either', async () => {
    const { getToken } = await freshTokens();
    fetchMock.mockImplementation(async () => json(ORIGIN_ERROR, 400));
    await expect(getToken()).rejects.toMatchObject({ name: 'OriginBlockedError' });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // The broader rule stays in place, so the next request fails at once.
    await expect(getToken()).rejects.toMatchObject({ name: 'OriginBlockedError' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(installedRules()).toHaveLength(2);
  });

  it('lets parallel first requests wait for the same rule install', async () => {
    const { getToken, authContextClaims, mfaClaims } = await freshTokens();
    let release = () => {};
    fakes().updateSessionRules.mockImplementationOnce(
      () =>
        new Promise<undefined>((resolve) => {
          release = () => resolve(undefined);
        }),
    );
    fetchMock.mockImplementation(async () => ok());
    const both = Promise.all([getToken({ claims: authContextClaims('c1') }), getToken({ claims: mfaClaims() })]);
    await vi.waitFor(() => expect(fakes().updateSessionRules).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fetchMock).not.toHaveBeenCalled();

    release();
    await both;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(installedRules()).toHaveLength(1);
  });

  it('retries every parallel request with the broader rule when they all hit the Origin error', async () => {
    const { getToken, authContextClaims, mfaClaims } = await freshTokens();
    fetchMock
      .mockResolvedValueOnce(json(ORIGIN_ERROR, 400))
      .mockResolvedValueOnce(json(ORIGIN_ERROR, 400))
      .mockImplementation(async () => ok());
    const results = await Promise.all([getToken({ claims: authContextClaims('c1') }), getToken({ claims: mfaClaims() })]);
    expect(results.every((t) => typeof t === 'string')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(installedRules()).toHaveLength(2);
  });

  it('installs the rule again after a failed install', async () => {
    const { getToken } = await freshTokens();
    fakes().updateSessionRules.mockRejectedValueOnce(new Error('Rules API unavailable'));
    fetchMock.mockImplementation(async () => ok());
    await expect(getToken()).rejects.toThrow('Rules API unavailable');
    expect(fetchMock).not.toHaveBeenCalled();

    expect(typeof (await getToken())).toBe('string');
    expect(installedRules()).toHaveLength(2);
  });
});
