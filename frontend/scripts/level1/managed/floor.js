export function requireRelease(authority, sequence, approval, install) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("qred-release-review", 1);
    let blocked = false;
    request.onupgradeneeded = () => request.result.createObjectStore("releases");
    request.onblocked = request.onerror = () => { blocked = true; reject(new Error("Storage unavailable")); };
    request.onsuccess = () => {
      const db = request.result;
      try {
        if (blocked) return;
        const tx = db.transaction("releases", install ? "readwrite" : "readonly");
        tx.onabort = () => reject(new Error("Release unavailable"));
        tx.oncomplete = () => resolve();
        const store = tx.objectStore("releases");
        const lookup = store.get(authority);
        lookup.onsuccess = () => {
          const prior = lookup.result;
          if (prior !== undefined && (!Number.isSafeInteger(prior?.sequence) || prior.sequence < 1 ||
              typeof prior.approval !== "string" || !/^[0-9a-f]{64}$/.test(prior.approval))) return tx.abort();
          if (prior?.sequence === sequence && prior.approval === approval) return;
          if (!install || (prior && prior.sequence >= sequence)) return tx.abort();
          store.put({ sequence, approval }, authority);
        };
      } catch (error) { reject(error); }
      finally { db.close(); }
    };
  });
}
