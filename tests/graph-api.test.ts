import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getToken } from '@/lib/auth/tokens';
import {
  activateGraph,
  cancelGraphRequest,
  deactivateGraph,
  entraKey,
  findActivation,
  groupKey,
  loadEntra,
  loadEntraPolicies,
  loadGroupPolicies,
  loadGroups,
} from '@/lib/api/graph';
import { GRAPH } from '@/lib/api/http';
import { DEFAULT_REQUIREMENTS } from '@/lib/model';
import { bodyOf, graphError, installFetch, json, noContent, urlOf, type FetchMock } from './helpers/fetch';
import { group, role } from './helpers/items';

vi.mock('@/lib/auth/tokens', () => ({ getToken: vi.fn(async () => 'token-1') }));

const GA = '62e90394-69f5-4237-9190-012177145e10';
const READER = 'f2ef992c-3afb-46b9-b7cf-a126ee74c451';
const SEC_OPERATOR = '5f2222b1-57c3-48ba-8ad5-d4759f1fde6f';
const RM = '/roleManagement/directory';
const PAG = '/identityGovernance/privilegedAccess/group';

let fetchMock: FetchMock;
type Answer = unknown | ((url: string, init?: RequestInit) => Response);

/** Answers each request with the first entry whose path part the URL contains. */
function route(table: [string, Answer][]) {
  fetchMock.mockImplementation(async (url, init) => {
    const u = decodeURIComponent(String(url));
    for (const [part, answer] of table) {
      if (u.includes(part)) return typeof answer === 'function' ? (answer as (u: string, i?: RequestInit) => Response)(u, init) : json(answer);
    }
    throw new Error(`Unexpected request: ${u}`);
  });
}

beforeEach(() => {
  vi.mocked(getToken).mockClear();
  fetchMock = installFetch();
});

describe('keys', () => {
  it('builds stable item keys', () => {
    expect(entraKey('ABC', '/')).toBe('entra:abc:/');
    expect(entraKey('abc', '')).toBe('entra:abc:/');
    expect(entraKey('abc', '/administrativeUnits/1')).toBe('entra:abc:/administrativeUnits/1');
    expect(groupKey('G1', 'owner')).toBe('group:g1:owner');
  });
});

describe('loadEntra', () => {
  const eligible = [
    { roleDefinitionId: GA.toUpperCase(), directoryScopeId: '/', endDateTime: '2027-01-01T00:00:00Z', roleDefinition: { id: GA, displayName: 'Global Administrator', templateId: GA, isPrivileged: true } },
    { roleDefinitionId: GA, directoryScopeId: '/', endDateTime: null },
    { roleDefinitionId: 'custom-1', directoryScopeId: '/administrativeUnits/au1', endDateTime: null },
    { roleDefinitionId: READER, directoryScopeId: '', endDateTime: null, roleDefinition: { id: READER, displayName: 'Global Reader', templateId: READER } },
    { roleDefinitionId: 'secop', directoryScopeId: '/apps/1', endDateTime: null, roleDefinition: { id: 'secop', displayName: 'Security Operator', templateId: SEC_OPERATOR, isPrivileged: false } },
  ];
  const instances = [
    { principalId: 'me', roleDefinitionId: GA, directoryScopeId: '/', startDateTime: '2026-11-18T08:00:00Z', endDateTime: '2026-11-18T16:00:00Z', assignmentType: 'Activated' },
    { roleDefinitionId: READER, directoryScopeId: '/', startDateTime: null, endDateTime: null, assignmentType: 'Assigned' },
  ];
  const requests = [
    { id: 'req-1', status: 'PendingApproval', action: 'selfActivate', roleDefinitionId: 'custom-1', directoryScopeId: '/administrativeUnits/au1', createdDateTime: '2026-11-18T08:30:00Z' },
    { id: 'req-2', status: 'PendingApproval', action: 'selfDeactivate', roleDefinitionId: GA, directoryScopeId: '/' },
    { id: 'req-3', status: 'Provisioned', action: 'selfActivate', roleDefinitionId: READER, directoryScopeId: '/' },
    { id: 'req-4', status: 'PendingApprovalProvisioning', action: 'selfActivate' },
    { id: 'req-5', status: 'PendingApprovalProvisioning', action: 'selfActivate', roleDefinitionId: 'secop' },
  ];

  it('maps eligible roles to items, once per role and scope', async () => {
    route([
      [`${RM}/roleEligibilityScheduleInstances`, { value: eligible }],
      [`${RM}/roleAssignmentScheduleInstances`, { value: [] }],
      [`${RM}/roleAssignmentScheduleRequests`, { value: [] }],
    ]);
    const { items } = await loadEntra();
    expect(items.map((i) => i.key)).toEqual([`entra:${GA}:/`, 'entra:custom-1:/administrativeUnits/au1', `entra:${READER}:/`, 'entra:secop:/apps/1']);
    const [ga, custom, reader, secop] = items;
    expect(ga).toMatchObject({ kind: 'entra', name: 'Global Administrator', detail: 'Directory', scope: '/', eligibleUntil: '2027-01-01T00:00:00Z', rank: 100, isPrivileged: true });
    expect(ga.requirements).toEqual(DEFAULT_REQUIREMENTS);
    expect(custom).toMatchObject({ name: 'custom-1', detail: 'Administrative unit', rank: 30, isPrivileged: false });
    expect(reader).toMatchObject({ name: 'Global Reader', detail: 'Directory', scope: '/', rank: 75, isPrivileged: false });
    expect(secop).toMatchObject({ detail: '/apps/1', rank: 80, isPrivileged: true });
  });

  it('reads active and permanent assignments and pending requests', async () => {
    route([
      [`${RM}/roleEligibilityScheduleInstances`, { value: eligible }],
      [`${RM}/roleAssignmentScheduleInstances`, { value: instances }],
      [`${RM}/roleAssignmentScheduleRequests`, { value: requests }],
    ]);
    const { active } = await loadEntra();
    expect(active).toEqual([
      { key: `entra:${GA}:/`, state: 'active', startDateTime: '2026-11-18T08:00:00Z', endDateTime: '2026-11-18T16:00:00Z', permanent: false },
      { key: `entra:${READER}:/`, state: 'active', startDateTime: null, endDateTime: null, permanent: true },
      { key: 'entra:custom-1:/administrativeUnits/au1', state: 'pending', startDateTime: '2026-11-18T08:30:00Z', endDateTime: null, permanent: false, requestId: 'req-1' },
      { key: 'entra:secop:/', state: 'pending', startDateTime: null, endDateTime: null, permanent: false, requestId: 'req-5' },
    ]);
  });

  it('asks Graph only for the signed-in user, without opening a sign-in window', async () => {
    route([
      [`${RM}/roleEligibilityScheduleInstances`, { value: [] }],
      [`${RM}/roleAssignmentScheduleInstances`, { value: [] }],
      [`${RM}/roleAssignmentScheduleRequests`, { value: [] }],
    ]);
    await loadEntra();
    const urls = fetchMock.mock.calls.map((_, i) => urlOf(fetchMock, i));
    expect(urls.every((u) => u.includes("filterByCurrentUser(on='principal')"))).toBe(true);
    expect(urls.some((u) => u.includes('$expand=roleDefinition'))).toBe(true);
    expect(urls.some((u) => u.includes("$filter=status eq 'PendingApproval'"))).toBe(true);
    expect(vi.mocked(getToken).mock.calls.every((c) => c[0]?.interactive === false)).toBe(true);
  });

  it('still loads when pending requests cannot be read', async () => {
    route([
      [`${RM}/roleEligibilityScheduleInstances`, { value: eligible }],
      [`${RM}/roleAssignmentScheduleInstances`, { value: instances }],
      [`${RM}/roleAssignmentScheduleRequests`, () => graphError(403, 'Forbidden', 'No access')],
    ]);
    const { items, active } = await loadEntra();
    expect(items).toHaveLength(4);
    expect(active.every((a) => a.state === 'active')).toBe(true);
  });

  it('fails when eligible roles cannot be read', async () => {
    route([
      [`${RM}/roleEligibilityScheduleInstances`, () => graphError(403, 'Forbidden', 'Missing consent')],
      [`${RM}/roleAssignmentScheduleInstances`, { value: [] }],
      [`${RM}/roleAssignmentScheduleRequests`, { value: [] }],
    ]);
    await expect(loadEntra()).rejects.toMatchObject({ status: 403, message: 'Missing consent' });
  });
});

describe('loadGroups', () => {
  const eligible = [
    { groupId: 'G1', accessId: 'member', endDateTime: null, group: { id: 'G1', displayName: 'PIM Admins' } },
    { groupId: 'G1', accessId: 'owner', endDateTime: '2027-01-01T00:00:00Z', group: { id: 'G1', displayName: 'PIM Admins' } },
    { groupId: 'G1', accessId: 'member', endDateTime: null },
    { groupId: 'g2', accessId: 'member', endDateTime: null },
  ];

  /** Role assignments for G1 grant Global Administrator; the lookups for g2 fail. */
  const batch = (_url: string, init?: RequestInit) => {
    const { requests } = JSON.parse(String(init?.body)) as { requests: { id: string; url: string }[] };
    return json({
      responses: requests.map((r) => {
        if (r.url.includes("'G1'") && r.url.includes('roleAssignments')) {
          return { id: r.id, status: 200, body: { value: [{ roleDefinitionId: GA, roleDefinition: { displayName: 'Global Administrator', templateId: GA } }] } };
        }
        if (r.url.includes("'G1'")) return { id: r.id, status: 200, body: { value: [] } };
        return { id: r.id, status: 403, body: { error: { code: 'Forbidden' } } };
      }),
    });
  };

  it('maps eligible groups to items ranked by the roles they grant', async () => {
    route([
      [`${PAG}/eligibilityScheduleInstances`, { value: eligible }],
      [`${PAG}/assignmentScheduleInstances`, { value: [] }],
      [`${PAG}/assignmentScheduleRequests`, { value: [] }],
      ['/$batch', batch],
    ]);
    const { items } = await loadGroups();
    expect(items.map((i) => i.key)).toEqual(['group:g1:member', 'group:g1:owner', 'group:g2:member']);
    expect(items[0]).toMatchObject({ kind: 'group', name: 'PIM Admins', detail: 'Member', roleDefinitionId: 'member', scope: 'G1', accessId: 'member', rank: 100, isPrivileged: true });
    expect(items[1]).toMatchObject({ detail: 'Owner', accessId: 'owner', rank: 100.5, eligibleUntil: '2027-01-01T00:00:00Z' });
    expect(items[2]).toMatchObject({ name: 'g2', rank: 10, isPrivileged: false });
  });

  it('asks for the roles of each group once, in one batch', async () => {
    route([
      [`${PAG}/eligibilityScheduleInstances`, { value: eligible }],
      [`${PAG}/assignmentScheduleInstances`, { value: [] }],
      [`${PAG}/assignmentScheduleRequests`, { value: [] }],
      ['/$batch', batch],
    ]);
    await loadGroups();
    const batchCall = fetchMock.mock.calls.findIndex((c) => String(c[0]).endsWith('/$batch'));
    const { requests } = bodyOf(fetchMock, batchCall) as { requests: { url: string }[] };
    expect(requests).toHaveLength(4);
    expect(requests.map((r) => r.url.split('?')[0])).toEqual([`${RM}/roleAssignments`, `${RM}/roleEligibilitySchedules`, `${RM}/roleAssignments`, `${RM}/roleEligibilitySchedules`]);
  });

  it('falls back to the default rank when the role lookup fails', async () => {
    route([
      [`${PAG}/eligibilityScheduleInstances`, { value: eligible }],
      [`${PAG}/assignmentScheduleInstances`, { value: [] }],
      [`${PAG}/assignmentScheduleRequests`, { value: [] }],
      ['/$batch', () => graphError(500, 'InternalServerError', 'Oops')],
    ]);
    const { items } = await loadGroups();
    expect(items.map((i) => i.rank)).toEqual([10, 10.5, 10]);
  });

  it('skips the role lookup without eligible groups', async () => {
    route([
      [`${PAG}/eligibilityScheduleInstances`, { value: [] }],
      [`${PAG}/assignmentScheduleInstances`, { value: [] }],
      [`${PAG}/assignmentScheduleRequests`, { value: [] }],
    ]);
    expect(await loadGroups()).toEqual({ items: [], active: [] });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('reads activations, assignments and pending requests', async () => {
    route([
      [`${PAG}/eligibilityScheduleInstances`, { value: [] }],
      [
        `${PAG}/assignmentScheduleInstances`,
        {
          value: [
            { groupId: 'G1', accessId: 'member', startDateTime: 's', endDateTime: 'e', assignmentType: 'activated' },
            { groupId: 'g3', accessId: 'owner', startDateTime: null, endDateTime: null, assignmentType: 'assigned' },
          ],
        },
      ],
      [
        `${PAG}/assignmentScheduleRequests`,
        {
          value: [
            { id: 'r1', status: 'PendingApproval', action: 'selfActivate', groupId: 'G2', accessId: 'member', createdDateTime: 'c' },
            { id: 'r2', status: 'PendingApproval', action: 'selfActivate', groupId: 'G2' },
            { id: 'r3', status: 'PendingApproval', action: 'selfDeactivate', groupId: 'G1', accessId: 'member' },
          ],
        },
      ],
    ]);
    const { active } = await loadGroups();
    expect(active).toEqual([
      { key: 'group:g1:member', state: 'active', startDateTime: 's', endDateTime: 'e', permanent: false },
      { key: 'group:g3:owner', state: 'active', startDateTime: null, endDateTime: null, permanent: true },
      { key: 'group:g2:member', state: 'pending', startDateTime: 'c', endDateTime: null, permanent: false, requestId: 'r1' },
    ]);
  });
});

describe('policies', () => {
  const rules = [
    { id: 'Enablement_EndUser_Assignment', enabledRules: ['Justification', 'Ticketing'] },
    { id: 'Expiration_EndUser_Assignment', maximumDuration: 'PT2H' },
  ];

  it('reads Entra role policies keyed by role id', async () => {
    route([
      [
        '/policies/roleManagementPolicyAssignments',
        { value: [{ roleDefinitionId: GA.toUpperCase(), scopeId: '/', policy: { rules } }, { roleDefinitionId: 'custom', scopeId: '/' }] },
      ],
    ]);
    const map = await loadEntraPolicies();
    expect(map.get(GA)).toMatchObject({ justification: true, ticket: true, maxDurationMinutes: 120, source: 'policy' });
    expect(map.get('custom')).toEqual({ ...DEFAULT_REQUIREMENTS, justification: false, source: 'policy' });
    expect(urlOf(fetchMock, 0)).toContain("scopeType eq 'DirectoryRole'");
  });

  it('reads group policies per group and access type', async () => {
    const items = [group('g1'), group('g2', { key: 'group:g2:owner', accessId: 'owner' }), group('g3'), role('r1')];
    route([
      [
        '/$batch',
        (_u: string, init?: RequestInit) => {
          const { requests } = JSON.parse(String(init?.body)) as { requests: { id: string; url: string }[] };
          return json({
            responses: [
              { id: requests[0].id, status: 200, body: { value: [{ roleDefinitionId: 'member', scopeId: 'g1', policy: { rules } }] } },
              { id: requests[1].id, status: 200, body: { value: [] } },
              { id: requests[2].id, status: 403, body: {} },
            ],
          });
        },
      ],
    ]);
    const map = await loadGroupPolicies(items);
    expect([...map.keys()]).toEqual(['group:g1:member']);
    expect(map.get('group:g1:member')?.maxDurationMinutes).toBe(120);
    const { requests } = bodyOf(fetchMock, 0) as { requests: { url: string }[] };
    expect(requests).toHaveLength(3);
    expect(requests[1].url).toContain("scopeId eq 'g2' and scopeType eq 'Group' and roleDefinitionId eq 'owner'");
  });

  it('makes no call without groups', async () => {
    expect((await loadGroupPolicies([role('r1')])).size).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('activateGraph', () => {
  it('sends a selfActivate request for an Entra role', async () => {
    fetchMock.mockResolvedValueOnce(json({ id: 'req-1', status: 'Provisioned' }, 201));
    const before = Date.now();
    const outcome = await activateGraph(
      { principalId: 'me', item: role('abc'), justification: 'Work', durationMinutes: 90, ticketNumber: 'INC1', ticketSystem: 'ServiceNow' },
      { claims: 'claims-1' },
    );
    expect(outcome).toEqual({ id: 'req-1', status: 'Provisioned' });
    expect(urlOf(fetchMock, 0)).toBe(`${GRAPH}${RM}/roleAssignmentScheduleRequests`);
    expect(fetchMock.mock.calls[0][1]?.method).toBe('POST');
    const body = bodyOf(fetchMock, 0) as Record<string, unknown> & { scheduleInfo: { startDateTime: string } };
    expect(body).toEqual({
      action: 'selfActivate',
      principalId: 'me',
      roleDefinitionId: 'abc',
      directoryScopeId: '/',
      justification: 'Work',
      scheduleInfo: { startDateTime: expect.any(String), expiration: { type: 'AfterDuration', duration: 'PT1H30M' } },
      ticketInfo: { ticketNumber: 'INC1', ticketSystem: 'ServiceNow' },
    });
    expect(new Date(body.scheduleInfo.startDateTime).getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(vi.mocked(getToken)).toHaveBeenCalledWith(expect.objectContaining({ claims: 'claims-1' }));
  });

  it('leaves out ticket info without a ticket number and an empty ticket system', async () => {
    fetchMock.mockImplementation(async () => json({ id: 'r', status: 'Granted' }));
    await activateGraph({ principalId: 'me', item: role('abc'), justification: 'J', durationMinutes: 60 }, {});
    expect(bodyOf(fetchMock, 0)).not.toHaveProperty('ticketInfo');
    await activateGraph({ principalId: 'me', item: role('abc'), justification: 'J', durationMinutes: 60, ticketNumber: 'T1', ticketSystem: '' }, {});
    expect((bodyOf(fetchMock, 1) as { ticketInfo: unknown }).ticketInfo).toEqual({ ticketNumber: 'T1' });
  });

  it('sends a selfActivate request for a group', async () => {
    fetchMock.mockResolvedValueOnce(json({ id: 'req-2', status: 'PendingApproval' }, 201));
    const item = group('g1', { key: 'group:g1:owner', accessId: 'owner' });
    expect(await activateGraph({ principalId: 'me', item, justification: 'J', durationMinutes: 480 }, {})).toEqual({ id: 'req-2', status: 'PendingApproval' });
    expect(urlOf(fetchMock, 0)).toBe(`${GRAPH}${PAG}/assignmentScheduleRequests`);
    expect(bodyOf(fetchMock, 0)).toMatchObject({ action: 'selfActivate', accessId: 'owner', principalId: 'me', groupId: 'g1', scheduleInfo: { expiration: { duration: 'PT8H' } } });
  });
});

describe('deactivateGraph', () => {
  it('sends selfDeactivate with a start time and justification for a role', async () => {
    fetchMock.mockResolvedValueOnce(noContent());
    await deactivateGraph('me', role('abc'), 'Done');
    expect(urlOf(fetchMock, 0)).toBe(`${GRAPH}${RM}/roleAssignmentScheduleRequests`);
    expect(bodyOf(fetchMock, 0)).toEqual({
      action: 'selfDeactivate',
      principalId: 'me',
      roleDefinitionId: 'abc',
      directoryScopeId: '/',
      justification: 'Done',
      scheduleInfo: { startDateTime: expect.any(String) },
    });
  });

  it('sends selfDeactivate for a group', async () => {
    fetchMock.mockResolvedValueOnce(json({ id: 'x', status: 'Revoked' }));
    await deactivateGraph('me', group('g1'), 'Done');
    expect(urlOf(fetchMock, 0)).toBe(`${GRAPH}${PAG}/assignmentScheduleRequests`);
    expect(bodyOf(fetchMock, 0)).toEqual({
      action: 'selfDeactivate',
      accessId: 'member',
      principalId: 'me',
      groupId: 'g1',
      justification: 'Done',
      scheduleInfo: { startDateTime: expect.any(String) },
    });
  });

  it('passes errors on', async () => {
    fetchMock.mockResolvedValueOnce(graphError(400, 'ActiveDurationTooShort', 'Too soon'));
    await expect(deactivateGraph('me', role('abc'), 'Done')).rejects.toMatchObject({ code: 'ActiveDurationTooShort' });
  });
});

describe('findActivation', () => {
  it('finds the activation of a role and who holds it', async () => {
    route([
      [
        `${RM}/roleAssignmentScheduleInstances`,
        {
          value: [
            { principalId: 'group-principal', roleDefinitionId: 'ABC', directoryScopeId: '/', assignmentType: 'Assigned' },
            { principalId: 'me', roleDefinitionId: 'other', directoryScopeId: '/', assignmentType: 'Activated' },
            { principalId: 'me', roleDefinitionId: 'ABC', directoryScopeId: '/', assignmentType: 'Activated' },
          ],
        },
      ],
    ]);
    expect(await findActivation(role('abc'))).toEqual({ principalId: 'me' });
  });

  it('returns null when only a permanent assignment is left', async () => {
    route([[`${RM}/roleAssignmentScheduleInstances`, { value: [{ principalId: 'me', roleDefinitionId: 'abc', directoryScopeId: '/', assignmentType: 'Assigned' }] }]]);
    expect(await findActivation(role('abc'))).toBeNull();
  });

  it('finds the activation of a group', async () => {
    route([
      [
        `${PAG}/assignmentScheduleInstances`,
        { value: [{ principalId: 'me', groupId: 'G1', accessId: 'member', assignmentType: 'activated' }] },
      ],
    ]);
    expect(await findActivation(group('g1'))).toEqual({ principalId: 'me' });
    expect(await findActivation(group('g1', { key: 'group:g1:owner', accessId: 'owner' }))).toBeNull();
  });
});

describe('cancelGraphRequest', () => {
  it('cancels the pending request of a role or a group', async () => {
    fetchMock.mockImplementation(async () => noContent());
    await cancelGraphRequest(role('abc'), 'req-1');
    await cancelGraphRequest(group('g1'), 'req-2');
    expect(urlOf(fetchMock, 0)).toBe(`${GRAPH}${RM}/roleAssignmentScheduleRequests/req-1/cancel`);
    expect(urlOf(fetchMock, 1)).toBe(`${GRAPH}${PAG}/assignmentScheduleRequests/req-2/cancel`);
    expect(fetchMock.mock.calls.every((c) => c[1]?.method === 'POST')).toBe(true);
  });
});
