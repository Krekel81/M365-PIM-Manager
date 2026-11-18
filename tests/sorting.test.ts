import { describe, expect, it } from 'vitest';
import { moveKey, rankAzureRole, rankEntraRole, rankGroup, scopeBreadth, sortItems } from '../src/lib/sorting';

describe('ranking', () => {
  it('ranks built-in Entra roles by tier', () => {
    expect(rankEntraRole('62e90394-69f5-4237-9190-012177145e10', 'Global Administrator', true)).toBe(100);
    expect(rankEntraRole('F2EF992C-3AFB-46B9-B7CF-A126EE74C451', 'Global Reader', false)).toBe(75);
  });

  it('falls back for unknown roles', () => {
    expect(rankEntraRole('custom', 'Custom privileged', true)).toBe(60);
    expect(rankEntraRole('custom', 'Some Reader', false)).toBe(20);
    expect(rankEntraRole('custom', 'Something', false)).toBe(30);
  });

  it('ranks Azure roles with scope breadth as tie breaker', () => {
    const owner = '/subscriptions/1/providers/Microsoft.Authorization/roleDefinitions/8e3af657-a8ff-443c-a75c-2fe8c4bcb635';
    const sub = rankAzureRole(owner, 'Owner', '/subscriptions/1');
    const rg = rankAzureRole(owner, 'Owner', '/subscriptions/1/resourceGroups/rg');
    const mg = rankAzureRole(owner, 'Owner', '/providers/Microsoft.Management/managementGroups/root');
    expect(mg).toBeGreaterThan(sub);
    expect(sub).toBeGreaterThan(rg);
    expect(Math.floor(sub)).toBe(92);
    expect(scopeBreadth('/subscriptions/1/resourceGroups/rg/providers/x/y/z')).toBe(0.1);
  });

  it('ranks groups by the highest role they grant', () => {
    expect(rankGroup([30, 100], 'member')).toBe(100);
    expect(rankGroup([], 'member')).toBe(10);
    expect(rankGroup([80], 'owner')).toBe(80.5);
  });
});

describe('sortItems', () => {
  const items = [
    { key: 'a', rank: 30, name: 'A' },
    { key: 'b', rank: 100, name: 'B' },
    { key: 'c', rank: 60, name: 'C' },
    { key: 'd', rank: 60, name: 'D' },
  ];

  it('sorts by rank then name without a manual order', () => {
    expect(sortItems(items).map((i) => i.key)).toEqual(['b', 'c', 'd', 'a']);
  });

  it('respects the manual order and merges new items by rank', () => {
    expect(sortItems(items, ['a', 'c']).map((i) => i.key)).toEqual(['b', 'd', 'a', 'c']);
    expect(sortItems(items, ['a', 'b', 'c', 'd']).map((i) => i.key)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('moves keys', () => {
    expect(moveKey(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
    expect(moveKey(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
  });
});
