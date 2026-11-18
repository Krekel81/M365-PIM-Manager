import { browser } from 'wxt/browser';
import { explainAuthError } from './hints';
import { createPkce, randomString } from './pkce';

export interface AuthorizeOptions {
  tenant: string;
  clientId: string;
  redirectUri: string;
  scopes: string[];
  /** Claims request JSON, for example an authentication context step-up. */
  claims?: string;
  loginHint?: string;
  prompt?: 'select_account' | 'login' | 'consent' | 'none';
}

export interface AuthorizeResult {
  code: string;
  verifier: string;
}

export class AuthCancelledError extends Error {
  constructor() {
    super('Sign-in window was closed before sign-in finished.');
    this.name = 'AuthCancelledError';
  }
}

export class AuthorizeError extends Error {
  constructor(
    public readonly error: string,
    description: string,
  ) {
    super(explainAuthError(description || error));
    this.name = 'AuthorizeError';
  }
}

export function authorizeUrl(opts: AuthorizeOptions, challenge: string, state: string): string {
  const url = new URL(`https://login.microsoftonline.com/${encodeURIComponent(opts.tenant)}/oauth2/v2.0/authorize`);
  const p = url.searchParams;
  p.set('client_id', opts.clientId);
  p.set('response_type', 'code');
  p.set('response_mode', 'query');
  p.set('redirect_uri', opts.redirectUri);
  p.set('scope', opts.scopes.join(' '));
  p.set('code_challenge', challenge);
  p.set('code_challenge_method', 'S256');
  p.set('state', state);
  if (opts.claims) p.set('claims', opts.claims);
  if (opts.loginHint) p.set('login_hint', opts.loginHint);
  if (opts.prompt) p.set('prompt', opts.prompt);
  return url.toString();
}

/** True when a navigated URL is the redirect URI (ignoring the query and a trailing slash). */
export function isRedirect(url: string, redirectUri: string): boolean {
  try {
    const a = new URL(url);
    const b = new URL(redirectUri);
    const path = (p: string) => p.replace(/\/+$/, '');
    return a.protocol === b.protocol && a.host === b.host && path(a.pathname) === path(b.pathname);
  } catch {
    return false;
  }
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * Runs the authorization code flow with PKCE in a small popup window. The popup uses the
 * browser's own Microsoft session, so single sign-on and Conditional Access apply as usual.
 * The redirect is caught from the tab URL before the page loads; nothing is served there.
 * Only one sign-in window is open at a time.
 */
export function interactiveAuthorize(opts: AuthorizeOptions): Promise<AuthorizeResult> {
  const run = queue.then(() => runAuthorize(opts));
  queue = run.catch(() => undefined);
  return run;
}

async function runAuthorize(opts: AuthorizeOptions): Promise<AuthorizeResult> {
  const { verifier, challenge } = await createPkce();
  const state = randomString(16);
  const win = await browser.windows.create({
    url: authorizeUrl(opts, challenge, state),
    type: 'popup',
    width: 520,
    height: 720,
    focused: true,
  });
  const windowId = win?.id;
  const tabId = win?.tabs?.[0]?.id;
  if (windowId === undefined || tabId === undefined) throw new Error('Could not open the sign-in window.');

  return new Promise<AuthorizeResult>((resolve, reject) => {
    let done = false;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      browser.tabs.onUpdated.removeListener(onUpdated);
      browser.windows.onRemoved.removeListener(onRemoved);
      browser.windows.remove(windowId).catch(() => undefined);
      fn();
    };
    const onUpdated = (id: number, info: { url?: string }) => {
      if (id !== tabId || !info.url || !isRedirect(info.url, opts.redirectUri)) return;
      const params = new URL(info.url).searchParams;
      const error = params.get('error');
      if (error) {
        finish(() => reject(new AuthorizeError(error, params.get('error_description') ?? '')));
        return;
      }
      if (params.get('state') !== state) {
        finish(() => reject(new Error('Sign-in response state did not match.')));
        return;
      }
      const code = params.get('code');
      if (!code) {
        finish(() => reject(new Error('Sign-in response had no authorization code.')));
        return;
      }
      finish(() => resolve({ code, verifier }));
    };
    const onRemoved = (id: number) => {
      if (id === windowId) finish(() => reject(new AuthCancelledError()));
    };
    browser.tabs.onUpdated.addListener(onUpdated);
    browser.windows.onRemoved.addListener(onRemoved);
  });
}
