// The phone / browser version's storage (fleet). Everything that matters (her GitHub key, each
// business's keys, drafts of new businesses, which hold keys too) sits in ONE encrypted box in this
// browser's localStorage: AES-GCM with a key made from her PIN (PBKDF2-SHA256, 600k rounds).
// 5 wrong PINs in a row erase the box. Honest limit: a 4–6 digit PIN stops someone holding the phone,
// not someone who copies the phone's storage. Lost phone → cancel the GitHub key (the guide says how).
const BOX = "fc.vault";
const TRIES = "fc.tries";
const MAX_TRIES = 5;
const ROUNDS = 600_000;

const u8 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));

async function deriveKey(pin, salt) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: ROUNDS }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export function createVault() {
  let key = null;
  let salt = null;
  let data = null; // { auth: {repo, token}, keys: {id: {...}}, drafts: {name: {...}} }

  async function save() {
    if (!key) throw Object.assign(new Error("נעול — מקלידים את הקוד"), { status: 423 });
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(data)));
    localStorage.setItem(BOX, JSON.stringify({ v: 1, salt: b64(salt), iv: b64(iv), ct: b64(ct) }));
  }
  const need = () => {
    if (!data) throw Object.assign(new Error("נעול — מקלידים את הקוד"), { status: 423 });
    return data;
  };

  return {
    exists: () => Boolean(localStorage.getItem(BOX)),
    unlocked: () => Boolean(data),
    triesLeft: () => MAX_TRIES - Number(localStorage.getItem(TRIES) || 0),
    validPin: (pin) => /^\d{4,6}$/.test(pin),
    async create(pin) {
      salt = crypto.getRandomValues(new Uint8Array(16));
      key = await deriveKey(pin, salt);
      data = { auth: null, keys: {}, drafts: {} };
      localStorage.removeItem(TRIES);
      await save();
    },
    /** true = open; false = wrong PIN; "wiped" = too many wrong PINs, everything erased. */
    async unlock(pin) {
      const box = JSON.parse(localStorage.getItem(BOX));
      const s = u8(box.salt);
      const k = await deriveKey(pin, s);
      try {
        const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: u8(box.iv) }, k, u8(box.ct));
        data = JSON.parse(new TextDecoder().decode(plain));
        key = k;
        salt = s;
        localStorage.removeItem(TRIES);
        return true;
      } catch {
        const tries = Number(localStorage.getItem(TRIES) || 0) + 1;
        if (tries >= MAX_TRIES) {
          this.wipe();
          return "wiped";
        }
        localStorage.setItem(TRIES, String(tries));
        return false;
      }
    },
    lock() {
      key = null;
      data = null;
    },
    wipe() {
      for (const k of Object.keys(localStorage)) if (k.startsWith("fc.") || k === "fleet-new-draft") localStorage.removeItem(k);
      key = null;
      data = null;
    },
    // The env pieces core.mjs needs.
    getAuth: () => need().auth,
    async setAuth(auth) {
      need().auth = auth;
      await save();
    },
    keys: {
      read: (id) => ({ ...(need().keys[id] ?? {}) }),
      async write(id, k) {
        need().keys[id] = k;
        await save();
      },
    },
    drafts: {
      list: () => Object.entries(need().drafts).map(([name, d]) => ({ name, savedAt: d.savedAt, title: d.title ?? name })),
      get: (name) => {
        const d = need().drafts[name];
        if (!d) throw Object.assign(new Error("הטיוטה לא נמצאה"), { status: 404 });
        return d;
      },
      async put(name, draft) {
        need().drafts[name] = draft;
        await save();
      },
      async remove(name) {
        delete need().drafts[name];
        await save();
      },
    },
  };
}
