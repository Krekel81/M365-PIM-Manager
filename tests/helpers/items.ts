/** Builders for test data. */
import { DEFAULT_REQUIREMENTS, type ActiveEntry, type EligibleItem, type Requirements, type Snapshot } from '@/lib/model';

export function role(id: string, overrides: Partial<EligibleItem> = {}, requirements: Partial<Requirements> = {}): EligibleItem {
  return {
    key: `entra:${id}:/`,
    kind: 'entra',
    name: `Role ${id}`,
    detail: 'Directory',
    roleDefinitionId: id,
    scope: '/',
    eligibleUntil: null,
    rank: 10,
    isPrivileged: false,
    requirements: { ...DEFAULT_REQUIREMENTS, source: 'policy', ...requirements },
    ...overrides,
  };
}

export function group(id: string, overrides: Partial<EligibleItem> = {}, requirements: Partial<Requirements> = {}): EligibleItem {
  return {
    key: `group:${id}:member`,
    kind: 'group',
    name: `Group ${id}`,
    detail: 'Member',
    roleDefinitionId: 'member',
    scope: id,
    accessId: 'member',
    eligibleUntil: null,
    rank: 5,
    isPrivileged: false,
    requirements: { ...DEFAULT_REQUIREMENTS, source: 'policy', ...requirements },
    ...overrides,
  };
}

export function active(key: string, overrides: Partial<ActiveEntry> = {}): ActiveEntry {
  const start = Date.now() - 10 * 60_000;
  return {
    key,
    state: 'active',
    startDateTime: new Date(start).toISOString(),
    endDateTime: new Date(start + 60 * 60_000).toISOString(),
    permanent: false,
    ...overrides,
  };
}

export function pending(key: string, requestId = `req-${key}`): ActiveEntry {
  return { key, state: 'pending', startDateTime: null, endDateTime: null, permanent: false, requestId };
}

export function snapshot(items: EligibleItem[], activeEntries: ActiveEntry[] = [], overrides: Partial<Snapshot> = {}): Snapshot {
  return { items, active: activeEntries, errors: {}, needsSignIn: false, loadedAt: new Date().toISOString(), ...overrides };
}

export const ACCOUNT = { oid: 'oid-1', upn: 'admin@contoso.com', name: 'Admin', tenantId: 'tenant-1' };
