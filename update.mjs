// A PC kit updating itself from the phone page (fleet, owner 2026-12-21: "every time I have changes,
// the other PC gets them too"). start.bat runs it before the server; the server runs it again when
// she presses "לעדכן עכשיו".
//   node update.mjs             → update if the phone page has a newer version (exit 0 either way)
//   node update.mjs --check     → print {current, latest, available} as JSON
//   node update.mjs --rollback  → put back the files from before the last update, and skip that version
// Safe by design: only the files in kit-files.mjs, each checked against its sha256 in version.json
// before anything is replaced (all or nothing); the old files go to previous/. Offline or a bad file
// → it changes nothing and the board opens as it was. It never touches data/ (her keys),
// node_modules, tools/node or start.bat.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { KIT_FILES, sha256 } from "./kit-files.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PREV = path.join(HERE, "previous");
const at = (name) => path.join(HERE, name);
const readJson = (p, fallback) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return fallback; } };
const kit = readJson(at("kit.json"), {});
const FROM = String(process.env.FLEET_UPDATE_FROM || kit.updateFrom || "").replace(/\/?$/, "/");
const local = () => readJson(at("version.json"), { version: "", files: {} });
const say = (text) => console.log(text);

async function latest() {
  if (FROM === "/") throw new Error("no address");
  const res = await fetch(`${FROM}version.json?t=${Date.now()}`, { cache: "no-store", signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`version.json ${res.status}`);
  const v = await res.json();
  if (!v.version || !v.files || typeof v.files !== "object") throw new Error("version.json is not valid");
  return v;
}

export async function check() {
  const cur = local();
  try {
    const v = await latest();
    const skipped = readJson(at("skip.json"), {}).version;
    return { current: cur.version, commit: cur.commit ?? "", builtAt: cur.builtAt ?? null, latest: v.version, latestCommit: v.commit ?? "", available: v.version !== cur.version && v.version !== skipped };
  } catch (e) {
    return { current: cur.version, commit: cur.commit ?? "", builtAt: cur.builtAt ?? null, latest: null, available: false, offline: String(e.message) };
  }
}

/** → { updated, version?, why? } */
export async function update() {
  let v;
  try { v = await latest(); } catch (e) { return { updated: false, why: `offline: ${e.message}` }; }
  const cur = local();
  if (v.version === cur.version) return { updated: false, why: "up to date" };
  if (v.version === readJson(at("skip.json"), {}).version) return { updated: false, why: "this version failed here before" };
  // Download every changed file and check it, before replacing anything.
  const fresh = {};
  for (const [name, hash] of Object.entries(v.files)) {
    const target = KIT_FILES[name];
    if (!target || !/^[a-f0-9]{64}$/.test(hash)) return { updated: false, why: `unexpected file in version.json: ${name}` };
    if (existsSync(at(target)) && sha256(readFileSync(at(target))) === hash) continue;
    let bytes;
    try {
      const res = await fetch(`${FROM}${name}?v=${v.version}`, { cache: "no-store", signal: AbortSignal.timeout(15000) });
      if (!res.ok) return { updated: false, why: `${name}: ${res.status}` };
      bytes = Buffer.from(await res.arrayBuffer());
    } catch (e) {
      return { updated: false, why: `offline: ${e.message}` };
    }
    if (sha256(bytes) !== hash) return { updated: false, why: `${name}: the file doesn't match its fingerprint — not updated` };
    fresh[target] = bytes;
  }
  rmSync(PREV, { recursive: true, force: true });
  mkdirSync(PREV, { recursive: true });
  for (const target of Object.keys(fresh)) if (existsSync(at(target))) copyFileSync(at(target), path.join(PREV, target));
  if (existsSync(at("version.json"))) copyFileSync(at("version.json"), path.join(PREV, "version.json"));
  writeFileSync(path.join(PREV, "files.json"), JSON.stringify(Object.keys(fresh)));
  for (const [target, bytes] of Object.entries(fresh)) writeFileSync(at(target), bytes);
  writeFileSync(at("version.json"), JSON.stringify(v, null, 2));
  writeFileSync(at("updated.flag"), v.version); // the server removes it once it is up; start.bat rolls back if it never comes up
  return { updated: true, version: v.version, commit: v.commit ?? "", files: Object.keys(fresh) };
}

export function rollback() {
  if (!existsSync(path.join(PREV, "version.json"))) return { rolledBack: false };
  const bad = local().version;
  for (const target of readJson(path.join(PREV, "files.json"), [])) {
    if (existsSync(path.join(PREV, target))) copyFileSync(path.join(PREV, target), at(target));
    else rmSync(at(target), { force: true });
  }
  copyFileSync(path.join(PREV, "version.json"), at("version.json"));
  writeFileSync(at("skip.json"), JSON.stringify({ version: bad }));
  rmSync(PREV, { recursive: true, force: true });
  rmSync(at("updated.flag"), { force: true });
  return { rolledBack: true, skipped: bad };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--check")) console.log(JSON.stringify(await check()));
  else if (process.argv.includes("--rollback")) {
    const r = rollback();
    say(r.rolledBack ? "העדכון האחרון לא עלה — הלוח חזר לגרסה הקודמת." : "אין גרסה קודמת לחזור אליה.");
  } else {
    say("בודק עדכון ללוח…");
    const r = await update();
    if (r.updated) say(`הלוח עודכן (${r.commit || r.version}).`);
    else if (r.why.startsWith("offline")) say("אין חיבור לבדיקת עדכון — ממשיכים עם מה שיש.");
    else if (r.why !== "up to date") say(`לא עודכן: ${r.why}`);
  }
}
