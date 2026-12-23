// The control page's keys, the same on every device (fleet, owner 2026-12-21: "connect from one place,
// then on each phone/PC just my password"). ONE locked copy, vault.json, in the phone page's own PUBLIC
// repo (<owner>/fleet-control): the only place a device can read before it is connected. Inside:
// { auth: {repo, token}, keys: {<business>: {...}}, drafts: {...} }, AES-256-GCM with a key made from
// her password (PBKDF2-SHA256, 1,000,000 rounds, random salt). Only the scrambled form is ever online.
// Honest limit: the copy is public, so its safety is the password's length (at least 10 characters,
// enforced here). Old copies stay in that repo's history, so after a leak: change the password AND
// cancel the GitHub key (the guide says so).
// Each device remembers the key after the password once (browser: a non-extractable key in IndexedDB;
// PC: the key under Windows DPAPI). A password change elsewhere makes every device ask again.
// Every save reads the latest copy first and writes with its sha, so two devices never lose a change.
// Plain JavaScript for Node 18+ and browsers (WebCrypto).

const enc = new TextEncoder();
const dec = new TextDecoder();
export const ROUNDS = 1_000_000;
const AAD = enc.encode("fleet-vault-v2");
const FILE = "vault.json";
const b64 = (bytes) => {
  const u = new Uint8Array(bytes);
  let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
const u8 = (s) => Uint8Array.from(atob(String(s).replace(/\s/g, "")), (c) => c.charCodeAt(0));
const fail = (message, status) => Object.assign(new Error(message), { status });

export const NO_VAULT_ACCESS =
  "המפתח של GitHub לא יכול לשמור במאגר fleet-control (שם נשמר העותק הנעול). פעם אחת ב־GitHub: github.com ← התמונה ← Settings ← Developer settings ← Fine-grained tokens ← המפתח ← Edit ← Repository access: להוסיף את fleet-control (וגם את המאגר של האפליקציה) ← Permissions: Contents — Read and write ← Update. ואז שוב ״חיבור״ — אותו מפתח.";

/** null = fine, otherwise the reason (Hebrew). `avoid`: names that must not be in it. */
export function passwordProblem(pw, avoid = []) {
  const p = String(pw ?? "");
  if (p.length < 10) return "הסיסמה צריכה לפחות 10 תווים (אותיות ומספרים, או כמה מילים)";
  if (/^\d+$/.test(p)) return "לא רק ספרות — מוסיפים אותיות או מילים";
  if (new Set(p).size < 5) return "יותר מדי תווים שחוזרים על עצמם";
  const low = p.toLowerCase();
  for (const a of avoid) if (a && String(a).length >= 4 && low.includes(String(a).toLowerCase())) return "בלי שם המשתמש או שם המאגר בתוך הסיסמה";
  return null;
}
/** 0 weak … 3 strong, with a Hebrew word. */
export function passwordStrength(pw) {
  const p = String(pw ?? "");
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(p)).length + (/[֐-׿]/.test(p) ? 1 : 0);
  const score = passwordProblem(p) ? 0 : p.length >= 16 || (p.length >= 12 && kinds >= 3) ? 3 : p.length >= 12 || kinds >= 3 ? 2 : 1;
  return { score, label: ["חלשה מדי", "סבירה", "טובה", "חזקה"][score] };
}

export async function deriveKey(password, salt, rounds = ROUNDS, extractable = false) {
  const base = await crypto.subtle.importKey("raw", enc.encode(String(password).normalize("NFC")), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: typeof salt === "string" ? u8(salt) : salt, iterations: rounds }, base, { name: "AES-GCM", length: 256 }, extractable, ["encrypt", "decrypt"]);
}
export async function sealBox(data, key, salt, rounds = ROUNDS) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: AAD }, key, enc.encode(JSON.stringify(data)));
  return { v: 2, about: "Locked control-page keys. Nothing readable without the owner's password.", kdf: "PBKDF2-SHA256", rounds, salt, iv: b64(iv), ct: b64(ct), updatedAt: new Date().toISOString() };
}
/** Throws on a wrong key or a changed copy (AES-GCM checks both). */
export async function openBox(box, key) {
  if (box?.v !== 2) throw fail("עותק נעול בגרסה לא מוכרת", 400);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: u8(box.iv), additionalData: AAD }, key, u8(box.ct));
  return JSON.parse(dec.decode(plain));
}
/** "<owner>.github.io/<repo>/…" → "<owner>/<repo>" (the page holds no names: it reads them from its own address). */
export function vaultRepoFromAddress(address) {
  try {
    const u = new URL(address);
    const m = /^([a-z0-9-]+)\.github\.io$/i.exec(u.hostname);
    const repo = u.pathname.split("/").filter(Boolean)[0];
    return m && repo ? `${m[1]}/${repo}` : null;
  } catch {
    return null;
  }
}

/**
 * o: { apiBase, repo ("<owner>/fleet-control"), headers?, fetchInit?, fallbackUrl? (the page's own copy, if the API can't be read),
 *      remember?: { load(): {key, salt}|null, save(key, salt), clear() }, extractable? (Node: true, to keep the key under DPAPI) }
 */
export function createSharedVault(o) {
  const API = String(o.apiBase || "https://api.github.com").replace(/\/$/, "");
  let box = null;
  let sha = null;
  let key = null;
  let data = null;
  let pending = {};
  let flushTimer = null;

  async function http(method, body, token) {
    if (!o.repo) throw fail("לא ידוע איפה שמור העותק הנעול (כתובת הלוח לא מוכרת)", 500);
    const res = await fetch(`${API}/repos/${o.repo}/contents/${FILE}${method === "GET" ? "?ref=main" : ""}`, {
      method,
      ...(o.fetchInit ?? {}),
      headers: { Accept: "application/vnd.github+json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}), ...(o.headers ?? {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, ok: res.ok, json };
  }
  async function read() {
    const token = data?.auth?.token;
    let r = await http("GET", undefined, token);
    if (!r.ok && token && r.status !== 404) r = await http("GET"); // an expired key can still read the public copy
    if (r.status === 404) { box = null; sha = null; return null; }
    if (!r.ok) {
      if (o.fallbackUrl) {
        try {
          const f = await fetch(o.fallbackUrl, { cache: "no-store" });
          if (f.status === 404) { box = null; sha = null; return null; }
          if (f.ok) { box = await f.json(); sha = null; return box; }
        } catch {}
      }
      throw fail(`לא הצלחתי לקרוא את העותק הנעול (GitHub ${r.status}). בודקים חיבור לאינטרנט ומנסים שוב.`, 502);
    }
    sha = r.json.sha;
    box = JSON.parse(dec.decode(u8(r.json.content)));
    return box;
  }
  /** true = written; false = someone else wrote first (read again and retry). */
  async function write(next, token, message) {
    if (!token) throw fail("אין מפתח GitHub בעותק", 412);
    const r = await http("PUT", { message, content: btoa(JSON.stringify(next, null, 1) + "\n"), branch: "main", ...(sha ? { sha } : {}) }, token);
    if (r.status === 409 || r.status === 422) return false;
    if (r.status === 401) throw fail("מפתח ה־GitHub פג תוקף או בוטל — הגדרות ← החלפת מפתח GitHub", 401);
    if (r.status === 403 || r.status === 404) throw fail(NO_VAULT_ACCESS, 403);
    if (!r.ok) throw fail(`השמירה בעותק הנעול נכשלה (GitHub ${r.status})`, 502);
    sha = r.json?.content?.sha ?? null;
    box = next;
    return true;
  }
  const need = () => {
    if (!data) throw fail("הלוח נעול — מקלידים את הסיסמה", 423);
    return data;
  };
  async function openLatest() {
    await read();
    if (!box) throw fail("העותק הנעול לא נמצא — מתחברים מחדש (הגדרות)", 410);
    try {
      data = await openBox(box, key);
      if (Object.keys(pending).length) data.drafts = { ...(data.drafts ?? {}), ...pending }; // typed here, not written yet
    } catch {
      key = null; data = null;
      await o.remember?.clear();
      throw fail("הסיסמה של הלוח הוחלפה במכשיר אחר — מקלידים את החדשה", 423);
    }
  }
  /** Read the latest copy, change it, write it back (retries when another device wrote first). */
  async function update(fn, message = "control: locked keys updated") {
    need();
    for (let i = 0; i < 6; i++) {
      await openLatest();
      const copy = JSON.parse(JSON.stringify(data));
      await fn(copy);
      const next = await sealBox(copy, key, box.salt, box.rounds);
      if (await write(next, copy.auth?.token, message)) { data = copy; pending = {}; clearTimeout(flushTimer); return; }
      await new Promise((r) => setTimeout(r, 300 + Math.random() * 700));
    }
    throw fail("השמירה נכשלה אחרי כמה ניסיונות — מנסים שוב", 503);
  }
  async function tryRemembered() {
    const r = await o.remember?.load();
    if (!r || !box) return false;
    if (r.salt !== box.salt) { await o.remember?.clear(); return false; }
    try {
      data = await openBox(box, r.key);
      key = r.key;
      return true;
    } catch {
      await o.remember?.clear();
      return false;
    }
  }

  return {
    /** "none" (nothing online yet) | "locked" | "open". Opens by itself when this device remembers it. */
    async state() {
      if (data) {
        try { await openLatest(); } catch (e) { if (e.status === 423 || e.status === 410) return this.state(); throw e; }
        return "open";
      }
      await read();
      if (!box) return "none";
      return (await tryRemembered()) ? "open" : "locked";
    },
    unlocked: () => Boolean(data),
    /** replace: a forgotten password — a new copy over the old one (its business keys are lost here; GitHub keeps its own). */
    async create(password, initial, { replace = false } = {}) {
      await read();
      if (box && !replace) throw fail("כבר יש עותק נעול — מקלידים את הסיסמה שלו", 409);
      const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
      const k = await deriveKey(password, salt, ROUNDS, o.extractable);
      const next = await sealBox(initial, k, salt, ROUNDS);
      if (!(await write(next, initial.auth?.token, "control: locked keys created"))) throw fail("מכשיר אחר התחבר באותו רגע — מרעננים את הדף", 409);
      key = k;
      data = initial;
      await o.remember?.save(k, salt);
    },
    /** true = open; false = wrong password. */
    async unlock(password) {
      await read();
      if (!box) throw fail("עוד אין עותק נעול — מתחברים פעם אחת עם מפתח GitHub", 404);
      const k = await deriveKey(password, box.salt, box.rounds, o.extractable);
      try {
        data = await openBox(box, k);
      } catch {
        return false;
      }
      key = k;
      await o.remember?.save(k, box.salt);
      return true;
    },
    async forget() {
      await o.remember?.clear();
      key = null;
      data = null;
    },
    async changePassword(password) {
      need();
      for (let i = 0; i < 6; i++) {
        await openLatest();
        const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
        const k = await deriveKey(password, salt, ROUNDS, o.extractable);
        const next = await sealBox(data, k, salt, ROUNDS);
        if (await write(next, data.auth?.token, "control: password changed")) {
          key = k;
          await o.remember?.save(k, salt);
          return;
        }
      }
      throw fail("השמירה נכשלה אחרי כמה ניסיונות — מנסים שוב", 503);
    },
    update,
    // The pieces core.mjs needs.
    getAuth: () => data?.auth ?? null,
    setAuth: (auth) => update((d) => { d.auth = auth; }, "control: GitHub key changed"),
    keys: {
      read: (id) => ({ ...(need().keys?.[id] ?? {}) }),
      write: (id, k) => update((d) => { (d.keys ??= {})[id] = k; }),
    },
    drafts: {
      list: () => Object.entries(need().drafts ?? {}).map(([name, d]) => ({ name, savedAt: d.savedAt, title: d.title ?? name })),
      get: (name) => {
        const d = need().drafts?.[name];
        if (!d) throw fail("הטיוטה לא נמצאה", 404);
        return d;
      },
      // Drafts are saved while typing: kept here at once, written online at most every 10 s (each
      // write is a commit), and right away when the page goes to the background (flush).
      put: (name, draft) => {
        (need().drafts ??= {})[name] = draft;
        pending[name] = draft;
        clearTimeout(flushTimer);
        flushTimer = setTimeout(() => flush().catch(() => {}), 10_000);
      },
      remove: (name) => { delete pending[name]; return update((d) => { delete d.drafts?.[name]; }); },
    },
    flush,
  };
  async function flush() {
    clearTimeout(flushTimer);
    const batch = pending;
    pending = {};
    if (!Object.keys(batch).length || !data) return;
    try {
      await update((d) => { d.drafts = { ...(d.drafts ?? {}), ...batch }; }, "control: draft saved");
    } catch (e) {
      pending = { ...batch, ...pending };
      throw e;
    }
  }
}
