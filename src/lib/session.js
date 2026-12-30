/**
 * Owner login session storage in IndexedDB.
 *
 * Stores the handle, login key and the non-extractable private CryptoKey in one record.
 * Nothing is sent anywhere from here, and clearSession() removes the record and deletes
 * the database.
 */

const DB_NAME = "gecret";
const DB_VERSION = 1;
const STORE_NAME = "session";
const SESSION_KEY = "owner";

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is unavailable"));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("IndexedDB error"));
    request.onblocked = () => reject(new Error("IndexedDB is blocked"));
  });
}

export async function loadSession() {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, "readonly");
      const request = transaction.objectStore(STORE_NAME).get(SESSION_KEY);
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error || new Error("IndexedDB read failed"));
      transaction.onabort = () => reject(transaction.error || new Error("IndexedDB read failed"));
    });
  } finally {
    db.close();
  }
}

export async function saveSession(session) {
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, "readwrite");
      transaction.objectStore(STORE_NAME).put(session, SESSION_KEY);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error("IndexedDB write failed"));
      transaction.onabort = () => reject(transaction.error || new Error("IndexedDB write failed"));
    });
  } finally {
    db.close();
  }
}

export async function clearSession() {
  try {
    const db = await openDb();
    try {
      await new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, "readwrite");
        transaction.objectStore(STORE_NAME).delete(SESSION_KEY);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error || new Error("IndexedDB clear failed"));
        transaction.onabort = () => reject(transaction.error || new Error("IndexedDB clear failed"));
      });
    } finally {
      db.close();
    }
  } catch {
    // Fall through to deleting the database; best effort if IndexedDB is unavailable.
  }

  await new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve();
      return;
    }
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
}
