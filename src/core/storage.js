// 瀏覽器內存檔：IndexedDB（容量比 localStorage 大很多，可以放音訊）。資料只在這台裝置的這個瀏覽器。

const DB_NAME = "music-assistant";
const STORES = ["studio", "studioBuffers", "scores"];
let dbp = null;

function open() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error("這個瀏覽器不能存檔（不支援 IndexedDB，或是在無痕模式）"));
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        for (const s of STORES) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    dbp.catch(() => (dbp = null));
  }
  return dbp;
}

function run(store, mode, fn) {
  return open().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const res = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(res && "result" in res ? res.result : res);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("存檔失敗（空間可能不夠）"));
  }));
}

export const dbGet = (store, key) => run(store, "readonly", (s) => s.get(key));
export const dbPut = (store, key, value) => run(store, "readwrite", (s) => { s.put(value, key); });
export const dbDelete = (store, key) => run(store, "readwrite", (s) => { s.delete(key); });
export const dbKeys = (store) => run(store, "readonly", (s) => s.getAllKeys());
export const dbAll = (store) => run(store, "readonly", (s) => s.getAll());

/** 估計已用／可用空間（MB），不支援時回傳 null */
export async function storageEstimate() {
  if (!navigator.storage?.estimate) return null;
  const { usage = 0, quota = 0 } = await navigator.storage.estimate();
  return { usedMB: usage / 1048576, quotaMB: quota / 1048576 };
}

/** 請瀏覽器不要在空間不足時自動清掉資料 */
export function requestPersist() {
  navigator.storage?.persist?.().catch(() => {});
}
