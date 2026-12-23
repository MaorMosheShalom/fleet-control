// The control page's files: the name the phone page serves (GitHub Pages) → the name in a PC kit's
// app/ folder. Used by web.mjs (publishes them + version.json), make-kit.mjs (the kit's own
// version.json) and update.mjs (a PC updating itself, owner 2026-12-21: "every time I have changes,
// the other PC gets them too"). Nothing else is ever written by an update: not data/ (her keys),
// node_modules, tools/node or start.bat.
import { createHash } from "node:crypto";

export const KIT_FILES = {
  "index.html": "page.html",
  "page.js": "page.js",
  "core.mjs": "core.mjs",
  "vault-core.mjs": "vault-core.mjs",
  "guide.js": "guide.js",
  "server.mjs": "server.mjs",
  "update.mjs": "update.mjs",
  "kit-files.mjs": "kit-files.mjs",
  "manifest.json": "manifest.json",
  "icon.svg": "icon.svg",
  "icon-180.png": "icon-180.png",
  "icon-192.png": "icon-192.png",
  "icon-512.png": "icon-512.png",
  "config-data.json": "config-data.json",
};

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** files: { <served name>: bytes } → { version, commit, builtAt, files: { name: sha256 } }. */
export function manifestOf(files, commit = "") {
  const hashes = Object.fromEntries(Object.keys(KIT_FILES).filter((n) => files[n] !== undefined).map((n) => [n, sha256(files[n])]));
  const version = sha256(Object.keys(hashes).sort().map((k) => `${k}:${hashes[k]}`).join("\n")).slice(0, 12);
  return { version, commit, builtAt: new Date().toISOString(), files: hashes };
}
