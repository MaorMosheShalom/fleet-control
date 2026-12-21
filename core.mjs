// The control app's logic (fleet), shared by the two ways it runs:
//   - the PC kit: server.mjs (start.bat), keys kept with Windows DPAPI;
//   - the phone / any browser: the page itself (GitHub Pages), keys kept encrypted with her PIN.
// It talks to GitHub ONLY through its API. Everything that differs between the two (where the GitHub
// key and each business's keys are kept, drafts, libsodium, the site health check) comes in `env`.
// Plain JavaScript that runs in Node 18+ and in a browser: no Buffer, no fs.

const enc = new TextEncoder();
const dec = new TextDecoder();
export const b64 = (s) => {
  const bytes = enc.encode(s);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};
export const unb64 = (s) => dec.decode(Uint8Array.from(atob(String(s).replace(/\s/g, "")), (c) => c.charCodeAt(0)));
export const safeName = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 40);
const fail = (message, status) => Object.assign(new Error(message), { status });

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
 *   health(url): {ok, status}, sodium(): libsodium (ready)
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
      let user = null;
      if (auth?.token && auth?.repo) {
        try { user = (await gh("GET", "/user")).login; } catch { user = null; }
      }
      return { repo: auth?.repo ?? "", connected: Boolean(user), user };
    },
    "POST /api/connect": async (body) => {
      const repo = String(body.repo ?? "").trim().replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "").replace(/\/$/, "");
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw fail("כתובת מאגר לא תקינה (משתמש/שם-המאגר)", 400);
      const token = String(body.token ?? "").trim();
      if (!token) throw fail("חסר מפתח GitHub", 400);
      await env.setAuth({ repo, token });
      const r = await gh("GET", "");
      return { ok: true, repo: r.full_name };
    },
    "GET /api/overview": async () => {
      const list = (await gh("GET", "/contents/businesses?ref=main")).filter((f) => f.name.endsWith(".json") && !f.name.startsWith("_"));
      const [catalogFile, tagList, main, vendor, accounts, secrets, releases, next, resultsFile, publishedFile] = await Promise.all([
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
      ]);
      const businesses = await Promise.all(list.map(async (f) => {
        const [file, st] = await Promise.all([getFile(f.path), getFile(`status/${f.name.replace(/\.json$/, "")}/status.json`, "fleet-status")]);
        const b = JSON.parse(file.text);
        const local = await env.keys.read(b.id);
        return { ...b, status: st ? JSON.parse(st.text) : null, fileHash: await businessFileHash(file.text), hasKeys: Object.keys(local).length > 0, hasSecret: secrets.includes(`BIZ_${b.id.toUpperCase()}`) };
      }));
      // Every version × every business. Results saved before results.json (only status.json) count too.
      const results = resultsFile ? JSON.parse(resultsFile.text) : {};
      for (const b of businesses) {
        const st = b.status;
        if (st?.sha && !results[st.sha]?.[b.id]) (results[st.sha] ??= {})[b.id] = { ok: st.ok, why: st.why ?? "", ref: st.ref ?? "", testedAt: st.testedAt, businessFile: st.businessFile ?? null, businessFileNorm: st.businessFileNorm ?? null };
      }
      const notes = Object.fromEntries((Array.isArray(releases) ? releases : []).map((r) => [r.tag_name, { body: r.body ?? "", date: r.published_at ?? r.created_at ?? null }]));
      const tags = sortVersions(tagList.map((t) => ({ name: t.name, sha: t.commit.sha })).filter((t) => VERSION_RE.test(t.name)))
        .map((t) => ({ ...t, notes: notes[t.name]?.body ?? "", date: notes[t.name]?.date ?? null }));
      return {
        businesses,
        catalog: JSON.parse(catalogFile.text).features,
        tags,
        results,
        published: publishedFile ? JSON.parse(publishedFile.text) : {},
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
        throw fail("המפתחות של העסק הזה לא שמורים במכשיר הזה, אבל יש לו מפתחות ב־GitHub. שליחה עכשיו מחליפה את כולם — ממלאים את כל המפתחות שיש ומסמנים ״אלה כל המפתחות״.", 409);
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
      const inputs = body.workflow === "publish" ? { businesses: body.businesses, version: body.version } : { businesses: body.businesses || "all", ref: body.ref || "main" };
      await gh("POST", `/actions/workflows/${workflow}/dispatches`, { ref: "main", inputs });
      return { ok: true };
    },
    // What's running now, in the page (no GitHub links): per run, who and which version (from its
    // title), and for a run in progress each business's current step.
    "GET /api/activity": async () => {
      const runs = ((await gh("GET", "/actions/runs?per_page=15")).workflow_runs ?? []).filter((r) => /^Fleet — (test|publish)/.test(r.name));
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
