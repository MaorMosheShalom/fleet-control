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
      const [catalogFile, tagList, main, vendor, accounts, secrets] = await Promise.all([
        getFile("app-features.json"),
        gh("GET", "/tags?per_page=30"),
        gh("GET", "/commits/main"),
        getFile("businesses/_vendor.json"),
        getFile(ACCOUNTS),
        secretNames(),
      ]);
      const businesses = await Promise.all(list.map(async (f) => {
        const [file, st] = await Promise.all([getFile(f.path), getFile(`status/${f.name.replace(/\.json$/, "")}/status.json`, "fleet-status")]);
        const b = JSON.parse(file.text);
        const local = await env.keys.read(b.id);
        return { ...b, status: st ? JSON.parse(st.text) : null, hasKeys: Object.keys(local).length > 0, hasSecret: secrets.includes(`BIZ_${b.id.toUpperCase()}`) };
      }));
      const tags = tagList.map((t) => ({ name: t.name, sha: t.commit.sha })).filter((t) => /^v\d{4}\.\d{2}\.\d{2}-\d+$/.test(t.name));
      return {
        businesses,
        catalog: JSON.parse(catalogFile.text).features,
        tags,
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
    "POST /api/release": async () => {
      const main = await gh("GET", "/commits/main");
      const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date()).replace(/-/g, ".");
      const all = await gh("GET", "/tags?per_page=100");
      const existing = all.find((t) => t.commit.sha === main.sha && /^v\d{4}\./.test(t.name));
      if (existing) return { tag: existing.name, existing: true };
      const taken = all.map((t) => t.name).filter((t) => t.startsWith(`v${day}-`)).map((t) => Number(t.split("-").pop()));
      const tag = `v${day}-${taken.length ? Math.max(...taken) + 1 : 1}`;
      await gh("POST", "/git/refs", { ref: `refs/tags/${tag}`, sha: main.sha });
      return { tag };
    },
    "POST /api/run": async (body) => {
      const workflow = body.workflow === "publish" ? "fleet-publish.yml" : "fleet-test.yml";
      const inputs = body.workflow === "publish" ? { businesses: body.businesses, version: body.version } : { businesses: body.businesses || "affected", ref: body.ref || "main" };
      await gh("POST", `/actions/workflows/${workflow}/dispatches`, { ref: "main", inputs });
      return { ok: true };
    },
    "GET /api/runs": async () => {
      const runs = await gh("GET", "/actions/runs?per_page=10");
      return runs.workflow_runs
        .filter((r) => /^Fleet/.test(r.name))
        .map((r) => ({ id: r.id, name: r.name, status: r.status, conclusion: r.conclusion, created: r.created_at, url: r.html_url }));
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
