const DB_NAME = "crownforms-offline";
const DB_VERSION = 1;
const STORE_NAME = "blobs";

export interface OfflineBlobStore {
  put(id: string, data: Uint8Array): Promise<void>;
  get(id: string): Promise<Uint8Array | undefined>;
  delete(id: string): Promise<void>;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open the offline attachment database."));
  });
}

async function toBytes(value: unknown): Promise<Uint8Array | undefined> {
  if (value instanceof Uint8Array) return value.slice();
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  if (typeof Blob !== "undefined" && value instanceof Blob) return new Uint8Array(await value.arrayBuffer());
  return undefined;
}

/**
 * IndexedDB-backed durable store for offline attachment bytes. Falls back to an
 * in-memory map when IndexedDB is unavailable (private browsing/SSR/tests); a
 * failed write is surfaced to the caller so attachments are never silently lost.
 */
export function createOfflineBlobStore(): OfflineBlobStore {
  if (typeof indexedDB === "undefined") {
    const memory = new Map<string, Uint8Array>();
    return {
      async put(id, data) {
        memory.set(id, data.slice());
      },
      async get(id) {
        const value = memory.get(id);
        return value ? value.slice() : undefined;
      },
      async delete(id) {
        memory.delete(id);
      },
    };
  }

  const run = async <T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await openDatabase();
    try {
      return await new Promise<T>((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, mode);
        const request = action(transaction.objectStore(STORE_NAME));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error("Offline attachment operation failed."));
        transaction.onerror = () => reject(transaction.error ?? new Error("Offline attachment transaction failed."));
        transaction.onabort = () => reject(transaction.error ?? new Error("Offline attachment transaction was aborted."));
      });
    } finally {
      db.close();
    }
  };

  return {
    async put(id, data) {
      // Store a copy so later mutations of the source array cannot corrupt the queued bytes.
      await run("readwrite", (store) => store.put(data.slice(), id));
    },
    async get(id) {
      const value = await run<unknown>("readonly", (store) => store.get(id));
      return toBytes(value);
    },
    async delete(id) {
      await run("readwrite", (store) => store.delete(id));
    },
  };
}
