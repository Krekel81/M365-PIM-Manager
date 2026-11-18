import type { EligibleItem } from './model';

/** Built-in Entra role template ids ranked by how much damage the role can do. */
export const ENTRA_ROLE_RANKS: Record<string, number> = {
  '62e90394-69f5-4237-9190-012177145e10': 100, // Global Administrator
  'e8611ab8-c189-46e8-94e1-60213ab1f814': 95, // Privileged Role Administrator
  '7be44c8a-adaf-4e2a-84d6-ab2649e08a13': 95, // Privileged Authentication Administrator
  'e00e864a-17c5-4a4b-9c06-f5b95a8d5bd8': 90, // Partner Tier2 Support
  '8ac3fc64-6eca-42ea-9e69-59f4c7b60eb2': 90, // Hybrid Identity Administrator
  '9b895d92-2cd3-44c7-9d02-a6ac2d5ea5c3': 90, // Application Administrator
  '158c047a-c907-4556-b7ef-446551a6b5f7': 90, // Cloud Application Administrator
  'b1be1c3e-b65d-4f19-8427-f6fa0d97feb9': 88, // Conditional Access Administrator
  '194ae4cb-b126-40b2-bd5b-6091b380977d': 88, // Security Administrator
  '0526716b-113d-4c15-b2c8-68e3c22b9f80': 87, // Authentication Policy Administrator
  '3a2c62db-5318-420d-8d74-23affee5d9d5': 86, // Intune Administrator
  '29232cdf-9323-42fd-ade2-1d097af3e4de': 86, // Exchange Administrator
  'f28a1f50-f6e7-4571-818b-6a12f2af6b6c': 86, // SharePoint Administrator
  'fe930be7-5e62-47db-91af-98c3a49a38b1': 85, // User Administrator
  'c4e39bd9-1100-46d3-8c65-fb160da0071f': 85, // Authentication Administrator
  '729827e3-9c14-49f7-bb1b-9608f156bbb8': 85, // Helpdesk Administrator
  'fdd7a751-b60b-444a-984c-02652fe8fa1c': 84, // Groups Administrator
  '69091246-20e8-4a56-aa4d-066075b2a7a8': 84, // Teams Administrator
  '8329153b-31d0-4727-b945-745eb3bc5f31': 83, // Domain Name Administrator
  'be2f45a1-457d-42af-a067-6ec1fa63bc45': 83, // External Identity Provider Administrator
  'd29b2b05-8046-44ba-8758-1e26182fcf32': 83, // Directory Synchronization Accounts
  '5f2222b1-57c3-48ba-8ad5-d4759f1fde6f': 80, // Security Operator
  '17315797-102d-40b4-93e0-432062caca18': 80, // Compliance Administrator
  'b0f54661-2d74-4c50-afa3-1ec803f12efe': 80, // Billing Administrator
  'f2ef992c-3afb-46b9-b7cf-a126ee74c451': 75, // Global Reader
  '5d6b6bb7-de71-4623-b4af-96380a352509': 70, // Security Reader
  '4a5d8f65-41da-4de4-8968-e035b65339cf': 70, // Reports Reader
};

/** Built-in Azure role definition ids. */
export const AZURE_ROLE_RANKS: Record<string, number> = {
  '8e3af657-a8ff-443c-a75c-2fe8c4bcb635': 92, // Owner
  '18d7d88d-d35e-4fb5-a5c3-7773c20a72d9': 91, // User Access Administrator
  'f58310d9-a9f6-439a-9e8d-f62e7b41a168': 90, // Role Based Access Control Administrator
  'b24988ac-6180-42a0-ab88-20f7382dd24c': 80, // Contributor
  'acdd72a7-3385-48ef-bd42-f606fba81ae7': 20, // Reader
};

export function rankEntraRole(templateId: string, name: string, isPrivileged: boolean): number {
  const known = ENTRA_ROLE_RANKS[templateId.toLowerCase()];
  if (known !== undefined) return known;
  if (isPrivileged) return 60;
  if (/reader/i.test(name)) return 20;
  return 30;
}

/** Breadth bonus for an Azure scope: management group > subscription > resource group > resource. */
export function scopeBreadth(scope: string): number {
  const s = scope.toLowerCase();
  if (s === '/' || s.includes('/providers/microsoft.management/managementgroups/')) return 0.4;
  const parts = s.split('/').filter(Boolean);
  if (parts.length <= 2) return 0.3; // subscriptions/{id}
  if (parts.length <= 4) return 0.2; // .../resourceGroups/{name}
  return 0.1;
}

export function rankAzureRole(roleDefinitionId: string, name: string, scope: string): number {
  const guid = roleDefinitionId.split('/').pop()!.toLowerCase();
  const base = AZURE_ROLE_RANKS[guid] ?? (/reader/i.test(name) ? 20 : 50);
  return base + scopeBreadth(scope);
}

/** A group ranks as high as the most privileged role it grants. Owner access gets a small bump. */
export function rankGroup(grantedRoleRanks: number[], accessId: 'member' | 'owner'): number {
  const base = grantedRoleRanks.length ? Math.max(...grantedRoleRanks) : 10;
  return base + (accessId === 'owner' ? 0.5 : 0);
}

/**
 * Sorts items by rank, highest first. Keys in the manual order keep the order the user dragged
 * them into; items the user never placed are merged in by rank.
 */
export function sortItems<T extends Pick<EligibleItem, 'key' | 'rank' | 'name'>>(items: T[], order: string[] = []): T[] {
  const byRank = (a: T, b: T) => b.rank - a.rank || a.name.localeCompare(b.name);
  const position = new Map(order.map((k, i) => [k, i]));
  const placed = items.filter((i) => position.has(i.key)).sort((a, b) => position.get(a.key)! - position.get(b.key)!);
  const rest = items.filter((i) => !position.has(i.key)).sort(byRank);
  const out: T[] = [];
  let p = 0;
  let r = 0;
  while (p < placed.length || r < rest.length) {
    if (r < rest.length && (p >= placed.length || rest[r].rank > placed[p].rank)) out.push(rest[r++]);
    else out.push(placed[p++]);
  }
  return out;
}

/** Moves a key to a new index and returns the new manual order covering all given keys. */
export function moveKey(currentKeys: string[], from: number, to: number): string[] {
  const next = [...currentKeys];
  const [moved] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(to, next.length)), 0, moved);
  return next;
}
