// The control app's logic (fleet), shared by the two ways it runs:
//   - the PC kit: server.mjs (start.bat);
//   - the phone / any browser: the page itself (GitHub Pages).
// Both keep the GitHub key and every business's keys in ONE locked copy shared by all devices
// (vault-core.mjs: connect once, then only the password on any phone/PC, owner 2026-12-21).
// It talks to GitHub ONLY through its API. Everything that differs between the two (where the GitHub
// key and each business's keys are kept, drafts, libsodium, the site health check) comes in `env`.
// Plain JavaScript that runs in Node 18+ and in a browser: no Buffer, no fs.

import { passwordProblem } from "./vault-core.mjs";

const enc = new TextEncoder();
const dec = new TextDecoder();

/**
 * 12i: what's wrong with a business's feature list, in Hebrew, or "" when it's fine: an unknown id,
 * or a feature granted without one it needs (app-features.json "requires"). Pure.
 */
export function featureProblems(features, catalog) {
  const byId = new Map((catalog ?? []).map((f) => [f.id, f]));
  const granted = new Set(Array.isArray(features) ? features : []);
  const unknown = [...granted].filter((id) => !byId.has(id));
  if (unknown.length) return `תכונות לא מוכרות: ${unknown.join(", ")}`;
  const lines = [];
  for (const id of granted) {
    const missing = (byId.get(id).requires ?? []).filter((r) => !granted.has(r));
    if (missing.length) lines.push(`״${byId.get(id).name ?? id}״ צריכה גם את: ${missing.map((r) => `״${byId.get(r)?.name ?? r}״`).join(", ")}`);
  }
  return lines.length ? `אי אפשר לשמור — ${lines.join("; ")}` : "";
}

export const b64 = (s) => {
  const bytes = enc.encode(s);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};
export const unb64 = (s) => dec.decode(Uint8Array.from(atob(String(s).replace(/\s/g, "")), (c) => c.charCodeAt(0)));
export const safeName = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 40);
const fail = (message, status) => Object.assign(new Error(message), { status });

// ── 12j (owner, 2026-12-29: "the fleet controls everything from above") ──────────────────────────
// ONE fleet key (FLEET_KEY, 32 random bytes as hex), made by this page the first time it is unlocked:
// kept in the shared locked copy (keys "_fleet") and as the repo secret FLEET_KEY for the workflows.
// Each business gets only values derived from it, never the key itself:
//   MONITOR_SECRET    = HMAC(FLEET_KEY, "monitor:<id>")  — the hourly watch's deep check;
//   FLEET_LINK_SECRET = HMAC(FLEET_KEY, "link:<id>")     — one-time links from this page (enter the
//                       admin, log every admin out, reset 2FA). One business can't make another's.
// Web Crypto only: the same code runs in the page, the PC kit, the workflows and the tests.
export const FLEET_KEYS_ID = "_fleet";
export const FLEET_LINK_ACTIONS = ["enter", "logout_all", "reset_2fa"];
export const FLEET_LINK_TTL_MS = 3 * 60 * 1000;

// ── A version needs CI green (12k, owner 2026-12-29) ─────────────────────────────────────────────
// CI (.github/workflows/ci.yml) is the only place the unit tests (every bug's regression test),
// lint, typecheck and audits run on GitHub; fleet-test clicks through each business's screens.
// Commits that change only these files never need CI (the publish's own "<business> → v…" commits run
// no workflow at all), so the newest CI run before them still counts.
export const CI_FREE_FILE = /^(businesses\/|releases\/|docs\/|status\/)|\.md$/;

/**
 * May a version be made from `head`? Pure.
 * @param {Array<{ head_sha: string, status: string, conclusion: string | null, created_at: string }>} runs CI's runs on main (push), any order
 * @param {string} head main's commit
 * @param {(sha: string) => string[] | null} changedSince files changed from that commit to head (null = unknown / not an ancestor)
 * @returns {{ ok: boolean, why: string, sha?: string }}
 */
export function ciVerdict(runs, head, changedSince) {
  const sorted = [...(runs ?? [])].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const own = sorted.find((r) => r.head_sha === head);
  let run = own;
  if (!run) {
    run = sorted.find((r) => r.status === "completed" && r.conclusion !== "cancelled" && (changedSince(r.head_sha) ?? ["?"]).every((f) => CI_FREE_FILE.test(f)));
  }
  if (!run) return { ok: false, why: "הבדיקה הבסיסית (CI) עוד לא רצה על הקוד האחרון — מחכים כמה דקות ומנסים שוב" };
  if (run.status !== "completed") return { ok: false, why: "הבדיקה הבסיסית (CI) עוד רצה — מחכים כמה דקות ומנסים שוב", sha: run.head_sha };
  if (run.conclusion !== "success") return { ok: false, why: "הבדיקה הבסיסית (CI) נכשלה על הקוד האחרון — מבקשים מ־Claude לתקן לפני גרסה", sha: run.head_sha };
  return { ok: true, why: "", sha: run.head_sha };
}

const hexOf = (bytes) => Array.from(new Uint8Array(bytes), (x) => x.toString(16).padStart(2, "0")).join("");
const bytesOfHex = (hex) => Uint8Array.from(String(hex).match(/[0-9a-f]{2}/gi) ?? [], (h) => parseInt(h, 16));

/** HMAC-SHA256 with a hex key, as hex. */
export async function hmacHex(keyHex, message) {
  const key = await globalThis.crypto.subtle.importKey("raw", bytesOfHex(keyHex), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hexOf(await globalThis.crypto.subtle.sign("HMAC", key, enc.encode(message)));
}

/** A new fleet key (64 hex characters). */
export function newFleetKey() {
  return hexOf(globalThis.crypto.getRandomValues(new Uint8Array(32)));
}

export const monitorSecretOf = (fleetKey, id) => hmacHex(fleetKey, `monitor:${id}`);
export const linkSecretOf = (fleetKey, id) => hmacHex(fleetKey, `link:${id}`);

const b64url = (s) => b64(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** A one-time link token for one business and one action: <base64url JSON>.<hex HMAC>. */
/** What publish (vercel-env.mjs) gives one site: MONITOR_SECRET (unless it has its own) + FLEET_LINK_SECRET; {} without a fleet key. */
export async function fleetDerived(fleetKey, id, current = {}) {
  if (!fleetKey || !/^[0-9a-f]{64}$/.test(fleetKey.trim()) || !id) return {};
  const key = fleetKey.trim();
  return {
    ...(current.MONITOR_SECRET ? {} : { MONITOR_SECRET: await monitorSecretOf(key, id) }),
    FLEET_LINK_SECRET: await linkSecretOf(key, id),
  };
}

/**
 * A one-time link token for one business and action: <base64url JSON>.<hex HMAC>.
 * @param {string} linkSecret
 * @param {{ business?: string, action?: string, now?: number, nonce?: string }} [options]
 */
export async function fleetLinkToken(linkSecret, { business, action, now = Date.now(), nonce } = {}) {
  if (!FLEET_LINK_ACTIONS.includes(action)) throw fail("פעולה לא מוכרת", 400);
  const n = nonce ?? hexOf(globalThis.crypto.getRandomValues(new Uint8Array(12)));
  const payload = b64url(JSON.stringify({ b: business, a: action, e: now + FLEET_LINK_TTL_MS, n }));
  return `${payload}.${await hmacHex(linkSecret, payload)}`;
}

// She once connected the page to fleet-control (the phone page's own repo) and saw no businesses
// (2026-12-21). The page now finds the app's repo itself: the one with app-features.json + businesses/.
export const NO_APP_REPO =
  "המפתח של GitHub לא פותח את המאגר של האפליקציה (זה עם הקוד של האתרים והתיקייה businesses) — כנראה נבחר בו רק fleet-control. פעם אחת ב־GitHub: github.com ← התמונה ← Settings ← Developer settings ← Fine-grained tokens ← המפתח ← Edit ← Repository access: להוסיף את המאגר של האפליקציה (ולהשאיר גם את fleet-control) ← Update. אחר כך מרעננים את הדף — אותו מפתח, לא צריך חדש.";

// Versions: vYYYY.MM.DD-n, newest first (by date, then n: -10 after -9).
export const VERSION_RE = /^v(\d{4})\.(\d{2})\.(\d{2})-(\d+)$/;
export const versionKey = (name) => { const m = VERSION_RE.exec(name); return m ? Number(m[1] + m[2] + m[3]) * 1000 + Number(m[4]) : -1; };
export const sortVersions = (list) => [...list].sort((a, b) => versionKey(b.name) - versionKey(a.name));
// The settings file's fingerprint, without the version line (= scripts/fleet/business-hash.mjs).
async function sha256Hex(text) {
  const d = await crypto.subtle.digest("SHA-256", enc.encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export async function businessFileHash(text) {
  const o = JSON.parse(text);
  delete o.version;
  return { raw: await sha256Hex(text), norm: await sha256Hex(JSON.stringify(o)) };
}
// Run titles (run-name in the workflows): "בדיקה: all · v2026.12.22-1", "פרסום: dana · v…".
export const parseRunTitle = (title) => {
  const m = /^(בדיקה|פרסום): (.+) · (.+)$/.exec(String(title ?? ""));
  return m ? { kind: m[1] === "פרסום" ? "publish" : "test", businesses: m[2].split(",").map((x) => x.trim()).filter(Boolean), version: m[3].trim() } : null;
};

// ── Impact (who a change touches) — the same rules as scripts/fleet/impact.mjs, via the compare API ──
export function globToRegex(pattern) {
  if (pattern.endsWith("/")) pattern += "**";
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*") { if (pattern[i + 1] === "*") { re += ".*"; i++; } else re += "[^/]*"; }
    else if (ch === "?") re += "[^/]";
    else if (ch === "[") { const end = pattern.indexOf("]", i + 2); if (end < 0) re += "\\["; else { re += `[${pattern.slice(i + 1, end)}]`; i = end; } }
    else re += ch.replace(/[.+^${}()|\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}
// Marker words built, not written out (the variant builder would read them as markers).
const MK = "@" + "feature-";
const MARK_START = new RegExp(`${MK}start\\s+!?([A-Za-z0-9_.-]+)`);
const MARK_END = new RegExp(`${MK}end\\b`);
const MARK_LINE = new RegExp(`${MK}line\\s+!?([A-Za-z0-9_.-]+)`);

/**
 * env: {
 *   apiBase, headers?, fetchInit?,           // GitHub API address, extra headers (Node: User-Agent), fetch options (browser: no cache)
 *   getAuth(): {repo, token} | null, setAuth({repo, token}),
 *   keys: { read(id): object, write(id, obj) },
 *   drafts: { list(): [{name,savedAt,title}], get(name), put(name, draft) },
 *   health(url): {ok, status}, sodium(): libsodium (ready),
 *   vault: the shared locked copy (vault-core.mjs createSharedVault),
 *   legacy?: what an older version kept on this device only, moved into the copy once:
 *     { auth(): {repo, token}|null, keys(): {id: {...}}, drafts(): {name: {...}}, clear() }
 * }
 */
export function createCore(env) {
  const API = String(env.apiBase || "https://api.github.com").replace(/\/$/, "");

  async function gh(method, url, body) {
    const auth = await env.getAuth();
    if (!auth?.token || !auth?.repo) throw fail("צריך קודם לחבר את GitHub (הגדרות)", 412);
    const full = url.startsWith("/user") ? `${API}${url}` : `${API}/repos/${auth.repo}${url}`;
    const res = await fetch(full, {
      method,
      ...(env.fetchInit ?? {}),
      headers: { Authorization: `Bearer ${auth.token}`, Accept: "application/vnd.github+json", ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(env.headers ?? {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    const data = text ? (() => { try { return JSON.parse(text); } catch { return text; } })() : null;
    if (!res.ok) throw fail(`GitHub ${res.status}: ${data?.message ?? String(text).slice(0, 200)}`, res.status);
    return data;
  }
  // Any repo, with a key given here (choosing the repo before it is saved).
  async function ghWith(token, url) {
    const res = await fetch(`${API}${url}`, { ...(env.fetchInit ?? {}), headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", ...(env.headers ?? {}) } });
    const text = await res.text();
    const data = text ? (() => { try { return JSON.parse(text); } catch { return text; } })() : null;
    if (!res.ok) throw fail(`GitHub ${res.status}: ${data?.message ?? String(text).slice(0, 200)}`, res.status);
    return data;
  }
  async function isAppRepo(token, repo) {
    try {
      await ghWith(token, `/repos/${repo}/contents/app-features.json?ref=main`);
      const dir = await ghWith(token, `/repos/${repo}/contents/businesses?ref=main`);
      return Array.isArray(dir);
    } catch (e) {
      if (e.status === 401) throw e;
      return false;
    }
  }
  async function findAppRepo(token) {
    const repos = await ghWith(token, "/user/repos?per_page=100&sort=updated");
    for (const r of (Array.isArray(repos) ? repos : []).filter((x) => x.name !== "fleet-control").slice(0, 30)) {
      if (await isAppRepo(token, r.full_name)) return r.full_name;
    }
    return null;
  }
  const cleanRepo = (s) => String(s ?? "").trim().replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "").replace(/\/$/, "");
  /** The key's user and the app's repo (typed, or found by itself). */
  async function resolveRepo(token, typed) {
    let user;
    try { user = (await ghWith(token, "/user")).login; } catch (e) {
      throw e.status === 401 ? fail("מפתח ה־GitHub לא תקין או שפג תוקפו — יוצרים מפתח חדש (ההוראות למטה)", 401) : e;
    }
    const repo = cleanRepo(typed);
    if (repo) {
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw fail("כתובת מאגר לא תקינה (משתמש/שם-המאגר)", 400);
      if (!(await isAppRepo(token, repo))) throw fail(`${repo} הוא לא המאגר של האפליקציה (אין בו עסקים). משאירים את השדה ריק — הלוח ימצא לבד.`, 400);
      return { repo, user };
    }
    const found = await findAppRepo(token);
    if (!found) throw fail(NO_APP_REPO, 412);
    return { repo: found, user };
  }

  /** Why a publish of `version` to these businesses would be refused (Hebrew lines; [] = go). */
  async function publishProblems(version, ids) {
    if (!VERSION_RE.test(version)) return [`לא ידועה הגרסה ${version || "—"}`];
    const all = await gh("GET", "/tags?per_page=100");
    const sha = all.find((t) => t.name === version)?.commit?.sha;
    if (!sha) return [`הגרסה ${version} לא נמצאה`];
    const resultsFile = await getFile("results.json", "fleet-status").catch(() => null);
    const results = resultsFile ? JSON.parse(resultsFile.text) : {};
    const out = [];
    for (const id of ids) {
      const file = await getFile(`businesses/${safeName(id)}.json`);
      if (!file) { out.push(`העסק ${id} לא נמצא`); continue; }
      const b = JSON.parse(file.text);
      const name = b.tenant?.businessNameHe || id;
      const r = results?.[sha]?.[id];
      if (b.version === version) out.push(`${name} כבר על ${version} — אין מה לפרסם. האתר עובד.`);
      else if (!r) out.push(`הגרסה ${version} עוד לא נבדקה אצל ${name} — מריצים בדיקה קודם.`);
      else if (!r.ok) out.push(`הבדיקה של ${version} לא עברה אצל ${name} — לא מפרסמים. האתר נשאר על ${b.version || "הגרסה הקודמת"} ועובד.`);
    }
    return out;
  }

  async function getFile(p, ref = "main") {
    try {
      const f = await gh("GET", `/contents/${encodeURI(p)}?ref=${ref}`);
      return { sha: f.sha, text: unb64(f.content ?? "") };
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
  }
  async function putFile(p, text, message) {
    const current = await getFile(p);
    return gh("PUT", `/contents/${encodeURI(p)}`, { message, content: b64(text), branch: "main", ...(current ? { sha: current.sha } : {}) });
  }
  async function sealedSecret(name, value) {
    const sodium = await env.sodium();
    const key = await gh("GET", "/actions/secrets/public-key");
    const sealed = sodium.crypto_box_seal(sodium.from_string(value), sodium.from_base64(key.key, sodium.base64_variants.ORIGINAL));
    await gh("PUT", `/actions/secrets/${name}`, { encrypted_value: sodium.to_base64(sealed, sodium.base64_variants.ORIGINAL), key_id: key.key_id });
  }
  // Names only (GitHub never gives a secret's value back). Empty if the key can't list them.
  async function secretNames() {
    try {
      return ((await gh("GET", "/actions/secrets?per_page=100")).secrets ?? []).map((s) => s.name);
    } catch {
      return [];
    }
  }

  // 12j: the fleet key — made here once (the shared locked copy + the repo secret FLEET_KEY), so
  // monitoring and the one-time links need nothing from any business. A copy without the key (an
  // older device, a lost copy) makes a new one; sites pick it up on their next publish.
  async function ensureFleetKey(names) {
    const local = await env.keys.read(FLEET_KEYS_ID);
    const saved = typeof local.FLEET_KEY === "string" && /^[0-9a-f]{64}$/.test(local.FLEET_KEY) ? local.FLEET_KEY : "";
    const key = saved || newFleetKey();
    const createdAt = (saved && local.createdAt) || new Date().toISOString();
    if (!saved) await env.keys.write(FLEET_KEYS_ID, { FLEET_KEY: key, createdAt });
    if (!saved || !names.includes("FLEET_KEY")) await sealedSecret("FLEET_KEY", key);
    return { key, createdAt };
  }

  async function impact(from, to, granted, catalog) {
    const cmp = await gh("GET", `/compare/${from}...${to}`);
    const owners = catalog.map((f) => ({ id: f.id, res: (f.paths ?? []).map(globToRegex) }));
    const why = new Set();
    const files = [];
    for (const f of cmp.files ?? []) {
      const owned = owners.filter((o) => o.res.some((re) => re.test(f.filename))).map((o) => o.id);
      let touched = owned;
      if (!owned.length) {
        if (!/^(src|public|drizzle)\//.test(f.filename) && !["package.json", "package-lock.json", "next.config.ts", "vercel.json"].includes(f.filename)) continue;
        touched = ["core"];
        if (f.patch) {
          const content = (await getFile(f.filename, to))?.text ?? "";
          const stack = [];
          const perLine = content.split("\n").map((line) => {
            const s = MARK_START.exec(line);
            if (s) { stack.push(s[1]); return s[1]; }
            if (MARK_END.test(line)) return stack.pop() ?? null;
            const one = MARK_LINE.exec(line);
            return one ? one[1] : stack.at(-1) ?? null;
          });
          const set = new Set();
          for (const m of f.patch.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
            const start = Number(m[1]);
            const count = m[2] === undefined ? 1 : Number(m[2]);
            for (let n = start; n < start + Math.max(count, 1); n++) set.add(perLine[n - 1] ?? "core");
          }
          touched = [...set];
        }
      }
      const relevant = touched.filter((t) => t === "core" || granted.includes(t));
      if (relevant.length) {
        files.push(f.filename);
        relevant.forEach((r) => why.add(r));
      }
    }
    return { affected: files.length > 0, why: [...why], files };
  }

  const ACCOUNTS = "businesses/_accounts.json";
  const routes = {
    "GET /api/state": async () => {
      const auth = await env.getAuth();
      if (!auth?.token) return { repo: "", connected: false, user: null };
      let user = null;
      try { user = (await ghWith(auth.token, "/user")).login; } catch (e) {
        return { repo: auth.repo, connected: false, user: null, problem: e.status === 401 ? "מפתח ה־GitHub פג תוקף או בוטל — הגדרות ← החלפת מפתח GitHub (יוצרים מפתח חדש לפי ההוראות)." : e.message };
      }
      // The right repo? If not and the key opens the app's repo, switch to it by itself.
      if (!auth.repo || !(await isAppRepo(auth.token, auth.repo))) {
        const found = await findAppRepo(auth.token).catch(() => null);
        if (found) {
          await env.setAuth({ ...auth, repo: found });
          return { repo: found, connected: true, user, switched: auth.repo || "" };
        }
        return { repo: auth.repo, connected: false, user, problem: NO_APP_REPO };
      }
      return { repo: auth.repo, connected: true, user };
    },
    // A new GitHub key (the old one expired or was cancelled): saved in the shared copy, so every device has it.
    "POST /api/connect": async (body) => {
      const token = String(body.token ?? "").trim();
      if (!token) throw fail("חסר מפתח GitHub", 400);
      const { repo, user } = await resolveRepo(token, body.repo);
      await env.setAuth({ repo, token });
      return { ok: true, repo, user };
    },
    // ── The shared locked copy ──
    "GET /api/vault": async () => ({ state: await env.vault.state(), legacyToken: Boolean(env.legacy?.auth?.()?.token) }),
    "POST /api/vault/create": async (body) => {
      const legacyAuth = env.legacy?.auth?.() ?? null;
      const token = String(body.token ?? "").trim() || legacyAuth?.token || "";
      if (!token) throw fail("חסר מפתח GitHub", 400);
      let problem = passwordProblem(body.password);
      if (problem) throw fail(problem, 400);
      if (body.password !== body.password2) throw fail("שתי הסיסמאות לא זהות", 400);
      const { repo, user } = await resolveRepo(token, body.repo);
      problem = passwordProblem(body.password, [user, ...repo.split("/")]);
      if (problem) throw fail(problem, 400);
      const keys = (await env.legacy?.keys?.()) ?? {};
      const drafts = (await env.legacy?.drafts?.()) ?? {};
      await env.vault.create(body.password, { auth: { repo, token }, keys, drafts }, { replace: body.replace === true });
      await env.legacy?.clear?.();
      return { ok: true, repo, user, moved: Object.keys(keys) };
    },
    "POST /api/vault/unlock": async (body) => {
      if (!(await env.vault.unlock(String(body.password ?? "")))) {
        await new Promise((r) => setTimeout(r, 800));
        throw fail("סיסמה שגויה", 401);
      }
      // Keys an older version kept only on this device join the shared copy (the copy wins on a clash).
      const keys = (await env.legacy?.keys?.()) ?? {};
      const drafts = (await env.legacy?.drafts?.()) ?? {};
      if (Object.keys(keys).length || Object.keys(drafts).length) {
        await env.vault.update((d) => {
          d.keys ??= {};
          for (const [id, k] of Object.entries(keys)) d.keys[id] = { ...k, ...(d.keys[id] ?? {}) };
          d.drafts = { ...drafts, ...(d.drafts ?? {}) };
        }, "control: keys from an older device copy");
      }
      await env.legacy?.clear?.();
      return { ok: true };
    },
    "POST /api/vault/forget": async () => { await env.vault.forget(); return { ok: true }; },
    "POST /api/vault/flush": async () => { await env.vault.flush?.(); return { ok: true }; },
    "POST /api/vault/password": async (body) => {
      const auth = await env.getAuth();
      const problem = passwordProblem(body.password, [auth?.repo?.split("/")[0], auth?.repo?.split("/")[1]]);
      if (problem) throw fail(problem, 400);
      if (body.password !== body.password2) throw fail("שתי הסיסמאות לא זהות", 400);
      await env.vault.changePassword(body.password);
      return { ok: true };
    },
    "GET /api/overview": async () => {
      const list = (await gh("GET", "/contents/businesses?ref=main")).filter((f) => f.name.endsWith(".json") && !f.name.startsWith("_"));
      const [catalogFile, tagList, main, vendor, accounts, secrets, releases, next, resultsFile, publishedFile, healthFile] = await Promise.all([
        getFile("app-features.json"),
        gh("GET", "/tags?per_page=100"),
        gh("GET", "/commits/main"),
        getFile("businesses/_vendor.json"),
        getFile(ACCOUNTS),
        secretNames(),
        gh("GET", "/releases?per_page=60").catch(() => []),
        getFile("releases/next.md"),
        getFile("results.json", "fleet-status"),
        getFile("published.json", "fleet-status"),
        getFile("health.json", "fleet-status"), // 12i: the hourly watch
      ]);
      // A business whose file can't be read shows as a red card; the others still show.
      const broken = [];
      const businesses = (await Promise.all(list.map(async (f) => {
        try {
          const [file, st] = await Promise.all([getFile(f.path), getFile(`status/${f.name.replace(/\.json$/, "")}/status.json`, "fleet-status")]);
          const b = JSON.parse(file.text);
          if (!b.id) throw new Error("אין בקובץ מזהה (id)");
          const local = await env.keys.read(b.id);
          return { ...b, status: st ? JSON.parse(st.text) : null, fileHash: await businessFileHash(file.text), hasKeys: Object.keys(local).length > 0, hasSecret: secrets.includes(`BIZ_${b.id.toUpperCase()}`) };
        } catch (e) {
          broken.push({ id: f.name.replace(/\.json$/, ""), why: e.message });
          return null;
        }
      }))).filter(Boolean);
      // Every version × every business. Results saved before results.json (only status.json) count too.
      const results = resultsFile ? JSON.parse(resultsFile.text) : {};
      for (const b of businesses) {
        const st = b.status;
        if (st?.sha && !results[st.sha]?.[b.id]) (results[st.sha] ??= {})[b.id] = { ok: st.ok, why: st.why ?? "", ref: st.ref ?? "", testedAt: st.testedAt, businessFile: st.businessFile ?? null, businessFileNorm: st.businessFileNorm ?? null };
      }
      // 12j: the fleet key exists (made now if it doesn't) — monitoring + the admin links.
      const fleet = await ensureFleetKey(secrets).then((k) => ({ ready: true, createdAt: k.createdAt }), (e) => ({ ready: false, problem: e.message }));
      const notes = Object.fromEntries((Array.isArray(releases) ? releases : []).map((r) => [r.tag_name, { body: r.body ?? "", date: r.published_at ?? r.created_at ?? null }]));
      const tags = sortVersions(tagList.map((t) => ({ name: t.name, sha: t.commit.sha })).filter((t) => VERSION_RE.test(t.name)))
        .map((t) => ({ ...t, notes: notes[t.name]?.body ?? "", date: notes[t.name]?.date ?? null }));
      return {
        businesses,
        broken,
        catalog: JSON.parse(catalogFile.text).features,
        tags,
        results,
        published: publishedFile ? JSON.parse(publishedFile.text) : {},
        health: healthFile ? JSON.parse(healthFile.text) : null,
        fleet,
        next: next ? next.text : null,
        main: { sha: main.sha, message: main.commit.message.split("\n")[0], date: main.commit.author.date },
        vendor: vendor ? JSON.parse(vendor.text) : {},
        accounts: accounts ? JSON.parse(accounts.text) : {},
        secrets,
      };
    },
    "PUT /api/business": async (body) => {
      const b = body.business;
      const id = safeName(b?.id);
      if (!id || id !== b.id) throw fail("מזהה עסק: אותיות אנגליות קטנות וספרות בלבד", 400);
      // 12i: the same check the build makes (select-business.mjs), before saving, so a feature
      // that needs another one can't be saved alone and break the next test or publish.
      const catalog = JSON.parse((await getFile("app-features.json")).text).features ?? [];
      const problem = featureProblems(b.features, catalog);
      if (problem) throw fail(problem, 400);
      await putFile(`businesses/${id}.json`, JSON.stringify(b, null, 2) + "\n", body.message || `fleet: edit ${id} (control app)`);
      return { ok: true };
    },
    // One business's line in "who has what" (merged into businesses/_accounts.json; never read by the build).
    "PUT /api/accounts": async (body) => {
      const id = safeName(body.id);
      if (!id) throw fail("חסר מזהה עסק", 400);
      const current = await getFile(ACCOUNTS);
      const file = current ? JSON.parse(current.text) : {};
      file.businesses = { ...(file.businesses ?? {}), [id]: { ...(file.businesses?.[id] ?? {}), ...(body.entry ?? {}) } };
      await putFile(ACCOUNTS, JSON.stringify(file, null, 2) + "\n", `fleet: accounts of ${id} (control app)`);
      return { ok: true };
    },
    "PUT /api/vendor": async (body) => {
      await putFile("businesses/_vendor.json", JSON.stringify(body.vendor ?? {}, null, 2) + "\n", "fleet: vendor contact (control app)");
      return { ok: true };
    },
    "PUT /api/catalog": async (body) => {
      const file = JSON.parse((await getFile("app-features.json")).text);
      const byId = new Map((body.features ?? []).map((f) => [f.id, f]));
      for (const f of file.features) {
        const n = byId.get(f.id);
        if (!n) continue;
        f.price = typeof n.price === "number" && n.price >= 0 ? n.price : null;
        f.oneTime = n.oneTime !== false;
      }
      await putFile("app-features.json", JSON.stringify(file, null, 2) + "\n", "fleet: prices (control app)");
      return { ok: true };
    },
    // The whole BIZ_<ID> secret is re-sent each time (GitHub can't give it back). If this device doesn't
    // hold the business's earlier keys but GitHub does, sending only the changed ones would erase the
    // rest, so that needs replaceAll (and at least the Vercel token, which publishing needs).
    "POST /api/keys": async (body) => {
      const id = safeName(body.id);
      if (!id) throw fail("חסר מזהה עסק", 400);
      const incoming = Object.fromEntries(Object.entries(body.keys ?? {}).map(([k, v]) => [k, String(v).trim()]).filter(([, v]) => v));
      if (!Object.keys(incoming).length) throw fail("לא מולא אף מפתח", 400);
      const local = await env.keys.read(id);
      if (!Object.keys(local).length && !body.replaceAll && (await secretNames()).includes(`BIZ_${id.toUpperCase()}`)) {
        throw fail("המפתחות של העסק הזה לא שמורים בלוח, אבל יש לו מפתחות ב־GitHub. שליחה עכשיו מחליפה את כולם — ממלאים את כל המפתחות שיש ומסמנים ״אלה כל המפתחות״.", 409);
      }
      if (body.replaceAll && !Object.keys(local).length && !incoming.VERCEL_TOKEN) throw fail("בהחלפת כל המפתחות חייבים לפחות את Vercel Token (בלעדיו אי אפשר לפרסם).", 400);
      const merged = { ...local, ...incoming };
      await sealedSecret(`BIZ_${id.toUpperCase()}`, JSON.stringify(merged));
      await env.keys.write(id, merged);
      return { ok: true, keys: Object.keys(merged) };
    },
    "GET /api/keys": async (_body, q) => ({ keys: Object.keys(await env.keys.read(safeName(q.get("id")))) }),
    "POST /api/impact": async (body) => impact(body.from, body.to, body.granted ?? [], body.catalog ?? []),
    // A new version from the current code: the tag, its "מה חדש" (releases/next.md that Claude left
    // when the stage closed, or what she typed, or the change titles since the last version), and
    // the tests of EVERY business on it start by themselves (owner 2026-12-21).
    "POST /api/release": async (body) => {
      const main = await gh("GET", "/commits/main");
      // 12k: no version unless CI is green on this code.
      const ci = await gh("GET", "/actions/workflows/ci.yml/runs?branch=main&event=push&per_page=30");
      // Only the newest finished run can count when main's own commit has none (an older one's
      // changes since are a superset), so one comparison is enough.
      const runs = ci?.workflow_runs ?? [];
      const compared = {};
      const last = [...runs].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)).find((r) => r.status === "completed" && r.conclusion !== "cancelled");
      if (last && !runs.some((r) => r.head_sha === main.sha)) {
        const cmp = await gh("GET", `/compare/${last.head_sha}...${main.sha}`).catch(() => null);
        compared[last.head_sha] = cmp && (cmp.status === "ahead" || cmp.status === "identical") ? (cmp.files ?? []).map((f) => f.filename) : null;
      }
      const verdict = ciVerdict(runs, main.sha, (sha) => compared[sha] ?? null);
      if (!verdict.ok) throw fail(verdict.why, 409);
      const all = await gh("GET", "/tags?per_page=100");
      const versions = sortVersions(all.map((t) => ({ name: t.name, sha: t.commit.sha })).filter((t) => VERSION_RE.test(t.name)));
      const next = await getFile("releases/next.md");
      let tag = versions.find((t) => t.sha === main.sha)?.name;
      const existing = Boolean(tag);
      let notes = String(body?.notes ?? "").trim() || next?.text.trim() || "";
      if (!tag) {
        const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date()).replace(/-/g, ".");
        const taken = versions.map((t) => t.name).filter((t) => t.startsWith(`v${day}-`)).map((t) => Number(t.split("-").pop()));
        tag = `v${day}-${taken.length ? Math.max(...taken) + 1 : 1}`;
        if (!notes && versions[0]) {
          const cmp = await gh("GET", `/compare/${versions[0].name}...${main.sha}`).catch(() => null);
          notes = (cmp?.commits ?? []).map((c) => c.commit.message.split("\n")[0]).filter((m) => !/^fleet: \w+ → v|^fleet status/.test(m)).map((m) => `- ${m}`).join("\n");
        }
        await gh("POST", "/git/refs", { ref: `refs/tags/${tag}`, sha: main.sha });
      }
      const release = await gh("GET", `/releases/tags/${tag}`).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
      if (!release) await gh("POST", "/releases", { tag_name: tag, name: tag, body: notes || "—" });
      if (next) await gh("DELETE", "/contents/releases/next.md", { message: `fleet: ${tag} made — its notes are now the version's "מה חדש"`, sha: next.sha, branch: "main" });
      if (!existing) await gh("POST", "/actions/workflows/fleet-test.yml/dispatches", { ref: "main", inputs: { businesses: "all", ref: tag } });
      return { tag, existing };
    },
    "POST /api/run": async (body) => {
      const workflow = body.workflow === "publish" ? "fleet-publish.yml" : "fleet-test.yml";
      // 12m (owner 2027-01-01: "I clicked פרסום and see no change"): a publish that fleet-publish
      // would refuse anyway is refused here at once, with the reason, and nothing starts.
      if (body.workflow === "publish") {
        const problems = await publishProblems(String(body.version ?? ""), String(body.businesses ?? "").split(",").map((x) => x.trim()).filter(Boolean));
        if (problems.length) throw fail(problems.join("\n"), 409);
      }
      const inputs = body.workflow === "publish" ? { businesses: body.businesses, version: body.version } : { businesses: body.businesses || "all", ref: body.ref || "main" };
      await gh("POST", `/actions/workflows/${workflow}/dispatches`, { ref: "main", inputs });
      return { ok: true };
    },
    // 12i: "חיבור ניטור" — a new MONITOR_SECRET in the business's keys (BIZ_<ID>); the site gets it
    // on its next publish, and then the hourly watch runs its deep check.
    "POST /api/monitor": async (body) => {
      const id = safeName(body.id);
      if (!id) throw fail("חסר מזהה עסק", 400);
      const local = await env.keys.read(id);
      if (!Object.keys(local).length && (await secretNames()).includes(`BIZ_${id.toUpperCase()}`)) {
        throw fail("המפתחות של העסק הזה לא שמורים בלוח. קודם ממלאים אותם (עריכה ומפתחות ← ״אלה כל המפתחות״), ואז מחברים ניטור.", 409);
      }
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      const secret = Array.from(bytes, (x) => x.toString(16).padStart(2, "0")).join("");
      const merged = { ...local, MONITOR_SECRET: secret };
      await sealedSecret(`BIZ_${id.toUpperCase()}`, JSON.stringify(merged));
      await env.keys.write(id, merged);
      return { ok: true };
    },
    // 12j: a one-time link to a business's site, made here (instant, no workflow): enter its admin,
    // log every admin out, or reset its 2FA. The site checks it with its FLEET_LINK_SECRET.
    "POST /api/fleet-link": async (body) => {
      const id = safeName(body.id);
      const action = String(body.action ?? "");
      const site = String(body.site ?? "").trim().replace(/\/+$/, "");
      if (!id || !FLEET_LINK_ACTIONS.includes(action)) throw fail("פעולה לא מוכרת", 400);
      if (!/^https:\/\/[^\s/]+$/.test(site)) throw fail("לא ידועה כתובת האתר של העסק (עריכה ← כתובת האתר)", 400);
      const { key } = await ensureFleetKey(await secretNames());
      const token = await fleetLinkToken(await linkSecretOf(key, id), { business: id, action });
      return { url: `${site}/fleet?t=${encodeURIComponent(token)}` };
    },
    // 12i: restart (a redeploy of its current version) or "run the nightly jobs now", by a short
    // workflow that uses the business's own keys (fleet-action.yml) — the same from phone and PC.
    "POST /api/action": async (body) => {
      const id = safeName(body.id);
      const action = body.action === "restart" ? "restart" : body.action === "run_jobs" ? "run_jobs" : null;
      if (!id || !action) throw fail("פעולה לא מוכרת", 400);
      await gh("POST", "/actions/workflows/fleet-action.yml/dispatches", { ref: "main", inputs: { business: id, action } });
      return { ok: true };
    },
    // 12i: the backups a business can go back to, newest first: hourly (3 days, from the watch),
    // nightly (30 days) and weekly full ones.
    "GET /api/backups": async (_b, q) => {
      const id = safeName(q.get("id"));
      if (!id) throw fail("חסר מזהה עסק", 400);
      const health = await getFile("health.json", "fleet-status").catch(() => null);
      const watched = health ? JSON.parse(health.text).businesses?.[id] : null;
      const hourly = (watched?.backups ?? []).map((x) => ({ artifact: x.artifact, at: x.at, kind: "hourly" }));
      // The first business keeps its nightly / weekly backups in the repo's own workflow (db-backup.yml).
      const own = new RegExp(watched?.repoBackups ? "^db-backup-(nightly|full)-" : `^backup-${id}-`);
      const list = ((await gh("GET", "/actions/artifacts?per_page=100")).artifacts ?? [])
        .filter((a) => !a.expired && own.test(a.name))
        .map((a) => ({ artifact: a.name, at: a.created_at, kind: /full/.test(a.name) ? "full" : "nightly" }));
      const now = Date.now();
      return { backups: [...hourly, ...list].filter((x) => Date.parse(x.at) > now - 31 * 86400000).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)) };
    },
    "POST /api/restore": async (body) => {
      const id = safeName(body.id);
      const artifact = String(body.artifact ?? "");
      if (!id || !/^[\w.-]+$/.test(artifact)) throw fail("חסר עסק או גיבוי", 400);
      await gh("POST", "/actions/workflows/fleet-restore.yml/dispatches", { ref: "main", inputs: { business: id, artifact } });
      return { ok: true };
    },
    // 12i: the fleet Gmail the hourly watch sends alerts from, and where they go.
    "POST /api/fleet-mail": async (body) => {
      const user = String(body.user ?? "").trim();
      const pass = String(body.pass ?? "").replace(/\s+/g, "");
      const to = String(body.to ?? "").trim() || user;
      if (!/^[^@\s]+@[^@\s]+$/.test(user) || pass.length < 16 || !/^[^@\s]+@[^@\s]+$/.test(to)) throw fail("צריך כתובת Gmail, סיסמת אפליקציה (16 תווים) וכתובת להתראות", 400);
      await sealedSecret("FLEET_GMAIL_USER", user);
      await sealedSecret("FLEET_GMAIL_APP_PASSWORD", pass);
      await sealedSecret("FLEET_ALERT_EMAIL", to);
      return { ok: true };
    },
    // What's running now, in the page (no GitHub links): per run, who and which version (from its
    // title), and for a run in progress each business's current step.
    "GET /api/activity": async () => {
      const runs = ((await gh("GET", "/actions/runs?per_page=15")).workflow_runs ?? []).filter((r) => /^Fleet — (test|publish|restore|action)/.test(r.name));
      return Promise.all(runs.slice(0, 8).map(async (r) => {
        const t = parseRunTitle(r.display_title) ?? { kind: /publish/.test(r.name) ? "publish" : "test", businesses: [], version: "" };
        const item = { id: r.id, ...t, status: r.status, conclusion: r.conclusion, created: r.created_at, updated: r.updated_at, jobs: [] };
        if (r.status !== "completed") {
          const jobs = (await gh("GET", `/actions/runs/${r.id}/jobs?per_page=50`).catch(() => ({ jobs: [] }))).jobs ?? [];
          item.jobs = jobs.map((j) => {
            const steps = j.steps ?? [];
            const cur = steps.find((x) => x.status === "in_progress") ?? [...steps].reverse().find((x) => x.status === "completed");
            return { name: j.name, business: /\(([^)]+)\)$/.exec(j.name)?.[1] ?? null, status: j.status, conclusion: j.conclusion, step: cur?.name ?? "", stepNo: cur?.number ?? 0, steps: steps.length };
          });
        }
        return item;
      }));
    },
    "GET /api/screenshot": async (_b, q) => {
      const f = await gh("GET", `/contents/status/${safeName(q.get("id"))}/${encodeURIComponent(q.get("name"))}?ref=fleet-status`).catch(() => null);
      return { data: f?.content ? `data:image/png;base64,${f.content.replace(/\n/g, "")}` : null };
    },
    "GET /api/health": async (_b, q) => env.health(q.get("url")),
    "GET /api/drafts": async () => env.drafts.list(),
    "GET /api/draft": async (_b, q) => env.drafts.get(safeName(q.get("name")) || "draft"),
    "PUT /api/draft": async (body) => {
      const name = safeName(body.name) || "draft";
      await env.drafts.put(name, { ...body.draft, savedAt: new Date().toISOString() });
      return { ok: true, name };
    },
  };

  /** Runs one route: call("GET", "/api/keys?id=x"). */
  async function call(method, pathWithQuery, body) {
    const url = new URL(pathWithQuery, "http://local");
    const route = routes[`${method} ${url.pathname}`];
    if (!route) throw fail("not found", 404);
    return route(body ?? {}, url.searchParams);
  }
  return { routes, call, gh };
}
