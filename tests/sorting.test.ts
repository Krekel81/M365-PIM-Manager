import { describe, expect, it } from 'vitest';
import { ENTRA_ROLE_RANKS, moveKey, rankEntraRole, rankGroup, sortItems } from '../src/lib/sorting';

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

describe('more ranking and sorting', () => {
  it('ranks a privileged custom role by privilege, not by its name', () => {
    expect(rankEntraRole('custom', 'Privileged Reader', true)).toBe(60);
  });

  it('gives the owner of a group without roles a small bump', () => {
    expect(rankGroup([], 'owner')).toBe(10.5);
  });

  it('ranks every known built-in role above unknown privileged roles, with lowercase ids', () => {
    expect(Object.values(ENTRA_ROLE_RANKS).every((r) => r > 60 && r <= 100)).toBe(true);
    expect(Object.keys(ENTRA_ROLE_RANKS).every((id) => id === id.toLowerCase())).toBe(true);
  });

  it('does not change the input array', () => {
    const items = [
      { key: 'a', rank: 1, name: 'A' },
      { key: 'b', rank: 2, name: 'B' },
    ];
    const copy = [...items];
    sortItems(items, ['a']);
    expect(items).toEqual(copy);
  });

  it('ignores keys in the order that no longer exist', () => {
    const items = [
      { key: 'a', rank: 1, name: 'A' },
      { key: 'b', rank: 2, name: 'B' },
    ];
    expect(sortItems(items, ['gone', 'a', 'b']).map((i) => i.key)).toEqual(['a', 'b']);
  });

  it('puts a new item before a placed item only when it ranks higher', () => {
    const items = [
      { key: 'placed', rank: 50, name: 'Z' },
      { key: 'equal', rank: 50, name: 'A' },
      { key: 'higher', rank: 51, name: 'B' },
      { key: 'lower', rank: 10, name: 'C' },
    ];
    expect(sortItems(items, ['placed']).map((i) => i.key)).toEqual(['higher', 'placed', 'equal', 'lower']);
  });

  it('sorts equal ranks by name', () => {
    const items = [
      { key: 'b', rank: 1, name: 'Beta' },
      { key: 'a', rank: 1, name: 'alpha' },
    ];
    expect(sortItems(items).map((i) => i.key)).toEqual(['a', 'b']);
  });

  it('keeps a moved key within the list and leaves the input alone', () => {
    expect(moveKey(['a', 'b', 'c'], 0, 10)).toEqual(['b', 'c', 'a']);
    expect(moveKey(['a', 'b', 'c'], 2, -3)).toEqual(['c', 'a', 'b']);
    const keys = ['a', 'b'];
    moveKey(keys, 0, 1);
    expect(keys).toEqual(['a', 'b']);
  });
});
