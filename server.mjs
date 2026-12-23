// The control app (fleet, owner 2026-12-20: "everything from the batch file", on any PC, no AI).
// A local server (127.0.0.1, random port, a secret token in the address) behind start.bat. The logic
// lives in core.mjs (shared with the phone version, which runs the same page on GitHub Pages). All keys
// are in the ONE locked copy shared by every device (vault-core.mjs, owner 2026-12-21); this PC only
// remembers the key made from her password, under Windows DPAPI (only her Windows user can read it).
// Before 2026-12-21 this PC kept its own GitHub key, business keys and drafts (DPAPI files): they move
// into the shared copy once, then are removed (`legacy`).
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createCore } from "./core.mjs";
import { createSharedVault, vaultRepoFromAddress } from "./vault-core.mjs";
import { check as checkUpdate, update as runUpdate } from "./update.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(HERE, "..", "data");
mkdirSync(path.join(DATA, "drafts"), { recursive: true });
mkdirSync(path.join(DATA, "keys"), { recursive: true });
// After "לעדכן עכשיו" the board restarts on the same address (start.bat runs it again, exit 3), so
// the open page just reloads.
const RESTART_FILE = path.join(DATA, "restart.json");
const RESTART = existsSync(RESTART_FILE) ? JSON.parse(readFileSync(RESTART_FILE, "utf8")) : null;
rmSync(RESTART_FILE, { force: true });
const TOKEN = RESTART?.token ?? randomBytes(18).toString("hex");
const SETTINGS_FILE = path.join(DATA, "settings.json");

// ── DPAPI (current Windows user) ───────────────────────────────────────────────────────────────
function dpapi(mode, value) {
  const script =
    mode === "protect"
      ? "Add-Type -AssemblyName System.Security; [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($env:V), $null, 'CurrentUser'))"
      : "Add-Type -AssemblyName System.Security; [Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($env:V), $null, 'CurrentUser'))";
  return execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { env: { ...process.env, V: value }, encoding: "utf8" }).trim();
}
const readSettings = () => (existsSync(SETTINGS_FILE) ? JSON.parse(readFileSync(SETTINGS_FILE, "utf8")) : {});
const writeSettings = (s) => writeFileSync(SETTINGS_FILE, JSON.stringify(s, null, 2));
// Decrypted once per run (DPAPI goes through PowerShell, about a second a call).
let tokenCache = { protectedValue: null, token: null };
const KEYS_DIR = path.join(DATA, "keys");
const DRAFTS_DIR = path.join(DATA, "drafts");
const REMEMBER = path.join(DATA, "vault-key.bin");
const API_BASE = process.env.FLEET_GITHUB_API || "https://api.github.com"; // tests: a stand-in for api.github.com
const HEADERS = { "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "fleet-control" };
// Where the locked copy is: the phone page's repo, from the address the kit was made with (kit.json).
const KIT = existsSync(path.join(HERE, "kit.json")) ? JSON.parse(readFileSync(path.join(HERE, "kit.json"), "utf8")) : {};
const VAULT_REPO = process.env.FLEET_VAULT_REPO || vaultRepoFromAddress(KIT.updateFrom || "");

const vault = createSharedVault({
  apiBase: API_BASE,
  repo: VAULT_REPO,
  headers: HEADERS,
  extractable: true, // so this PC can keep the key under DPAPI
  remember: {
    async load() {
      if (!existsSync(REMEMBER)) return null;
      try {
        const j = JSON.parse(dpapi("unprotect", readFileSync(REMEMBER, "utf8")));
        const key = await crypto.subtle.importKey("raw", Buffer.from(j.raw, "base64"), { name: "AES-GCM" }, true, ["encrypt", "decrypt"]);
        return { key, salt: j.salt };
      } catch {
        return null;
      }
    },
    async save(key, salt) {
      const raw = Buffer.from(await crypto.subtle.exportKey("raw", key)).toString("base64");
      writeFileSync(REMEMBER, dpapi("protect", JSON.stringify({ raw, salt })));
    },
    clear: () => rmSync(REMEMBER, { force: true }),
  },
});

// What this PC kept by itself before the shared copy (moved in once, then removed).
const listDir = (dir, ext) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(ext)) : []);
const legacy = {
  auth() {
    const s = readSettings();
    if (!s.tokenProtected) return null;
    if (tokenCache.protectedValue !== s.tokenProtected) tokenCache = { protectedValue: s.tokenProtected, token: dpapi("unprotect", s.tokenProtected) };
    return { repo: s.repo ?? "", token: tokenCache.token };
  },
  keys: () => Object.fromEntries(listDir(KEYS_DIR, ".bin").map((f) => [f.replace(/\.bin$/, ""), JSON.parse(dpapi("unprotect", readFileSync(path.join(KEYS_DIR, f), "utf8")))])),
  drafts: () => Object.fromEntries(listDir(DRAFTS_DIR, ".json").map((f) => [f.replace(/\.json$/, ""), JSON.parse(readFileSync(path.join(DRAFTS_DIR, f), "utf8"))])),
  clear() {
    for (const f of listDir(KEYS_DIR, ".bin")) rmSync(path.join(KEYS_DIR, f), { force: true });
    for (const f of listDir(DRAFTS_DIR, ".json")) rmSync(path.join(DRAFTS_DIR, f), { force: true });
    const s = readSettings();
    delete s.tokenProtected;
    delete s.repo;
    writeSettings(s);
    tokenCache = { protectedValue: null, token: null };
  },
};

const core = createCore({
  apiBase: API_BASE,
  headers: HEADERS,
  getAuth: () => vault.getAuth(),
  setAuth: (a) => vault.setAuth(a),
  keys: vault.keys,
  drafts: vault.drafts,
  vault,
  legacy,
  async health(url) {
    try {
      const r = await fetch(new URL("/terms", url), { redirect: "follow" });
      return { ok: r.ok, status: r.status };
    } catch (e) {
      return { ok: false, status: String(e.message).slice(0, 60) };
    }
  },
  async sodium() {
    const { default: sodium } = await import("libsodium-wrappers");
    await sodium.ready;
    return sodium;
  },
});

// ── HTTP ───────────────────────────────────────────────────────────────────────────────────────
const json = (res, status, data) => {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
};
const readBody = (req) => new Promise((resolve) => { let s = ""; req.on("data", (c) => (s += c)); req.on("end", () => resolve(s ? JSON.parse(s) : {})); });
let lastPing = Date.now();
let kitCheck = null;
// The page's own files hold no data, so they're served without the token (module scripts can't carry it).
const STATIC = {
  "/page.js": "text/javascript; charset=utf-8", "/core.mjs": "text/javascript; charset=utf-8", "/vault-core.mjs": "text/javascript; charset=utf-8", "/guide.js": "text/javascript; charset=utf-8",
  "/manifest.json": "application/manifest+json; charset=utf-8", "/icon.svg": "image/svg+xml", "/icon-180.png": "image/png", "/icon-192.png": "image/png", "/icon-512.png": "image/png",
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (STATIC[url.pathname] && req.method === "GET" && existsSync(path.join(HERE, url.pathname.slice(1)))) {
    res.writeHead(200, { "Content-Type": STATIC[url.pathname], "Cache-Control": "no-store" });
    return res.end(readFileSync(path.join(HERE, url.pathname.slice(1))));
  }
  if (url.searchParams.get("t") !== TOKEN && req.headers["x-token"] !== TOKEN) return json(res, 403, { error: "forbidden" });
  if (url.pathname === "/") {
    const html = readFileSync(path.join(HERE, "page.html"), "utf8");
    const data = existsSync(path.join(HERE, "config-data.json")) ? readFileSync(path.join(HERE, "config-data.json"), "utf8") : "{}";
    const boot = `<script>window.FC_BOOT = { token: ${JSON.stringify(TOKEN)}, data: ${data.replace(/</g, "\\u003c")} };</script>`;
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    return res.end(html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "").replace("<!--BOOT-->", boot));
  }
  try {
    if (url.pathname === "/api/ping") { lastPing = Date.now(); return json(res, 200, { ok: true }); }
    // This board's version, and whether the phone page has a newer one (checked at most every 10 minutes).
    if (url.pathname === "/api/kit" && req.method === "GET") {
      if (!kitCheck || Date.now() - kitCheck.at > 10 * 60_000 || url.searchParams.get("force")) kitCheck = { at: Date.now(), ...(await checkUpdate()) };
      return json(res, 200, kitCheck);
    }
    if (url.pathname === "/api/kit/update" && req.method === "POST") {
      await vault.flush().catch(() => {});
      const r = await runUpdate();
      if (!r.updated) { kitCheck = null; return json(res, 200, { ok: false, why: r.why }); }
      writeFileSync(RESTART_FILE, JSON.stringify({ port: server.address().port, token: TOKEN }));
      json(res, 200, { ok: true, restarting: true, version: r.version });
      setTimeout(() => process.exit(3), 300);
      return;
    }
    if (url.pathname === "/api/quit") { await vault.flush().catch(() => {}); setTimeout(() => process.exit(0), 200); return json(res, 200, { ok: true }); }
    json(res, 200, await core.call(req.method, url.pathname + url.search, req.method === "GET" ? {} : await readBody(req)));
  } catch (e) {
    json(res, e.status && e.status < 600 ? e.status : 500, { error: e.message });
  }
});
let reopen = !RESTART;
server.on("error", (e) => {
  // The old address is taken: a new one, and open the browser there.
  if (e.code === "EADDRINUSE" && RESTART) { reopen = true; server.listen(0, "127.0.0.1"); } else throw e;
});
server.on("listening", () => {
  const { port } = server.address();
  const address = `http://127.0.0.1:${port}/?t=${TOKEN}`;
  rmSync(path.join(HERE, "updated.flag"), { force: true }); // this version came up fine
  console.log(`לוח הבקרה פתוח בדפדפן. אם לא נפתח: ${address}`);
  if (process.env.FLEET_ADDRESS_FILE) writeFileSync(process.env.FLEET_ADDRESS_FILE, address);
  console.log("לסגירה: סוגרים את החלון הזה.");
  if (reopen && process.platform === "win32" && !process.env.FLEET_NO_BROWSER) spawn("cmd", ["/c", "start", "", address], { detached: true, stdio: "ignore" }).unref();
});
server.listen(RESTART?.port ?? 0, "127.0.0.1");
setInterval(() => { if (Date.now() - lastPing > 15 * 60_000) process.exit(0); }, 60_000);
