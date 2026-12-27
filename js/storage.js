// ==========================================================================
// Speicher auf diesem Gerät (IndexedDB): Zwischenstände und eigene Schriften
// ==========================================================================
// Der Speicher gilt für die ganze Domain, der Name trennt daher die Ordner
const DB_NAME = `ar-viewer:${new URL('./', window.location.href).pathname}`;
const DB_VERSION = 1;
export const STORES = Object.freeze({ sessions: 'sessions', files: 'files', fonts: 'fonts' });

let dbPromise = null;

export function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function openDb() {
  dbPromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      Object.values(STORES).forEach(name => request.result.createObjectStore(name));
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onclose = () => { dbPromise = null; };
      db.onversionchange = () => { db.close(); dbPromise = null; };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  }).catch(err => {
    dbPromise = null;
    throw err;
  });
  return dbPromise;
}

// Führt work(tx) als Ganzes aus: Schlägt etwas fehl, bleibt der vorige Stand vollständig erhalten.
// In work darf nur auf Anfragen dieser Transaktion gewartet werden, sonst schließt der Browser sie.
export async function transact(stores, mode, work) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let result;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error ?? new Error('Speichern abgebrochen'));
    work(tx).then(value => { result = value; }, err => {
      reject(err);
      try { tx.abort(); } catch { /* bereits beendet */ }
    });
  });
}
