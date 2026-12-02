// Keeps the results of closed slices so a refresh loads only what is new.
//
// A slice is stored under a key that holds everything its figures depend on: the function, the slice's own
// bounds, the signed-in user (the function runs as that user, so what it returns is theirs only), and the rate
// card (billed cost is priced with it, so a changed rate card must not read an old price). A slice that ended
// less than SETTLE_MS ago is never stored (windowSlices.ts). Browser storage can be unavailable or full; every
// failure here means "not stored" or "not found", never an error for the page.

export interface SliceStore {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
}

/** Entries older than this are ignored and dropped. */
export const SLICE_TTL_MS = 7 * 24 * 3_600_000;
/** Oldest entries are dropped past this many. */
export const SLICE_MAX_ENTRIES = 60;

export function sliceKey(parts: { fn: string; from: string; to: string; userId: string; rateCardSalt: string }): string {
  return JSON.stringify([parts.fn, parts.from, parts.to, parts.userId, parts.rateCardSalt]);
}

/** A short stable hash of any JSON-serialisable value (not cryptographic: a cache-key salt). */
export function saltOf(value: unknown): string {
  const text = JSON.stringify(value) ?? "";
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** An in-memory store (the fallback, and what the tests use). */
export function createMemorySliceStore(now: () => number = Date.now): SliceStore {
  const entries = new Map<string, { at: number; value: unknown }>();
  return {
    get(key) {
      const entry = entries.get(key);
      if (!entry) return Promise.resolve(undefined);
      if (now() - entry.at > SLICE_TTL_MS) {
        entries.delete(key);
        return Promise.resolve(undefined);
      }
      return Promise.resolve(entry.value);
    },
    put(key, value) {
      entries.delete(key);
      entries.set(key, { at: now(), value });
      while (entries.size > SLICE_MAX_ENTRIES) {
        const oldest = entries.keys().next();
        if (oldest.done) break;
        entries.delete(oldest.value);
      }
      return Promise.resolve();
    },
  };
}

const DB_NAME = "query-optimiser-slices";
const STORE_NAME = "slices";

const asError = (reason: unknown): Error => (reason instanceof Error ? reason : new Error("IndexedDB request failed"));

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(asError(request.error));
  });
}

function request<T>(db: IDBDatabase, mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, mode);
    const req = run(tx.objectStore(STORE_NAME));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(asError(tx.error));
    tx.onabort = () => reject(asError(tx.error));
  });
}

/** IndexedDB-backed store; falls back to memory for the session when IndexedDB is unavailable. */
export function createBrowserSliceStore(now: () => number = Date.now): SliceStore {
  const memory = createMemorySliceStore(now);
  let dbPromise: Promise<IDBDatabase | null> | undefined;
  const db = () => {
    dbPromise ??= (typeof indexedDB === "undefined" ? Promise.resolve(null) : openDb()).catch(() => null);
    return dbPromise;
  };
  return {
    async get(key) {
      try {
        const handle = await db();
        if (!handle) return memory.get(key);
        const entry = await request<{ at: number; value: unknown } | undefined>(handle, "readonly", (store) => store.get(key) as IDBRequest<{ at: number; value: unknown } | undefined>);
        if (!entry) return undefined;
        if (now() - entry.at > SLICE_TTL_MS) {
          void request(handle, "readwrite", (store) => store.delete(key)).catch(() => undefined);
          return undefined;
        }
        return entry.value;
      } catch {
        return undefined;
      }
    },
    async put(key, value) {
      try {
        const handle = await db();
        if (!handle) return memory.put(key, value);
        await request(handle, "readwrite", (store) => store.put({ at: now(), value }, key));
        const count = await request(handle, "readonly", (store) => store.count());
        if (count > SLICE_MAX_ENTRIES) {
          const all = await request<Array<{ at: number }>>(handle, "readonly", (store) => store.getAll() as IDBRequest<Array<{ at: number }>>);
          const keys = await request<IDBValidKey[]>(handle, "readonly", (store) => store.getAllKeys());
          const aged = keys.map((k, i) => ({ k, at: all[i]?.at ?? 0 })).sort((a, b) => a.at - b.at);
          for (const { k } of aged.slice(0, count - SLICE_MAX_ENTRIES)) await request(handle, "readwrite", (store) => store.delete(k));
        }
      } catch {
        // Not stored (private window, quota): the slice is simply fetched again next time.
      }
    },
  };
}
