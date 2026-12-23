// The phone / browser version's storage (fleet). Since 2026-12-21 (owner: "connect from one place,
// then on each phone/PC just my password") everything lives in the ONE locked copy shared by all
// devices (vault-core.mjs). This browser only remembers the key made from the password: a
// non-extractable CryptoKey in IndexedDB (the page can use it; no script can read it out). "נעילה"
// forgets it. The old PIN box (fc.vault in localStorage, before 2026-12-21) could only be opened with
// the old PIN and never held a working connection on her phone, so it is simply removed.
import { createSharedVault } from "./vault-core.mjs";

const DB = "fleet-control";
const STORE = "remember";
function idb(mode, fn) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => { resolve(req?.result); open.result.close(); };
      tx.onerror = () => { reject(tx.error); open.result.close(); };
    };
  });
}

export function createBrowserVault({ apiBase, repo }) {
  return createSharedVault({
    apiBase,
    repo,
    headers: { "X-GitHub-Api-Version": "2022-11-28" },
    fetchInit: { cache: "no-store" },
    fallbackUrl: new URL("vault.json", location.href).href,
    remember: {
      load: () => idb("readonly", (s) => s.get("vault")).catch(() => null),
      save: (key, salt) => idb("readwrite", (s) => s.put({ key, salt }, "vault")),
      clear: () => idb("readwrite", (s) => s.delete("vault")).catch(() => undefined),
    },
  });
}

// Before 2026-12-21: a PIN box per browser. Nothing to move (see above); removed once connected.
export const legacyBrowser = {
  auth: () => null,
  keys: () => ({}),
  drafts: () => ({}),
  clear() {
    for (const k of Object.keys(localStorage)) if (k.startsWith("fc.")) localStorage.removeItem(k);
  },
};
