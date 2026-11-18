/**
 * Encrypts refresh tokens at rest. The AES-GCM key is generated as non-extractable and kept in
 * IndexedDB, so the raw key never leaves the browser's crypto layer. This keeps tokens out of
 * plain text in extension storage; it is not a defence against code running inside the extension.
 */
import { browser } from 'wxt/browser';

const DB_NAME = 'pim-manager-vault';
const STORE = 'keys';
const KEY_ID = 'token-key';
const STORAGE_KEY = 'vault';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let keyPromise: Promise<CryptoKey> | null = null;

/** The vault key, created on first use. Cached, so parallel calls cannot create two different keys. */
function getKey(): Promise<CryptoKey> {
  keyPromise ??= loadKey().catch((e) => {
    keyPromise = null;
    throw e;
  });
  return keyPromise;
}

async function loadKey(): Promise<CryptoKey> {
  const db = await openDb();
  const existing = await new Promise<CryptoKey | undefined>((resolve, reject) => {
    const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(KEY_ID);
    req.onsuccess = () => resolve(req.result as CryptoKey | undefined);
    req.onerror = () => reject(req.error);
  });
  if (existing) return existing;
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(key, KEY_ID);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  return key;
}

interface Sealed {
  iv: number[];
  data: number[];
}

async function seal(value: string): Promise<Sealed> {
  const key = await getKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(value));
  return { iv: [...iv], data: [...new Uint8Array(data)] };
}

async function unseal(sealed: Sealed): Promise<string> {
  const key = await getKey();
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: new Uint8Array(sealed.iv) },
    key,
    new Uint8Array(sealed.data),
  );
  return new TextDecoder().decode(plain);
}

async function readAll(): Promise<Record<string, Sealed>> {
  return ((await browser.storage.local.get(STORAGE_KEY))[STORAGE_KEY] ?? {}) as Record<string, Sealed>;
}

let writes: Promise<void> = Promise.resolve();

/** Runs writes one at a time, so parallel writes cannot drop each other's value and a clear cannot be undone. */
function queued(write: () => Promise<void>): Promise<void> {
  const run = writes.then(write);
  writes = run.catch(() => undefined);
  return run;
}

/** Stores a value under a name, encrypted. Pass null to remove it. */
export function vaultSet(name: string, value: string | null): Promise<void> {
  return queued(async () => {
    const all = await readAll();
    if (value === null) delete all[name];
    else all[name] = await seal(value);
    await browser.storage.local.set({ [STORAGE_KEY]: all });
  });
}

export async function vaultGet(name: string): Promise<string | null> {
  const sealed = (await readAll())[name];
  if (!sealed) return null;
  try {
    return await unseal(sealed);
  } catch {
    return null;
  }
}

export function vaultClear(): Promise<void> {
  return queued(() => browser.storage.local.remove(STORAGE_KEY));
}
