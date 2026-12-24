let database;
function openDatabase() {
  if (!database) database = new Promise((resolve, reject) => {
    const request = indexedDB.open("paper-insight-analysis", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("sessions");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  return database;
}

// One unfinished list per browser profile. IndexedDB preserves Set and shared paper objects.
export async function checkpoint(operation, session, key = "current") {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("sessions", operation === "get" ? "readonly" : "readwrite");
    const store = tx.objectStore("sessions");
    const request = operation === "save"
      ? store.put(key === "current" ? { ...session, failedAnalysisError: null } : session, key)
      : operation === "clear" ? store.delete(key) : store.get(key);
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error);
  });
}
