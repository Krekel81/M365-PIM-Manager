import { DEFAULT_REQUIREMENTS, type ActiveEntry, type EligibleItem, type Requirements } from '../model';
import { rankEntraRole, rankGroup, ENTRA_ROLE_RANKS } from '../sorting';
import { ApiError, api, graphBatch, listAll, type RequestOptions } from './http';
import { requirementsFromRules, toIsoDuration, type PolicyRule } from './policy';

const RM = '/roleManagement/directory';
const PAG = '/identityGovernance/privilegedAccess/group';
const ME = "filterByCurrentUser(on='principal')";

interface RoleDefinition {
  id: string;
  displayName: string;
  templateId?: string;
  isBuiltIn?: boolean;
  isPrivileged?: boolean;
}

interface EntraEligibility {
  roleDefinitionId: string;
  directoryScopeId: string;
  endDateTime: string | null;
  memberType?: string;
  roleDefinition?: RoleDefinition;
}

interface EntraAssignmentInstance {
  principalId?: string;
  roleDefinitionId: string;
  directoryScopeId: string;
  startDateTime: string | null;
  endDateTime: string | null;
  assignmentType?: string;
  memberType?: string;
}

interface ScheduleRequest {
  id: string;
  status: string;
  action?: string;
  roleDefinitionId?: string;
  directoryScopeId?: string;
  groupId?: string;
  accessId?: 'member' | 'owner';
  createdDateTime?: string;
}

interface GroupEligibility {
  groupId: string;
  accessId: 'member' | 'owner';
  endDateTime: string | null;
  memberType?: string;
  group?: { id: string; displayName: string };
}

interface GroupAssignmentInstance {
  principalId?: string;
  groupId: string;
  accessId: 'member' | 'owner';
  startDateTime: string | null;
  endDateTime: string | null;
  assignmentType?: string;
}

interface PolicyAssignment {
  roleDefinitionId: string;
  scopeId: string;
  policy?: { rules?: PolicyRule[] };
}

/**
 * True when an assignment schedule instance comes from a PIM activation. Directory roles return
 * "Activated" and PIM for Groups returns "activated", so compare without case.
 */
export function isActivation(assignmentType: string | undefined): boolean {
  return assignmentType?.toLowerCase() === 'activated';
}

export function entraKey(roleDefinitionId: string, directoryScopeId: string): string {
  return `entra:${roleDefinitionId.toLowerCase()}:${directoryScopeId || '/'}`;
}

export function groupKey(groupId: string, accessId: string): string {
  return `group:${groupId.toLowerCase()}:${accessId}`;
}

function scopeLabel(directoryScopeId: string): string {
  if (!directoryScopeId || directoryScopeId === '/') return 'Directory';
  if (directoryScopeId.startsWith('/administrativeUnits/')) return 'Administrative unit';
  return directoryScopeId;
}

function isPending(r: ScheduleRequest): boolean {
  return r.status === 'PendingApproval' || r.status === 'PendingApprovalProvisioning';
}

export async function loadEntra(): Promise<{ items: EligibleItem[]; active: ActiveEntry[] }> {
  const [eligible, instances, requests] = await Promise.all([
    listAll<EntraEligibility>(`${RM}/roleEligibilityScheduleInstances/${ME}?$expand=roleDefinition`, { interactive: false }),
    listAll<EntraAssignmentInstance>(`${RM}/roleAssignmentScheduleInstances/${ME}`, { interactive: false }),
    listAll<ScheduleRequest>(`${RM}/roleAssignmentScheduleRequests/${ME}?$filter=status eq 'PendingApproval'`, {
      interactive: false,
    }).catch(() => [] as ScheduleRequest[]),
  ]);

  const items = new Map<string, EligibleItem>();
  for (const e of eligible) {
    const key = entraKey(e.roleDefinitionId, e.directoryScopeId);
    if (items.has(key)) continue;
    const def = e.roleDefinition;
    const name = def?.displayName ?? e.roleDefinitionId;
    items.set(key, {
      key,
      kind: 'entra',
      name,
      detail: scopeLabel(e.directoryScopeId),
      roleDefinitionId: e.roleDefinitionId,
      scope: e.directoryScopeId || '/',
      eligibleUntil: e.endDateTime,
      rank: rankEntraRole(def?.templateId ?? e.roleDefinitionId, name, !!def?.isPrivileged),
      isPrivileged: !!def?.isPrivileged || (ENTRA_ROLE_RANKS[(def?.templateId ?? '').toLowerCase()] ?? 0) >= 80,
      requirements: { ...DEFAULT_REQUIREMENTS },
    });
  }

  const active: ActiveEntry[] = instances.map((i) => ({
    key: entraKey(i.roleDefinitionId, i.directoryScopeId),
    state: 'active',
    startDateTime: i.startDateTime,
    endDateTime: i.endDateTime,
    permanent: !isActivation(i.assignmentType),
  }));
  for (const r of requests.filter(isPending)) {
    if (!r.roleDefinitionId || r.action === 'selfDeactivate') continue;
    active.push({
      key: entraKey(r.roleDefinitionId, r.directoryScopeId ?? '/'),
      state: 'pending',
      startDateTime: r.createdDateTime ?? null,
      endDateTime: null,
      permanent: false,
      requestId: r.id,
    });
  }
  return { items: [...items.values()], active };
}

export async function loadGroups(): Promise<{ items: EligibleItem[]; active: ActiveEntry[] }> {
  const [eligible, instances, requests] = await Promise.all([
    listAll<GroupEligibility>(`${PAG}/eligibilityScheduleInstances/${ME}?$expand=group`, { interactive: false }),
    listAll<GroupAssignmentInstance>(`${PAG}/assignmentScheduleInstances/${ME}`, { interactive: false }),
    listAll<ScheduleRequest>(`${PAG}/assignmentScheduleRequests/${ME}?$filter=status eq 'PendingApproval'`, {
      interactive: false,
    }).catch(() => [] as ScheduleRequest[]),
  ]);

  const groupIds = [...new Set(eligible.map((e) => e.groupId))];
  const granted = await rolesGrantedToGroups(groupIds).catch(() => new Map<string, number[]>());

  const items = new Map<string, EligibleItem>();
  for (const e of eligible) {
    const key = groupKey(e.groupId, e.accessId);
    if (items.has(key)) continue;
    const ranks = granted.get(e.groupId) ?? [];
    items.set(key, {
      key,
      kind: 'group',
      name: e.group?.displayName ?? e.groupId,
      detail: e.accessId === 'owner' ? 'Owner' : 'Member',
      roleDefinitionId: e.accessId,
      scope: e.groupId,
      accessId: e.accessId,
      eligibleUntil: e.endDateTime,
      rank: rankGroup(ranks, e.accessId),
      isPrivileged: ranks.some((r) => r >= 80),
      requirements: { ...DEFAULT_REQUIREMENTS },
    });
  }

  const active: ActiveEntry[] = instances.map((i) => ({
    key: groupKey(i.groupId, i.accessId),
    state: 'active',
    startDateTime: i.startDateTime,
    endDateTime: i.endDateTime,
    permanent: !isActivation(i.assignmentType),
  }));
  for (const r of requests.filter(isPending)) {
    if (!r.groupId || !r.accessId || r.action === 'selfDeactivate') continue;
    active.push({
      key: groupKey(r.groupId, r.accessId),
      state: 'pending',
      startDateTime: r.createdDateTime ?? null,
      endDateTime: null,
      permanent: false,
      requestId: r.id,
    });
  }
  return { items: [...items.values()], active };
}

/** For each group, the ranks of the Entra roles it holds or is eligible for. */
async function rolesGrantedToGroups(groupIds: string[]): Promise<Map<string, number[]>> {
  const out = new Map<string, number[]>();
  if (groupIds.length === 0) return out;
  const urls = groupIds.flatMap((id) => [
    `${RM}/roleAssignments?$filter=principalId eq '${id}'&$expand=roleDefinition`,
    `${RM}/roleEligibilitySchedules?$filter=principalId eq '${id}'&$expand=roleDefinition`,
  ]);
  const results = await graphBatch<{ value?: { roleDefinitionId: string; roleDefinition?: RoleDefinition }[] }>(urls, {
    interactive: false,
  });
  groupIds.forEach((id, i) => {
    const ranks: number[] = [];
    for (const r of [results[i * 2], results[i * 2 + 1]]) {
      if (!r || r.status >= 300) continue;
      for (const a of r.body.value ?? []) {
        const def = a.roleDefinition;
        ranks.push(rankEntraRole(def?.templateId ?? a.roleDefinitionId, def?.displayName ?? '', !!def?.isPrivileged));
      }
    }
    out.set(id, ranks);
  });
  return out;
}

/**
 * Reads the PIM policies for Entra roles. Reading policies needs a directory reader role, so this
 * often fails for regular admins; callers then fall back to requirements learned from activations.
 */
export async function loadEntraPolicies(): Promise<Map<string, Requirements>> {
  const assignments = await listAll<PolicyAssignment>(
    `/policies/roleManagementPolicyAssignments?$filter=scopeId eq '/' and scopeType eq 'DirectoryRole'&$expand=policy($expand=rules)`,
    { interactive: false },
  );
  const out = new Map<string, Requirements>();
  for (const a of assignments) out.set(a.roleDefinitionId.toLowerCase(), requirementsFromRules(a.policy?.rules ?? []));
  return out;
}

/** Reads the PIM policies for the given groups and access types, keyed by item key. */
export async function loadGroupPolicies(items: EligibleItem[]): Promise<Map<string, Requirements>> {
  const out = new Map<string, Requirements>();
  const groups = items.filter((i) => i.kind === 'group');
  if (groups.length === 0) return out;
  const urls = groups.map(
    (g) =>
      `/policies/roleManagementPolicyAssignments?$filter=scopeId eq '${g.scope}' and scopeType eq 'Group' and roleDefinitionId eq '${g.accessId}'&$expand=policy($expand=rules)`,
  );
  const results = await graphBatch<{ value?: PolicyAssignment[] }>(urls, { interactive: false });
  groups.forEach((g, i) => {
    const r = results[i];
    const a = r && r.status < 300 ? r.body.value?.[0] : undefined;
    if (a) out.set(g.key, requirementsFromRules(a.policy?.rules ?? []));
  });
  return out;
}

export interface ActivateRequest {
  principalId: string;
  item: EligibleItem;
  justification: string;
  durationMinutes: number;
  ticketNumber?: string;
  ticketSystem?: string;
}

export interface RequestOutcome {
  id: string;
  status: string;
}

function ticketInfo(r: ActivateRequest) {
  return r.ticketNumber ? { ticketNumber: r.ticketNumber, ticketSystem: r.ticketSystem || undefined } : undefined;
}

export async function activateGraph(r: ActivateRequest, opts: RequestOptions): Promise<RequestOutcome> {
  const scheduleInfo = {
    startDateTime: new Date().toISOString(),
    expiration: { type: 'AfterDuration', duration: toIsoDuration(r.durationMinutes) },
  };
  if (r.item.kind === 'entra') {
    return api<RequestOutcome>(`${RM}/roleAssignmentScheduleRequests`, {
      ...opts,
      method: 'POST',
      body: {
        action: 'selfActivate',
        principalId: r.principalId,
        roleDefinitionId: r.item.roleDefinitionId,
        directoryScopeId: r.item.scope,
        justification: r.justification,
        scheduleInfo,
        ticketInfo: ticketInfo(r),
      },
    });
  }
  return api<RequestOutcome>(`${PAG}/assignmentScheduleRequests`, {
    ...opts,
    method: 'POST',
    body: {
      action: 'selfActivate',
      accessId: r.item.accessId,
      principalId: r.principalId,
      groupId: r.item.scope,
      justification: r.justification,
      scheduleInfo,
      ticketInfo: ticketInfo(r),
    },
  });
}

/**
 * Sends a selfDeactivate request. PIM for Groups documents scheduleInfo as required, so both kinds
 * send a start time and a justification.
 */
export async function deactivateGraph(
  principalId: string,
  item: EligibleItem,
  justification: string,
  opts: RequestOptions = {},
): Promise<void> {
  const scheduleInfo = { startDateTime: new Date().toISOString() };
  if (item.kind === 'entra') {
    await api(`${RM}/roleAssignmentScheduleRequests`, {
      ...opts,
      method: 'POST',
      body: {
        action: 'selfDeactivate',
        principalId,
        roleDefinitionId: item.roleDefinitionId,
        directoryScopeId: item.scope,
        justification,
        scheduleInfo,
      },
    });
    return;
  }
  await api(`${PAG}/assignmentScheduleRequests`, {
    ...opts,
    method: 'POST',
    body: {
      action: 'selfDeactivate',
      accessId: item.accessId,
      principalId,
      groupId: item.scope,
      justification,
      scheduleInfo,
    },
  });
}

/**
 * Finds the running PIM activation for an item, as Microsoft reports it right now. Returns the
 * principal that holds it, or null when nothing is activated any more.
 */
export async function findActivation(item: EligibleItem): Promise<{ principalId?: string } | null> {
  if (item.kind === 'entra') {
    const instances = await listAll<EntraAssignmentInstance>(`${RM}/roleAssignmentScheduleInstances/${ME}`, {
      interactive: false,
    });
    const hit = instances.find(
      (i) => entraKey(i.roleDefinitionId, i.directoryScopeId) === item.key && isActivation(i.assignmentType),
    );
    return hit ? { principalId: hit.principalId } : null;
  }
  const instances = await listAll<GroupAssignmentInstance>(`${PAG}/assignmentScheduleInstances/${ME}`, {
    interactive: false,
  });
  const hit = instances.find((i) => groupKey(i.groupId, i.accessId) === item.key && isActivation(i.assignmentType));
  return hit ? { principalId: hit.principalId } : null;
}

export async function cancelGraphRequest(item: EligibleItem, requestId: string): Promise<void> {
  const base = item.kind === 'entra' ? `${RM}/roleAssignmentScheduleRequests` : `${PAG}/assignmentScheduleRequests`;
  await api(`${base}/${requestId}/cancel`, { method: 'POST' });
}

export { ApiError };
