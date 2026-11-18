import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { FakeIndexedDb } from './helpers/fake-indexeddb';

interface Sealed {
  iv: number[];
  data: number[];
}

let idb: FakeIndexedDb;

/** A fresh copy of the vault module, as after a service worker restart. */
async function loadVault() {
  vi.resetModules();
  return import('@/lib/auth/vault');
}

function useNewDatabase(): void {
  idb = new FakeIndexedDb();
  vi.stubGlobal('indexedDB', idb);
}

async function stored(): Promise<Record<string, Sealed>> {
  return ((await fakeBrowser.storage.local.get('vault')).vault ?? {}) as Record<string, Sealed>;
}

beforeEach(() => {
  useNewDatabase();
});

describe('vault', () => {
  it('returns what was stored', async () => {
    const vault = await loadVault();
    await vault.vaultSet('rt:graph', 'refresh-token-1');
    expect(await vault.vaultGet('rt:graph')).toBe('refresh-token-1');
    await vault.vaultSet('rt:graph', 'refresh-token-2');
    expect(await vault.vaultGet('rt:graph')).toBe('refresh-token-2');
  });

  it('keeps only ciphertext in extension storage', async () => {
    const vault = await loadVault();
    await vault.vaultSet('rt:graph', 'refresh-token-1');
    const sealed = (await stored())['rt:graph'];
    expect(sealed.iv).toHaveLength(12);
    // AES-GCM adds a 16 byte tag.
    expect(sealed.data).toHaveLength('refresh-token-1'.length + 16);
    expect(new TextDecoder().decode(new Uint8Array(sealed.data))).not.toContain('refresh-token');
  });

  it('uses a new IV for every write', async () => {
    const vault = await loadVault();
    await vault.vaultSet('a', 'same value');
    const first = (await stored()).a;
    await vault.vaultSet('a', 'same value');
    const second = (await stored()).a;
    expect(second.iv).not.toEqual(first.iv);
    expect(second.data).not.toEqual(first.data);
  });

  it('keeps a key that cannot be exported in IndexedDB', async () => {
    const vault = await loadVault();
    await vault.vaultSet('a', 'x');
    const key = idb.value('pim-manager-vault', 'keys', 'token-key') as CryptoKey;
    expect(key.type).toBe('secret');
    expect(key.extractable).toBe(false);
    expect(key.algorithm).toMatchObject({ name: 'AES-GCM', length: 256 });
    expect([...key.usages].sort()).toEqual(['decrypt', 'encrypt']);
    await expect(crypto.subtle.exportKey('raw', key)).rejects.toThrow();
  });

  it('reads values after a restart with the same key', async () => {
    const first = await loadVault();
    await first.vaultSet('rt:graph', 'v1');
    const second = await loadVault();
    expect(await second.vaultGet('rt:graph')).toBe('v1');
    expect(idb.puts).toBe(1);
  });

  it('creates one key when parallel calls use the vault first', async () => {
    await fakeBrowser.storage.local.set({ vault: { other: { iv: [...new Uint8Array(12)], data: [1, 2, 3] } } });
    const vault = await loadVault();
    const [, other] = await Promise.all([vault.vaultSet('rt:graph', 'v1'), vault.vaultGet('other')]);
    expect(other).toBeNull();
    expect(idb.opens).toBe(1);
    expect(idb.puts).toBe(1);
    const restarted = await loadVault();
    expect(await restarted.vaultGet('rt:graph')).toBe('v1');
  });

  it('keeps every value when writes run in parallel', async () => {
    const vault = await loadVault();
    await Promise.all([vault.vaultSet('a', '1'), vault.vaultSet('b', '2'), vault.vaultSet('c', '3')]);
    expect(await Promise.all(['a', 'b', 'c'].map((n) => vault.vaultGet(n)))).toEqual(['1', '2', '3']);
  });

  it('removes one value with null', async () => {
    const vault = await loadVault();
    await vault.vaultSet('a', '1');
    await vault.vaultSet('b', '2');
    await vault.vaultSet('a', null);
    expect(await vault.vaultGet('a')).toBeNull();
    expect(await vault.vaultGet('b')).toBe('2');
    expect(Object.keys(await stored())).toEqual(['b']);
  });

  it('clears every value', async () => {
    const vault = await loadVault();
    await vault.vaultSet('a', '1');
    await vault.vaultSet('b', '2');
    await vault.vaultClear();
    expect(await vault.vaultGet('a')).toBeNull();
    expect(await vault.vaultGet('b')).toBeNull();
    expect(await fakeBrowser.storage.local.get(null)).toEqual({});
  });

  it('finishes a running write before it clears', async () => {
    const vault = await loadVault();
    const write = vault.vaultSet('a', '1');
    const clear = vault.vaultClear();
    await Promise.all([write, clear]);
    expect(await vault.vaultGet('a')).toBeNull();
  });

  it('returns null for a missing name without opening the database', async () => {
    const vault = await loadVault();
    expect(await vault.vaultGet('missing')).toBeNull();
    expect(idb.opens).toBe(0);
  });

  it('returns null for damaged data', async () => {
    await fakeBrowser.storage.local.set({ vault: { a: { iv: [1, 2, 3], data: [4, 5, 6] } } });
    const vault = await loadVault();
    expect(await vault.vaultGet('a')).toBeNull();
  });

  it('returns null when the key is gone, for example after site data was cleared', async () => {
    const first = await loadVault();
    await first.vaultSet('a', '1');
    useNewDatabase();
    const second = await loadVault();
    expect(await second.vaultGet('a')).toBeNull();
  });

  it('tries again after the database could not be opened', async () => {
    const vault = await loadVault();
    idb.failOpen = true;
    await expect(vault.vaultSet('a', '1')).rejects.toThrow('could not be opened');
    idb.failOpen = false;
    await vault.vaultSet('a', '1');
    expect(await vault.vaultGet('a')).toBe('1');
  });
});
