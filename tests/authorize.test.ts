import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { AuthCancelledError, AuthorizeError, authorizeUrl, interactiveAuthorize, isRedirect, type AuthorizeOptions } from '../src/lib/auth/authorize';
import { base64Url } from '../src/lib/auth/pkce';

const REDIRECT = 'https://login.microsoftonline.com/common/oauth2/nativeclient';
const OPTS: AuthorizeOptions = { tenant: 'organizations', clientId: 'client-1', redirectUri: REDIRECT, scopes: ['openid', 'RoleManagement.Read.Directory'] };

/** Sign-in windows get ids from 100 and their tab the window id plus 1000. */
function mockWindows() {
  let next = 100;
  const create = vi.spyOn(fakeBrowser.windows, 'create').mockImplementation(async () => {
    const id = next++;
    return { id, tabs: [{ id: id + 1000 }] } as never;
  });
  const remove = vi.spyOn(fakeBrowser.windows, 'remove').mockResolvedValue(undefined);
  return { create, remove };
}

function openedUrl(create: ReturnType<typeof mockWindows>['create'], call = 0): URL {
  return new URL((create.mock.calls[call][0] as { url: string }).url);
}

function navigate(tabId: number, url: string): Promise<unknown> {
  return fakeBrowser.tabs.onUpdated.trigger(tabId, { url }, {} as never);
}

function redirect(tabId: number, query: Record<string, string>): Promise<unknown> {
  return navigate(tabId, `${REDIRECT}?${new URLSearchParams(query).toString()}`);
}

describe('interactiveAuthorize', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('opens a sign-in popup and returns the code with the PKCE verifier', async () => {
    const { create, remove } = mockWindows();
    const result = interactiveAuthorize({ ...OPTS, claims: '{"x":1}', loginHint: 'a@b.c', prompt: 'select_account' });
    await vi.waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][0]).toMatchObject({ type: 'popup', width: 520, height: 720, focused: true });
    const url = openedUrl(create);
    expect(url.origin + url.pathname).toBe('https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: 'client-1',
      response_type: 'code',
      response_mode: 'query',
      redirect_uri: REDIRECT,
      scope: 'openid RoleManagement.Read.Directory',
      code_challenge_method: 'S256',
      claims: '{"x":1}',
      login_hint: 'a@b.c',
      prompt: 'select_account',
    });
    const state = url.searchParams.get('state') ?? '';
    expect(state.length).toBeGreaterThan(10);

    // Navigations inside the sign-in pages, other tabs and updates without a URL are ignored.
    await navigate(1100, 'https://login.microsoftonline.com/organizations/login');
    await redirect(7, { code: 'wrong-tab', state });
    await fakeBrowser.tabs.onUpdated.trigger(1100, { status: 'loading' }, {} as never);

    await redirect(1100, { code: 'code-1', state });
    const { code, verifier } = await result;
    expect(code).toBe('code-1');
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    expect(url.searchParams.get('code_challenge')).toBe(base64Url(new Uint8Array(digest)));
    expect(remove).toHaveBeenCalledWith(100);
    expect(fakeBrowser.tabs.onUpdated.hasListeners()).toBe(false);
    expect(fakeBrowser.windows.onRemoved.hasListeners()).toBe(false);
  });

  it('rejects with the error Entra sent back', async () => {
    const { create, remove } = mockWindows();
    const result = interactiveAuthorize(OPTS);
    const outcome = result.catch((e: unknown) => e);
    await vi.waitFor(() => expect(create).toHaveBeenCalled());
    const state = openedUrl(create).searchParams.get('state') ?? '';
    await redirect(1100, { error: 'access_denied', error_description: 'AADSTS65004: User declined to consent.', state });
    const error = await outcome;
    expect(error).toBeInstanceOf(AuthorizeError);
    expect(error).toMatchObject({ error: 'access_denied', message: 'AADSTS65004: User declined to consent.' });
    expect(remove).toHaveBeenCalledWith(100);
  });

  it('says how to fix an error that comes from the app registration', async () => {
    const { create } = mockWindows();
    const outcome = interactiveAuthorize(OPTS).catch((e: unknown) => e);
    await vi.waitFor(() => expect(create).toHaveBeenCalled());
    const state = openedUrl(create).searchParams.get('state') ?? '';
    await redirect(1100, {
      error: 'access_denied',
      error_description: "AADSTS50105: Your administrator has configured the application 'M365 PIM Manager' to block users.",
      state,
    });
    expect(await outcome).toMatchObject({
      error: 'access_denied',
      message: 'Your account is not assigned to this app. Ask an admin to assign you to its enterprise application. (AADSTS50105)',
    });
  });

  it('rejects a response that belongs to another sign-in', async () => {
    const { create } = mockWindows();
    const outcome = interactiveAuthorize(OPTS).catch((e: unknown) => e);
    await vi.waitFor(() => expect(create).toHaveBeenCalled());
    await redirect(1100, { code: 'code-1', state: 'someone-elses-state' });
    expect(await outcome).toMatchObject({ message: 'Sign-in response state did not match.' });
  });

  it('rejects a response without a code', async () => {
    const { create } = mockWindows();
    const outcome = interactiveAuthorize(OPTS).catch((e: unknown) => e);
    await vi.waitFor(() => expect(create).toHaveBeenCalled());
    await redirect(1100, { state: openedUrl(create).searchParams.get('state') ?? '' });
    expect(await outcome).toMatchObject({ message: 'Sign-in response had no authorization code.' });
  });

  it('reports a closed sign-in window as cancelled', async () => {
    const { create, remove } = mockWindows();
    const outcome = interactiveAuthorize(OPTS).catch((e: unknown) => e);
    await vi.waitFor(() => expect(create).toHaveBeenCalled());
    await fakeBrowser.windows.onRemoved.trigger(999);
    await fakeBrowser.windows.onRemoved.trigger(100);
    expect(await outcome).toBeInstanceOf(AuthCancelledError);
    expect(remove).toHaveBeenCalledWith(100);
    expect(fakeBrowser.tabs.onUpdated.hasListeners()).toBe(false);
  });

  it('opens one sign-in window at a time', async () => {
    const { create } = mockWindows();
    const first = interactiveAuthorize(OPTS).catch((e: unknown) => e);
    const second = interactiveAuthorize(OPTS);
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(create).toHaveBeenCalledTimes(1);

    await fakeBrowser.windows.onRemoved.trigger(100);
    expect(await first).toBeInstanceOf(AuthCancelledError);
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    await redirect(1101, { code: 'code-2', state: openedUrl(create, 1).searchParams.get('state') ?? '' });
    expect((await second).code).toBe('code-2');
  });

  it('fails when the browser opens no tab, and still runs the next sign-in', async () => {
    const { create } = mockWindows();
    create.mockResolvedValueOnce({ id: 5 } as never);
    await expect(interactiveAuthorize(OPTS)).rejects.toThrow('Could not open the sign-in window.');

    const next = interactiveAuthorize(OPTS);
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    await redirect(1100, { code: 'code-3', state: openedUrl(create, 1).searchParams.get('state') ?? '' });
    expect((await next).code).toBe('code-3');
  });

  it('leaves optional parameters out of the authorize URL and encodes the tenant', () => {
    const url = new URL(authorizeUrl({ ...OPTS, tenant: 'a/b' }, 'challenge', 'state'));
    expect(url.pathname).toBe('/a%2Fb/oauth2/v2.0/authorize');
    for (const name of ['claims', 'login_hint', 'prompt']) expect(url.searchParams.has(name)).toBe(false);
  });

  it('does not treat invalid or look-alike URLs as the redirect', () => {
    expect(isRedirect('not a url', REDIRECT)).toBe(false);
    expect(isRedirect(`${REDIRECT}/?code=1`, REDIRECT)).toBe(true);
    expect(isRedirect('http://login.microsoftonline.com/common/oauth2/nativeclient?code=1', REDIRECT)).toBe(false);
    expect(isRedirect('https://login.microsoftonline.com.evil.example/common/oauth2/nativeclient?code=1', REDIRECT)).toBe(false);
  });
});

const NATIVE = 'https://login.microsoftonline.com/common/oauth2/nativeclient';

describe('authorize', () => {
  it('builds the authorize URL', () => {
    const url = new URL(
      authorizeUrl(
        {
          tenant: 'contoso.onmicrosoft.com',
          clientId: 'client',
          redirectUri: 'http://localhost',
          scopes: ['openid', 'RoleManagement.Read.Directory'],
          claims: '{"access_token":{}}',
          loginHint: 'a@b.c',
        },
        'challenge',
        'state',
      ),
    );
    expect(url.pathname).toBe('/contoso.onmicrosoft.com/oauth2/v2.0/authorize');
    expect(url.searchParams.get('scope')).toBe('openid RoleManagement.Read.Directory');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('claims')).toBe('{"access_token":{}}');
    expect(url.searchParams.get('login_hint')).toBe('a@b.c');
    expect(url.searchParams.has('prompt')).toBe(false);
  });

  it('recognises the redirect URI', () => {
    expect(isRedirect('http://localhost/?code=1', 'http://localhost')).toBe(true);
    expect(isRedirect('http://localhost?code=1', 'http://localhost/')).toBe(true);
    expect(isRedirect(`${NATIVE}?code=1`, NATIVE)).toBe(true);
    expect(isRedirect('https://login.microsoftonline.com/common/oauth2/v2.0/authorize', NATIVE)).toBe(false);
    expect(isRedirect('http://localhost:8080/?code=1', 'http://localhost')).toBe(false);
  });
});
