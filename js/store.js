// Speicher: Sounds in IndexedDB, Einstellungen in localStorage. Alles bleibt auf dem Gerät.

const DB_NAME = 'drops';
const DB_VERSION = 1;
let dbPromise = null;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, DB_VERSION);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains('sounds')) d.createObjectStore('sounds', { keyPath: 'id' });
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
      r.onblocked = () => reject(new Error('blocked'));
    });
    dbPromise.catch(() => { dbPromise = null; });
  }
  return dbPromise;
}

async function run(mode, fn) {
  const d = await open();
  return new Promise((resolve, reject) => {
    const t = d.transaction('sounds', mode);
    const req = fn(t.objectStore('sounds'));
    t.oncomplete = () => resolve(req && req.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('abort'));
  });
}

// Laufzeit-Felder (mit _ beginnend) nicht speichern
const clean = (s) => {
  const o = {};
  for (const k in s) if (k[0] !== '_') o[k] = s[k];
  return o;
};

export const sounds = {
  all: () => run('readonly', (s) => s.getAll()),
  put: (v) => run('readwrite', (s) => s.put(clean(v))),
  putMany: (list) => run('readwrite', (s) => { list.forEach((v) => s.put(clean(v))); }),
  del: (id) => run('readwrite', (s) => s.delete(id)),
  clear: () => run('readwrite', (s) => s.clear()),
};

export const prefs = {
  get(k, d) {
    try { const v = localStorage.getItem('drops.' + k); return v === null ? d : JSON.parse(v); } catch { return d; }
  },
  set(k, v) { try { localStorage.setItem('drops.' + k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem('drops.' + k); } catch {} },
};

export async function persisted() {
  try { return !!(await navigator.storage?.persisted?.()); } catch { return false; }
}

export async function persist() {
  try {
    if (await persisted()) return true;
    return !!(await navigator.storage?.persist?.());
  } catch { return false; }
}
