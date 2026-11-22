import { browser } from 'wxt/browser';
import type { Account } from '../model';
import { loadSettings, type Settings } from '../settings';
import { interactiveAuthorize } from './authorize';
import { explainAuthError } from './hints';
import { decodeJwt, type JwtClaims } from './jwt';
import { installOriginRule, isOriginError, type OriginRuleMode } from './origin-rule';
import { vaultClear, vaultGet, vaultSet } from './vault';

/** Only what PIM needs. The account comes from the ID token, so there is no User.Read. */
const SCOPES = [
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

/** Claims request that asks Entra for a token carrying an authentication context. */
export function authContextClaims(value: string): string {
  return JSON.stringify({ access_token: { acrs: { essential: true, value } } });
}

/** Claims request that asks Entra for a token proving MFA. */
export function mfaClaims(): string {
  return JSON.stringify({ access_token: { amr: { essential: true, values: ['mfa'] } } });
}

export class InteractionRequiredError extends Error {
  constructor(message = 'Sign-in is needed.') {
    super(message);
    this.name = 'InteractionRequiredError';
  }
}

export class TokenError extends Error {
  constructor(
    public readonly error: string,
    public readonly description: string,
  ) {
    super(explainAuthError(description.split('\r\n')[0] || error));
    this.name = 'TokenError';
  }

  get needsInteraction(): boolean {
    return this.error === 'interaction_required' || this.error === 'invalid_grant' || this.error === 'consent_required';
  }
}

export class OriginBlockedError extends Error {
  constructor() {
    super(
      'Microsoft refused the token request because the browser added an Origin header. ' +
        'Use your own app registration (see Settings, Advanced) or report your browser version.',
    );
    this.name = 'OriginBlockedError';
  }
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  id_token?: string;
  expires_in: number;
}

interface CachedToken {
  token: string;
  expiresAt: number;
  /** When the extension got the token. Tokens cached by older versions lack it. */
  issuedAt?: number;
}

const ACCOUNT_KEY = 'account';
const SESSION_CACHE_KEY = 'tokens';
const REFRESH_TOKEN = 'rt:graph';
const EXPIRY_MARGIN_MS = 3 * 60 * 1000;

/** Token requests that are running, per cache key. `fresh` is the freshSince the request keeps to. */
const inflight = new Map<string, { run: Promise<string>; interactive: boolean; fresh: number }>();
let cacheWrites: Promise<void> = Promise.resolve();
let originMode: OriginRuleMode | null = null;
let originRule: Promise<void> | null = null;

function cacheKey(claims?: string): string {
  return `graph|${claims ?? ''}`;
}

export async function getAccount(): Promise<Account | null> {
  return ((await browser.storage.local.get(ACCOUNT_KEY))[ACCOUNT_KEY] as Account | undefined) ?? null;
}

async function tenantFor(s: Settings): Promise<string> {
  const account = await getAccount();
  return account?.tenantId || s.tenant;
}

async function readCache(): Promise<Record<string, CachedToken>> {
  return ((await browser.storage.session.get(SESSION_CACHE_KEY))[SESSION_CACHE_KEY] ?? {}) as Record<string, CachedToken>;
}

/** Writes one token. Writes run one at a time, so parallel step-ups cannot drop each other's token. */
function writeCache(key: string, token: CachedToken): Promise<void> {
  const run = cacheWrites.then(async () => {
    const all = await readCache();
    const now = Date.now();
    for (const [k, v] of Object.entries(all)) if (v.expiresAt < now) delete all[k];
    all[key] = token;
    await browser.storage.session.set({ [SESSION_CACHE_KEY]: all });
  });
  cacheWrites = run.catch(() => undefined);
  return run;
}

/** Installs the Origin rule for a mode. Requests that run at the same time wait for the same install. */
function useOriginRule(mode: OriginRuleMode): Promise<void> {
  originMode = mode;
  const run: Promise<void> = installOriginRule(mode).catch((e: unknown) => {
    // Install again on the next request.
    if (originRule === run) {
      originRule = null;
      originMode = null;
    }
    throw e;
  });
  originRule = run;
  return run;
}

async function postToken(tenant: string, body: Record<string, string>): Promise<TokenResponse> {
  await (originRule ?? useOriginRule('extension-only'));
  for (let attempt = 0; attempt < 2; attempt++) {
    const sentWith = originMode;
    const res = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body).toString(),
      credentials: 'omit',
      // The token endpoint answers directly. A redirect would take the refresh token somewhere else.
      redirect: 'error',
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.ok) return json as unknown as TokenResponse;
    const description = String(json.error_description ?? '');
    if (isOriginError(description)) {
      if (attempt === 0 && sentWith === 'extension-only') {
        // Retry with a broader rule in case the initiator did not match. A parallel request may have switched already.
        await (originMode === 'no-tab' && originRule ? originRule : useOriginRule('no-tab'));
        continue;
      }
      throw new OriginBlockedError();
    }
    throw new TokenError(String(json.error ?? `http_${res.status}`), description);
  }
  throw new OriginBlockedError();
}

function accountFromClaims(c: JwtClaims): Account {
  return {
    oid: c.oid ?? '',
    tenantId: c.tid ?? '',
    upn: c.preferred_username ?? c.upn ?? c.unique_name ?? '',
    name: c.name ?? '',
  };
}

async function storeResponse(key: string, r: TokenResponse): Promise<string> {
  if (r.refresh_token) await vaultSet(REFRESH_TOKEN, r.refresh_token);
  const claims = decodeJwt(r.id_token ?? r.access_token);
  if (claims.oid) {
    const previous = await getAccount();
    const account = accountFromClaims(claims);
    if (!previous || previous.oid !== account.oid || previous.upn !== account.upn) {
      await browser.storage.local.set({ [ACCOUNT_KEY]: account });
    }
  }
  const now = Date.now();
  await writeCache(key, { token: r.access_token, expiresAt: now + r.expires_in * 1000, issuedAt: now });
  return r.access_token;
}

async function refresh(s: Settings, claims?: string): Promise<TokenResponse> {
  const rt = await vaultGet(REFRESH_TOKEN);
  if (!rt) throw new InteractionRequiredError();
  const body: Record<string, string> = {
    client_id: s.graphClientId,
    grant_type: 'refresh_token',
    refresh_token: rt,
    scope: SCOPES.join(' '),
  };
  if (claims) body.claims = claims;
  return postToken(await tenantFor(s), body);
}

async function interactive(s: Settings, claims?: string, prompt?: 'select_account'): Promise<TokenResponse> {
  const account = await getAccount();
  const tenant = prompt ? s.tenant : await tenantFor(s);
  const { code, verifier } = await interactiveAuthorize({
    tenant,
    clientId: s.graphClientId,
    redirectUri: s.graphRedirectUri,
    scopes: SCOPES,
    claims,
    loginHint: prompt ? undefined : account?.upn || undefined,
    prompt,
  });
  return postToken(tenant, {
    client_id: s.graphClientId,
    grant_type: 'authorization_code',
    code,
    redirect_uri: s.graphRedirectUri,
    code_verifier: verifier,
    scope: SCOPES.join(' '),
  });
}

export interface TokenOptions {
  /** Claims request JSON for step-up (authentication context or MFA). */
  claims?: string;
  /** Allow opening a sign-in window. Defaults to true. */
  interactive?: boolean;
  /** Ignore cached access tokens. */
  forceRefresh?: boolean;
  /**
   * Ignore cached access tokens the extension got before this time (milliseconds since 1970). An
   * activation run passes its start for an authentication context, so Entra gets asked again on
   * every run and a Conditional Access policy that wants a sign-in every time can ask for one.
   */
  freshSince?: number;
}

/** Returns a Microsoft Graph access token, refreshing or signing in as needed. */
export function getToken(opts: TokenOptions = {}): Promise<string> {
  const key = cacheKey(opts.claims);
  const interactive = opts.interactive !== false;
  const fresh = opts.freshSince ?? 0;
  const existing = inflight.get(key);
  // A running request may return a cached token, so it only serves callers that accept that token.
  if (existing && !opts.forceRefresh && existing.fresh >= fresh) {
    // A silent attempt cannot do what this call may do, so sign in after it when it fails for that reason.
    if (interactive && !existing.interactive) {
      return existing.run.catch((e) => (e instanceof InteractionRequiredError ? getToken(opts) : Promise.reject(e)));
    }
    return existing.run;
  }
  const entry = { run: acquire(key, opts), interactive, fresh };
  inflight.set(key, entry);
  entry.run
    .finally(() => {
      if (inflight.get(key) === entry) inflight.delete(key);
    })
    .catch(() => undefined);
  return entry.run;
}

async function acquire(key: string, opts: TokenOptions): Promise<string> {
  if (!opts.forceRefresh) {
    const cached = (await readCache())[key];
    const fresh = (cached?.issuedAt ?? 0) >= (opts.freshSince ?? 0);
    if (cached && fresh && cached.expiresAt - EXPIRY_MARGIN_MS > Date.now()) return cached.token;
  }
  const s = await loadSettings();
  try {
    return await storeResponse(key, await refresh(s, opts.claims));
  } catch (e) {
    const needsUser = e instanceof InteractionRequiredError || (e instanceof TokenError && e.needsInteraction);
    if (!needsUser) throw e;
    if (opts.interactive === false) throw new InteractionRequiredError(e instanceof Error ? e.message : undefined);
  }
  return storeResponse(key, await interactive(s, opts.claims));
}

/** Interactive sign-in with account selection. Clears data of a previous account. */
export async function signIn(): Promise<Account> {
  const s = await loadSettings();
  const before = await getAccount();
  const r = await interactive(s, undefined, 'select_account');
  const after = accountFromClaims(decodeJwt(r.id_token ?? r.access_token));
  if (before && before.oid !== after.oid) await signOut();
  await storeResponse(cacheKey(), r);
  return (await getAccount()) ?? after;
}

export async function signOut(): Promise<void> {
  await vaultClear();
  await browser.storage.session.remove(SESSION_CACHE_KEY);
  await browser.storage.local.remove([ACCOUNT_KEY, 'fociClients', 'snapshot', 'requirements', 'lastInputs', 'job']);
}

/** Claims of the cached token, used to check whether a step-up is still needed. */
export async function cachedClaims(claims?: string): Promise<JwtClaims | null> {
  const cached = (await readCache())[cacheKey(claims)];
  if (!cached || cached.expiresAt < Date.now()) return null;
  try {
    return decodeJwt(cached.token);
  } catch {
    return null;
  }
}
