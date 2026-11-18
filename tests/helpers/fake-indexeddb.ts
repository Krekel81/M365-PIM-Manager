/** A small in-memory IndexedDB with just the parts src/lib/auth/vault.ts uses. Events fire as tasks. */
type Handler = (() => void) | null;

interface FakeRequest {
  result: unknown;
  error: Error | null;
  onsuccess: Handler;
  onerror: Handler;
  onupgradeneeded: Handler;
}

type Stores = Map<string, Map<string, unknown>>;

function later(fn: () => void): void {
  setTimeout(fn, 0);
}

function request(): FakeRequest {
  return { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
}

export class FakeIndexedDb {
  readonly databases = new Map<string, Stores>();
  opens = 0;
  puts = 0;
  failOpen = false;

  open(name: string, _version?: number): FakeRequest {
    this.opens++;
    const req = request();
    later(() => {
      if (this.failOpen) {
        req.error = new Error('The database could not be opened.');
        req.onerror?.();
        return;
      }
      let stores = this.databases.get(name);
      const created = !stores;
      if (!stores) {
        stores = new Map();
        this.databases.set(name, stores);
      }
      req.result = this.connection(stores);
      if (created) req.onupgradeneeded?.();
      req.onsuccess?.();
    });
    return req;
  }

  /** The value stored under a key, for assertions. */
  value(db: string, store: string, key: string): unknown {
    return this.databases.get(db)?.get(store)?.get(key);
  }

  private connection(stores: Stores) {
    const counter = this;
    return {
      createObjectStore(name: string) {
        if (!stores.has(name)) stores.set(name, new Map());
      },
      transaction(name: string, mode: 'readonly' | 'readwrite' = 'readonly') {
        const store = stores.get(name);
        if (!store) throw new Error(`No object store named ${name}.`);
        const objectStore = {
          get(key: string): FakeRequest {
            const req = request();
            later(() => {
              req.result = store.get(key);
              req.onsuccess?.();
            });
            return req;
          },
          put(value: unknown, key: string): FakeRequest {
            if (mode !== 'readwrite') throw new Error('The transaction is read-only.');
            counter.puts++;
            store.set(key, value);
            const req = request();
            later(() => {
              req.result = key;
              req.onsuccess?.();
            });
            return req;
          },
        };
        const tx = { oncomplete: null as Handler, onerror: null as Handler, error: null as Error | null, objectStore: () => objectStore };
        // Completes after the requests made in the same task.
        later(() => later(() => tx.oncomplete?.()));
        return tx;
      },
    };
  }
}
