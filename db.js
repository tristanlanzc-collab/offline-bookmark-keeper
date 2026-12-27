let dbp;
export function db() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const r = indexedDB.open('offline-bookmarks', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('tweets', { keyPath: 'id' });
      const m = d.createObjectStore('media', { keyPath: 'key' });
      m.createIndex('status', 'status');
      m.createIndex('tweetId', 'tweetId');
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbp;
}
const wrap = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
export async function get(store, key) { const d = await db(); return wrap(d.transaction(store).objectStore(store).get(key)); }
export async function put(store, val) { const d = await db(); return wrap(d.transaction(store, 'readwrite').objectStore(store).put(val)); }
export async function all(store) { const d = await db(); return wrap(d.transaction(store).objectStore(store).getAll()); }
export async function byIndex(store, index, q) { const d = await db(); return wrap(d.transaction(store).objectStore(store).index(index).getAll(q)); }
export async function countBy(store, index, q) { const d = await db(); return wrap(d.transaction(store).objectStore(store).index(index).count(q)); }
