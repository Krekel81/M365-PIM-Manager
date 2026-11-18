import { browser } from 'wxt/browser';
import type { Account } from '../model';
import { loadSettings, type Settings } from '../settings';
import { interactiveAuthorize } from './authorize';
import { decodeJwt, type JwtClaims } from './jwt';
import { installOriginRule, isOriginError } from './origin-rule';
import { vaultClear, vaultGet, vaultSet } from './vault';

export type Resource = 'graph' | 'arm';

const BASE_SCOPES = ['openid', 'profile', 'offline_access'];

export const GRAPH_SCOPES = [
  'User.Read',
  'RoleManagement.Read.Directory',
  'RoleEligibilitySchedule.Read.Directory',
  'RoleAssignmentSchedule.ReadWrite.Directory',
  'RoleManagementPolicy.Read.Directory',
  'PrivilegedEligibilitySchedule.Read.AzureADGroup',
  'PrivilegedAssignmentSchedule.ReadWrite.AzureADGroup',
  'RoleManagementPolicy.Read.AzureADGroup',
];

export const ARM_SCOPES = ['https://management.azure.com/user_impersonation'];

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
    super(description.split('\r\n')[0] || error);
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
  /** "1" when the client belongs to Microsoft's family of clients that can share refresh tokens. */
  foci?: string;
}

interface CachedToken {
  token: string;
  expiresAt: number;
}

const ACCOUNT_KEY = 'account';
const SESSION_CACHE_KEY = 'tokens';
const EXPIRY_MARGIN_MS = 3 * 60 * 1000;

const inflight = new Map<string, Promise<string>>();
let originMode: 'extension-only' | 'no-tab' | null = null;

function cacheKey(resource: Resource, claims?: string): string {
  return `${resource}|${claims ?? ''}`;
}

function clientFor(resource: Resource, s: Settings) {
  return resource === 'graph'
    ? { clientId: s.graphClientId, redirectUri: s.graphRedirectUri, scopes: [...BASE_SCOPES, ...GRAPH_SCOPES] }
    : { clientId: s.armClientId, redirectUri: s.armRedirectUri, scopes: [...BASE_SCOPES, ...ARM_SCOPES] };
}

export async function getAccount(): Promise<Account | null> {
  return ((await browser.storage.local.get(ACCOUNT_KEY))[ACCOUNT_KEY] as Account | undefined) ?? null;
}

async function tenantFor(s: Settings): Promise<string> {
  const account = await getAccount();
  return account?.tenantId ?? s.tenant;
}

async function readCache(): Promise<Record<string, CachedToken>> {
  return ((await browser.storage.session.get(SESSION_CACHE_KEY))[SESSION_CACHE_KEY] ?? {}) as Record<string, CachedToken>;
}

async function writeCache(key: string, token: CachedToken): Promise<void> {
  const all = await readCache();
  const now = Date.now();
  for (const [k, v] of Object.entries(all)) if (v.expiresAt < now) delete all[k];
  all[key] = token;
  await browser.storage.session.set({ [SESSION_CACHE_KEY]: all });
}

async function ensureOriginRule(): Promise<void> {
  if (originMode) return;
  originMode = 'extension-only';
  await installOriginRule(originMode);
}

async function postToken(tenant: string, body: Record<string, string>): Promise<TokenResponse> {
  await ensureOriginRule();
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body).toString(),
      credentials: 'omit',
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.ok) return json as unknown as TokenResponse;
    const description = String(json.error_description ?? '');
    if (isOriginError(description)) {
      if (attempt === 0 && originMode === 'extension-only') {
        // Retry with a broader rule in case the initiator did not match.
        originMode = 'no-tab';
        await installOriginRule(originMode);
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

const FOCI_KEY = 'fociClients';

async function fociClients(): Promise<string[]> {
  return ((await browser.storage.local.get(FOCI_KEY))[FOCI_KEY] as string[] | undefined) ?? [];
}

async function storeResponse(resource: Resource, key: string, r: TokenResponse, clientId: string): Promise<string> {
  if (r.refresh_token) {
    await vaultSet(`rt:${resource}`, r.refresh_token);
    // Only clients that Entra marks as family members can redeem each other's refresh tokens.
    if (r.foci === '1') {
      await vaultSet('rt:family', r.refresh_token);
      const known = await fociClients();
      if (!known.includes(clientId)) await browser.storage.local.set({ [FOCI_KEY]: [...known, clientId] });
    }
  }
  const claims = decodeJwt(r.id_token ?? r.access_token);
  if (resource === 'graph' && claims.oid) {
    const previous = await getAccount();
    const account = accountFromClaims(claims);
    if (!previous || previous.oid !== account.oid || previous.upn !== account.upn) {
      await browser.storage.local.set({ [ACCOUNT_KEY]: account });
    }
  }
  await writeCache(key, { token: r.access_token, expiresAt: Date.now() + r.expires_in * 1000 });
  return r.access_token;
}

async function refresh(resource: Resource, s: Settings, claims?: string): Promise<TokenResponse> {
  const { clientId, scopes } = clientFor(resource, s);
  const tenant = await tenantFor(s);
  const family = (await fociClients()).includes(clientId) ? await vaultGet('rt:family') : null;
  const candidates = [await vaultGet(`rt:${resource}`), family].filter(
    (t, i, a): t is string => !!t && a.indexOf(t) === i,
  );
  if (candidates.length === 0) throw new InteractionRequiredError();
  let lastError: unknown;
  for (const rt of candidates) {
    try {
      const body: Record<string, string> = {
        client_id: clientId,
        grant_type: 'refresh_token',
        refresh_token: rt,
        scope: scopes.join(' '),
      };
      if (claims) body.claims = claims;
      return await postToken(tenant, body);
    } catch (e) {
      lastError = e;
      if (!(e instanceof TokenError)) throw e;
    }
  }
  throw lastError;
}

async function interactive(
  resource: Resource,
  s: Settings,
  claims?: string,
  prompt?: 'select_account',
): Promise<TokenResponse> {
  const { clientId, redirectUri, scopes } = clientFor(resource, s);
  const account = await getAccount();
  const tenant = prompt ? s.tenant : await tenantFor(s);
  const { code, verifier } = await interactiveAuthorize({
    tenant,
    clientId,
    redirectUri,
    scopes,
    claims,
    loginHint: prompt ? undefined : account?.upn || undefined,
    prompt,
  });
  return postToken(tenant, {
    client_id: clientId,
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    code_verifier: verifier,
    scope: scopes.join(' '),
  });
}

export interface TokenOptions {
  /** Claims request JSON for step-up (authentication context or MFA). */
  claims?: string;
  /** Allow opening a sign-in window. Defaults to true. */
  interactive?: boolean;
  /** Ignore cached access tokens. */
  forceRefresh?: boolean;
}

/** Returns an access token for Graph or Azure Resource Manager, refreshing or signing in as needed. */
export function getToken(resource: Resource, opts: TokenOptions = {}): Promise<string> {
  const key = cacheKey(resource, opts.claims);
  const existing = inflight.get(key);
  if (existing && !opts.forceRefresh) return existing;
  const run = acquire(resource, key, opts).finally(() => inflight.delete(key));
  inflight.set(key, run);
  return run;
}

async function acquire(resource: Resource, key: string, opts: TokenOptions): Promise<string> {
  if (!opts.forceRefresh) {
    const cached = (await readCache())[key];
    if (cached && cached.expiresAt - EXPIRY_MARGIN_MS > Date.now()) return cached.token;
  }
  const s = await loadSettings();
  try {
    return await storeResponse(resource, key, await refresh(resource, s, opts.claims), clientFor(resource, s).clientId);
  } catch (e) {
    const needsUser = e instanceof InteractionRequiredError || (e instanceof TokenError && e.needsInteraction);
    if (!needsUser) throw e;
    if (opts.interactive === false) throw new InteractionRequiredError(e instanceof Error ? e.message : undefined);
  }
  return storeResponse(resource, key, await interactive(resource, s, opts.claims), clientFor(resource, s).clientId);
}

/** Interactive sign-in with account selection. Clears data of a previous account. */
export async function signIn(): Promise<Account> {
  const s = await loadSettings();
  const before = await getAccount();
  const r = await interactive('graph', s, undefined, 'select_account');
  const after = accountFromClaims(decodeJwt(r.id_token ?? r.access_token));
  if (before && before.oid !== after.oid) await signOut();
  await storeResponse('graph', cacheKey('graph'), r, s.graphClientId);
  return (await getAccount()) ?? after;
}

export async function signOut(): Promise<void> {
  await vaultClear();
  await browser.storage.session.remove(SESSION_CACHE_KEY);
  await browser.storage.local.remove([ACCOUNT_KEY, FOCI_KEY, 'snapshot', 'requirements', 'lastInputs', 'job']);
}

/** Claims of the cached token, used to check whether a step-up is still needed. */
export async function cachedClaims(resource: Resource, claims?: string): Promise<JwtClaims | null> {
  const cached = (await readCache())[cacheKey(resource, claims)];
  if (!cached || cached.expiresAt < Date.now()) return null;
  try {
    return decodeJwt(cached.token);
  } catch {
    return null;
  }
}

/** Drops cached access tokens that were issued with step-up claims, for example after a failed activation. */
export async function dropToken(resource: Resource, claims?: string): Promise<void> {
  const all = await readCache();
  delete all[cacheKey(resource, claims)];
  await browser.storage.session.set({ [SESSION_CACHE_KEY]: all });
}
