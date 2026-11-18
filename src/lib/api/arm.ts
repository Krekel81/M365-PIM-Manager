import { DEFAULT_REQUIREMENTS, type ActiveEntry, type EligibleItem, type Requirements } from '../model';
import { rankAzureRole } from '../sorting';
import { ARM, api, listAll, type RequestOptions } from './http';
import { requirementsFromRules, toIsoDuration, type PolicyRule } from './policy';
import type { ActivateRequest, RequestOutcome } from './graph';

const VERSION = 'api-version=2020-10-01';
const AUTHZ = '/providers/Microsoft.Authorization';

interface ArmResource<P> {
  id: string;
  name: string;
  properties: P;
}

interface Expanded {
  scope?: { id?: string; displayName?: string; type?: string };
  roleDefinition?: { id?: string; displayName?: string; type?: string };
}

interface EligibilityProps {
  scope: string;
  roleDefinitionId: string;
  roleEligibilityScheduleId: string;
  endDateTime: string | null;
  memberType?: string;
  expandedProperties?: Expanded;
}

interface AssignmentProps {
  scope: string;
  roleDefinitionId: string;
  startDateTime: string | null;
  endDateTime: string | null;
  assignmentType?: string;
}

interface RequestProps {
  scope: string;
  roleDefinitionId: string;
  status: string;
  requestType: string;
  createdOn?: string;
}

export function azureKey(scope: string, roleDefinitionId: string): string {
  const guid = roleDefinitionId.split('/').pop()!.toLowerCase();
  return `azure:${scope.toLowerCase()}:${guid}`;
}

const SCOPE_TYPE: Record<string, string> = {
  managementgroup: 'Management group',
  subscription: 'Subscription',
  resourcegroup: 'Resource group',
};

function scopeDetail(scope: string, e?: Expanded): string {
  const name = e?.scope?.displayName ?? scope.split('/').pop() ?? scope;
  const type = SCOPE_TYPE[(e?.scope?.type ?? '').toLowerCase()] ?? (e?.scope?.type ? 'Resource' : '');
  return type ? `${type}: ${name}` : name;
}

export async function loadAzure(): Promise<{ items: EligibleItem[]; active: ActiveEntry[] }> {
  const opts = { interactive: false };
  const [eligible, instances, requests] = await Promise.all([
    listAll<ArmResource<EligibilityProps>>(`${ARM}${AUTHZ}/roleEligibilityScheduleInstances?${VERSION}&$filter=asTarget()`, opts),
    listAll<ArmResource<AssignmentProps>>(`${ARM}${AUTHZ}/roleAssignmentScheduleInstances?${VERSION}&$filter=asTarget()`, opts),
    listAll<ArmResource<RequestProps>>(`${ARM}${AUTHZ}/roleAssignmentScheduleRequests?${VERSION}&$filter=asTarget()`, opts).catch(
      () => [] as ArmResource<RequestProps>[],
    ),
  ]);

  const items = new Map<string, EligibleItem>();
  for (const { properties: p } of eligible) {
    const key = azureKey(p.scope, p.roleDefinitionId);
    if (items.has(key)) continue;
    const name = p.expandedProperties?.roleDefinition?.displayName ?? p.roleDefinitionId.split('/').pop()!;
    const rank = rankAzureRole(p.roleDefinitionId, name, p.scope);
    items.set(key, {
      key,
      kind: 'azure',
      name,
      detail: scopeDetail(p.scope, p.expandedProperties),
      roleDefinitionId: p.roleDefinitionId,
      scope: p.scope,
      eligibilityScheduleId: p.roleEligibilityScheduleId,
      eligibleUntil: p.endDateTime,
      rank,
      isPrivileged: rank >= 80,
      requirements: { ...DEFAULT_REQUIREMENTS },
    });
  }

  const active: ActiveEntry[] = instances.map(({ properties: p }) => ({
    key: azureKey(p.scope, p.roleDefinitionId),
    state: 'active',
    startDateTime: p.startDateTime,
    endDateTime: p.endDateTime,
    permanent: p.assignmentType !== 'Activated',
  }));
  for (const r of requests) {
    const p = r.properties;
    if (p.status !== 'PendingApproval' || p.requestType !== 'SelfActivate') continue;
    active.push({
      key: azureKey(p.scope, p.roleDefinitionId),
      state: 'pending',
      startDateTime: p.createdOn ?? null,
      endDateTime: null,
      permanent: false,
      requestId: r.id,
    });
  }
  return { items: [...items.values()], active };
}

/** Reads the effective PIM policy rules for each Azure item, keyed by item key. Items the user cannot read are skipped. */
export async function loadAzurePolicies(items: EligibleItem[]): Promise<Map<string, Requirements>> {
  const out = new Map<string, Requirements>();
  const azure = items.filter((i) => i.kind === 'azure');
  await Promise.all(
    azure.map(async (item) => {
      try {
        const res = await api<{ value?: ArmResource<{ effectiveRules?: PolicyRule[] }>[] }>(
          `${ARM}${item.scope}${AUTHZ}/roleManagementPolicyAssignments?${VERSION}&$filter=roleDefinitionId eq '${item.roleDefinitionId}'`,
          { interactive: false },
        );
        const rules = res.value?.[0]?.properties.effectiveRules;
        if (rules) out.set(item.key, requirementsFromRules(rules));
      } catch {
        // Not readable for this user; requirements are learned on activation instead.
      }
    }),
  );
  return out;
}

function requestUrl(scope: string): string {
  return `${ARM}${scope}${AUTHZ}/roleAssignmentScheduleRequests/${crypto.randomUUID()}?${VERSION}`;
}

export async function activateArm(r: ActivateRequest, opts: RequestOptions): Promise<RequestOutcome> {
  const res = await api<ArmResource<{ status: string }>>(requestUrl(r.item.scope), {
    ...opts,
    method: 'PUT',
    body: {
      properties: {
        principalId: r.principalId,
        roleDefinitionId: r.item.roleDefinitionId,
        requestType: 'SelfActivate',
        linkedRoleEligibilityScheduleId: r.item.eligibilityScheduleId,
        justification: r.justification,
        scheduleInfo: {
          startDateTime: new Date().toISOString(),
          expiration: { type: 'AfterDuration', duration: toIsoDuration(r.durationMinutes) },
        },
        ticketInfo: r.ticketNumber ? { ticketNumber: r.ticketNumber, ticketSystem: r.ticketSystem || undefined } : undefined,
      },
    },
  });
  return { id: res.id, status: res.properties.status };
}

export async function deactivateArm(principalId: string, item: EligibleItem, opts: RequestOptions = {}): Promise<void> {
  await api(requestUrl(item.scope), {
    ...opts,
    method: 'PUT',
    body: {
      properties: {
        principalId,
        roleDefinitionId: item.roleDefinitionId,
        requestType: 'SelfDeactivate',
        linkedRoleEligibilityScheduleId: item.eligibilityScheduleId,
      },
    },
  });
}

export async function cancelArmRequest(requestId: string): Promise<void> {
  await api(`${ARM}${requestId}/cancel?${VERSION}`, { method: 'POST' });
}
