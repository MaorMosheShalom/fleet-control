// The control page (fleet). Two ways it runs, same screens:
//   - PC kit: served by server.mjs, which puts window.FC_BOOT (its token + config data) in the page;
//     every action goes to that local server.
//   - Phone / any browser (GitHub Pages): no server. core.mjs runs right here and talks to GitHub.
// Both use ONE locked copy of all keys shared by every device (vault-core.mjs): connected once
// anywhere, then only the password on each phone / PC, and each device remembers it (owner 2026-12-21).
import { renderGuide } from "./guide.js";

const BOOT = window.FC_BOOT ?? null;
const LOCAL = Boolean(BOOT?.token);
const $ = (id) => document.getElementById(id);
const note = (text, bad) => { const n = $("note"); n.hidden = !text; n.textContent = text || ""; n.style.color = bad ? "var(--bad)" : ""; if (text) n.scrollIntoView({ block: "nearest", behavior: "smooth" }); };

// ── Right to left everywhere (owner 2026-12-24) ────────────────────────────────────────────────
// The page is Hebrew, right to left. Every English run inside it (GitHub, Settings, a version, a
// key's name…) is set apart so it reads left to right by itself, and the Hebrew around it — and
// the "←" between steps — stays right to left. One pass over the page, again on every change, so
// messages from core.mjs / vault-core.mjs and the guide are covered too. Text is wrapped, never
// changed: copying still gives the plain text.
const LATIN_RUN = /\/?[A-Za-z](?:[\w.:/@+#&'’-]*[\w/])?(?: +[A-Za-z0-9](?:[\w.:/@+#&'’-]*[\w/])?)*/g;
const BIDI_SKIP = new Set(["SCRIPT", "STYLE", "CODE", "PRE", "TEXTAREA", "OPTION", "BDI", "TITLE"]);
function isolateLatin(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(t) {
      const p = t.parentElement;
      if (!p || BIDI_SKIP.has(p.tagName) || !/[A-Za-z]/.test(t.data)) return NodeFilter.FILTER_REJECT;
      if (p.closest('bdi, [dir="ltr"], .ltr, [data-raw]')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const t of nodes) {
    const parts = [];
    let last = 0;
    for (const m of t.data.matchAll(LATIN_RUN)) {
      if (m.index > last) parts.push(document.createTextNode(t.data.slice(last, m.index)));
      const b = document.createElement("bdi"); b.dir = "ltr"; b.textContent = m[0]; parts.push(b);
      last = m.index + m[0].length;
    }
    if (!parts.length) continue;
    if (last < t.data.length) parts.push(document.createTextNode(t.data.slice(last)));
    t.replaceWith(...parts);
  }
}
/** The same for plain text (confirm boxes): Unicode isolates around each English run. */
const isoText = (s) => String(s).replace(LATIN_RUN, (m) => `\u2066${m}\u2069`);
let bidiQueued = false;
new MutationObserver(() => {
  if (bidiQueued) return;
  bidiQueued = true;
  queueMicrotask(() => { bidiQueued = false; isolateLatin(document.body); });
}).observe(document.body, { childList: true, subtree: true, characterData: true });
isolateLatin(document.body);

let STATE = null;
let DATA = BOOT?.data ?? null;
let core = null;

// ── The two modes ──────────────────────────────────────────────────────────────────────────────
async function api(method, path, body) {
  if (!LOCAL) return core.call(method, path, body);
  const res = await fetch(path + (path.includes("?") ? "&" : "?") + "t=" + BOOT.token, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.status);
  return data;
}
let sodiumPromise = null;
function loadSodium() {
  const script = (src) => new Promise((resolve, reject) => { const s = document.createElement("script"); s.src = src; s.onload = resolve; s.onerror = () => reject(new Error("לא נטען: " + src)); document.head.appendChild(s); });
  sodiumPromise ??= (async () => {
    await script("sodium/libsodium.js");
    await script("sodium/libsodium-wrappers.js");
    await window.sodium.ready;
    return window.sodium;
  })();
  return sodiumPromise;
}

// ── Tabs ───────────────────────────────────────────────────────────────────────────────────────
function showTab(tab) {
  for (const x of document.querySelectorAll("#tabs button")) x.classList.toggle("on", x.dataset.tab === tab);
  for (const p of document.querySelectorAll("[data-panel]")) p.hidden = p.dataset.panel !== tab;
  if (tab === "updates") { renderUpdates(); pollActivity(); }
  if (tab === "new") renderDrafts();
  if (tab === "guide") renderGuide($("guide"), STATE, { local: LOCAL, showTab });
  window.scrollTo({ top: 0 });
}
for (const b of document.querySelectorAll("#tabs button")) b.addEventListener("click", () => showTab(b.dataset.tab));

// Features with dependencies (greyed until what they need is on).
function featureChooser(box, catalog, selected, onChange) {
  box.innerHTML = "";
  const untick = (id) => { selected.delete(id); for (const f of catalog) if ((f.requires || []).includes(id)) untick(f.id); };
  for (const f of catalog) {
    const need = (f.requires || []).filter((r) => !selected.has(r));
    const el = document.createElement("label"); el.className = "feat" + (need.length ? " locked" : ""); el.dataset.feature = f.id;
    const cb = document.createElement("input"); cb.type = "checkbox"; cb.checked = selected.has(f.id); cb.disabled = need.length > 0;
    cb.addEventListener("change", () => { if (cb.checked) selected.add(f.id); else untick(f.id); featureChooser(box, catalog, selected, onChange); onChange?.(); });
    const t = document.createElement("div");
    t.innerHTML = "<b></b><div class='hint'></div>";
    t.querySelector("b").textContent = f.name;
    t.querySelector(".hint").textContent = need.length ? "צריך קודם: " + need.map((r) => (catalog.find((x) => x.id === r) || {}).name || r).join(", ") : f.description || "";
    el.append(cb, t); box.appendChild(el);
  }
}

// Keys the owner sends (and the ones made here).
const OWNER_KEYS = [
  ["DATABASE_URL", "Neon — Connection string", true], ["NEON_API_KEY", "Neon — API key (לבדיקה על עותק של הנתונים)", false], ["NEON_PROJECT_ID", "Neon — Project ID", false],
  ["VERCEL_TOKEN", "Vercel — Token", true], ["GMAIL_USER", "Gmail של העסק", false], ["GMAIL_APP_PASSWORD", "Gmail — סיסמת אפליקציה", false],
  ["GEMINI_API_KEY", "Gemini (בינה מלאכותית)", false], ["BACKUP_PASSPHRASE", "סיסמת גיבוי (אם יש גיבוי)", false],
];
function keyFields(box) {
  box.innerHTML = "";
  for (const [k, label, req] of OWNER_KEYS) {
    const l = document.createElement("label"); l.className = "f";
    l.innerHTML = `<b></b><input class="ltr" type="password" autocomplete="off" autocapitalize="off" data-key="${k}">`;
    l.querySelector("b").textContent = label + (req ? " *" : "");
    box.appendChild(l);
  }
}
const collectKeys = (box) => Object.fromEntries([...box.querySelectorAll("input[data-key]")].map((i) => [i.dataset.key, i.value.trim()]).filter(([, v]) => v));
const rand = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, "0")).join("");
async function vapid() {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const b64u = (u) => btoa(String.fromCharCode(...u)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return { pub: b64u(raw), priv: (await crypto.subtle.exportKey("jwk", pair.privateKey)).d };
}

// ── עסקים ──────────────────────────────────────────────────────────────────────────────────────
async function load() {
  try {
    const st = await api("GET", "/api/state");
    $("conn").textContent = st.connected ? `מחובר ל־${st.repo} (${st.user})` : "לא מחובר — הגדרות";
    $("sConnInfo").innerHTML = st.connected ? `מחובר למאגר ${bdi(st.repo)} בתור ${bdi(st.user)}.` : "לא מחובר.";
    if (st.switched !== undefined) note(`הלוח עבר למאגר של האפליקציה (${st.repo})${st.switched ? ` במקום ${st.switched}` : ""} — עכשיו כל העסקים מופיעים.`);
    if (!st.connected) { showProblem(st.problem || "לא מחובר ל־GitHub — הגדרות ← החלפת מפתח GitHub."); return; }
    STATE = await api("GET", "/api/overview");
    const v = STATE.vendor || {}; $("vName").value = v.name || ""; $("vWa").value = v.whatsapp || ""; $("vPhone").value = v.phone || ""; $("vEmail").value = v.email || "";
    ACTIVITY = await api("GET", "/api/activity").catch(() => ACTIVITY);
    renderBusinesses(); renderPrices(); renderNewForm(); renderLive();
    if (!document.querySelector('[data-panel="updates"]').hidden) await renderUpdates();
    renderDone();
    clearTimeout(pollTimer); pollTimer = setTimeout(pollActivity, nextPollMs());
  } catch (e) { showProblem(explain(e.message)); }
}
// GitHub's answer in words she can act on (never an empty list without a reason).
function explain(msg) {
  const m = String(msg || "");
  if (/GitHub 401/.test(m)) return "מפתח ה־GitHub פג תוקף או בוטל — הגדרות ← החלפת מפתח GitHub (יוצרים מפתח חדש לפי ההוראות שם).";
  if (/GitHub 403/.test(m)) return "למפתח של GitHub חסרה הרשאה. ב־GitHub: המפתח ← Edit ← Permissions: Contents, Actions, Secrets — Read and write ← Update. (" + m + ")";
  if (/GitHub 404/.test(m)) return "המאגר לא נמצא או שהמפתח לא פותח אותו — הגדרות ← החלפת מפתח GitHub. (" + m + ")";
  return m;
}
function showProblem(text) {
  showTab("biz");
  const box = $("bizList"); box.innerHTML = "";
  const el = document.createElement("div"); el.className = "callout bad"; el.dataset.problem = "1"; el.textContent = text;
  box.appendChild(el);
}
function renderBusinesses() {
  const box = $("bizList"); box.innerHTML = "";
  for (const x of STATE.broken || []) {
    const el = document.createElement("div"); el.className = "biz callout bad"; el.dataset.biz = x.id;
    el.textContent = `${x.id}: קובץ ההגדרות של העסק לא נקרא (${x.why}). מבקשים מ־Claude לתקן אותו.`;
    box.appendChild(el);
  }
  // 12m: a stage Claude closed, waiting for "להפוך לגרסה" — seen from the businesses tab too.
  if (STATE.next) {
    const go = document.createElement("button"); go.className = "chip new"; go.dataset.stage = "1";
    go.textContent = "✨ יש שלב מוכן — להפוך לגרסה ←"; go.onclick = () => showTab("updates");
    box.appendChild(go);
  }
  for (const b of STATE.businesses) {
    const el = document.createElement("div"); el.className = "biz"; el.dataset.biz = b.id;
    el.innerHTML = `<div class="row"><b style="flex:1"></b><span class="hint ltr"></span></div><div class="row verline"></div><div class="feats"></div><div class="row"><span class="health hint"></span></div><div class="row"><button class="g edit">עריכה ומפתחות</button></div>`;
    el.querySelector("b").textContent = `${b.tenant?.businessNameHe || b.id}`;
    el.querySelector(".ltr").textContent = b.id;
    // Which version is on its site, and whether a newer one waits.
    const newest = STATE.tags[0];
    const vl = el.querySelector(".verline");
    vl.innerHTML = `<span>באתר: <b>${b.version ? bdi(b.version) : "עוד לא פורסם"}</b></span>`;
    const busy = newest && busyFor(b, newest.name);
    if (busy) vl.insertAdjacentHTML("beforeend", `<span class="chip new">⏳ ${busy.kind === "publish" ? "מתפרסם" : "בבדיקה"}</span>`);
    else if (newest && b.version === newest.name) vl.insertAdjacentHTML("beforeend", '<span class="chip ok">✓ הכי מעודכן</span>');
    else if (newest) {
      const go = document.createElement("button"); go.className = "g"; go.dataset.go = "versions";
      go.innerHTML = `יש גרסה חדשה: ${bdi(newest.name)} ←`; go.onclick = () => showTab("updates"); vl.appendChild(go);
    }
    const pub = STATE.published?.[b.id];
    // 12m: a refused re-publish of the version the site already runs isn't a failure of the site.
    if (pub && !pub.ok && b.version === pub.version) vl.insertAdjacentHTML("beforeend", `<div class="warn" data-republish style="flex-basis:100%;font-size:13px">ניסיון פרסום חוזר של ${bdi(pub.version)} נדחה — האתר על ${bdi(b.version)} ועובד.</div>`);
    else if (pub && !pub.ok) vl.insertAdjacentHTML("beforeend", `<div class="bad" style="flex-basis:100%;font-size:13px">הפרסום האחרון (${bdi(pub.version)}) נכשל: ${esc(pub.why)}</div>`);
    el.querySelector(".feats").innerHTML = (b.features || []).map((f) => `<span class="pill">${(STATE.catalog.find((c) => c.id === f) || {}).name || f}</span>`).join("");
    el.querySelector(".edit").onclick = () => openEdit(b.id);
    const siteUrl = b.siteUrl || STATE.accounts?.businesses?.[b.id]?.site;
    // 12i: the hourly watch (fleet-status:health.json) — a light, what's wrong, and the buttons.
    const watch = STATE.health?.businesses?.[b.id];
    if (watch) renderWatch(el, b, watch);
    else if (siteUrl) api("GET", "/api/health?url=" + encodeURIComponent(siteUrl)).then((h) => { el.querySelector(".health").innerHTML = h.ok ? "<span class='ok'>● האתר באוויר</span>" : `<span class='bad'>● האתר לא עונה (${h.status})</span>`; }).catch(() => {});
    if (b.version) el.appendChild(opsRow(b));
    box.appendChild(el);
  }
}
// ── תקינות (12i) ────────────────────────────────────────────────────────────────────────────────
const WHEN = (iso) => { try { return new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso)).replace(",", ""); } catch { return ""; } };
function renderWatch(el, b, w) {
  const cls = w.level === "ok" ? "ok" : w.level === "warn" ? "warn" : "bad";
  const word = w.level === "ok" ? "תקין" : w.level === "warn" ? "שים לב" : "תקלה";
  const box = el.querySelector(".health");
  box.innerHTML = `<span class="${cls}">● ${word}</span> <span>(בדיקה ${esc(WHEN(w.checkedAt))}${w.lastBackupAt ? ` · גיבוי אחרון ${esc(WHEN(w.lastBackupAt))}` : ""})</span>`;
  if (w.problems?.length) box.insertAdjacentHTML("beforeend", `<div class="${cls}" style="font-size:13px">${w.problems.map(esc).join("<br>")}</div>`);
}
function opsRow(b) {
  const row = document.createElement("div"); row.className = "row ops";
  const mk = (label, fn) => { const x = document.createElement("button"); x.className = "g"; x.textContent = label; x.onclick = fn; row.appendChild(x); };
  // 12j: control from above — a one-time link (3 minutes) opens the business's site, which asks once
  // more and does it. Monitoring needs no button: it connects itself (the fleet key).
  const site = b.siteUrl || STATE.accounts?.businesses?.[b.id]?.site || STATE.health?.businesses?.[b.id]?.site || "";
  const link = async (action, question) => {
    if (question && !confirm(question)) return;
    const tab = window.open("", "_blank"); // opened now: a tab opened after waiting is blocked on phones
    try {
      const { url } = await api("POST", "/api/fleet-link", { id: b.id, action, site });
      if (tab) tab.location.href = url; else location.href = url;
    } catch (e) { tab?.close(); note(e.message, true); }
  };
  mk("כניסה לניהול", () => link("enter"));
  mk("ניתוק כל המנהלים", () => link("logout_all", `לנתק את כל המנהלים של ${nameOf(b)}? כל אחד יצטרך להיכנס שוב עם סיסמה וקוד.`));
  mk("איפוס אימות דו־שלבי", () => link("reset_2fa", `לאפס את האימות הדו־שלבי של ${nameOf(b)}? (למשל טלפון שאבד) בכניסה הבאה המנהל יחבר אפליקציית אימות מחדש.`));
  mk("הפעלה מחדש", async () => {
    if (!confirm(`להפעיל מחדש את האתר של ${nameOf(b)}? אותה גרסה עולה מחדש בכמה דקות.`)) return;
    try { await api("POST", "/api/action", { id: b.id, action: "restart" }); note("ההפעלה מחדש התחילה (כמה דקות)."); pollActivity(); } catch (e) { note(e.message, true); }
  });
  mk("הרצת הפעולות האוטומטיות", async () => {
    try { await api("POST", "/api/action", { id: b.id, action: "run_jobs" }); note("הפעולות האוטומטיות רצות עכשיו."); pollActivity(); } catch (e) { note(e.message, true); }
  });
  if ((b.features || []).includes("backup")) mk("שחזור מגיבוי", () => openRestore(b, row));
  return row;
}
async function openRestore(b, row) {
  const old = row.parentElement.querySelector(".restore"); if (old) { old.remove(); return; }
  const box = document.createElement("div"); box.className = "restore callout"; box.textContent = "טוען גיבויים...";
  row.after(box);
  try {
    const { backups } = await api("GET", "/api/backups?id=" + b.id);
    if (!backups.length) { box.textContent = "אין גיבויים זמינים."; return; }
    const kind = { hourly: "שעתי", nightly: "לילי", full: "שבועי מלא" };
    box.innerHTML = `<p>לאיזה זמן להחזיר את הנתונים של ${esc(nameOf(b))}? (התמונות לא משתנות)</p><div class="row"><select class="pick"></select><button class="b go">שחזור</button></div><p class="hint">לפני השחזור נשמר עותק של המצב הנוכחי (ענף ״before-restore״ ב־Neon), כך שגם שחזור אפשר לבטל.</p>`;
    const sel = box.querySelector(".pick");
    for (const x of backups) { const o = document.createElement("option"); o.value = x.artifact; o.textContent = `${WHEN(x.at)} · ${kind[x.kind] || x.kind}`; sel.appendChild(o); }
    box.querySelector(".go").onclick = async () => {
      const label = sel.selectedOptions[0]?.textContent || "";
      if (!confirm(`להחזיר את כל הנתונים של ${nameOf(b)} ל־${label}?\nכל מה שהשתנה אחרי הזמן הזה (תורים, לקוחות, תשלומים) יחזור למצב של אז.`)) return;
      if (!confirm("בטוח? זו פעולה גדולה. (העותק של המצב הנוכחי נשמר לפני השחזור.)")) return;
      try { await api("POST", "/api/restore", { id: b.id, artifact: sel.value }); box.remove(); note("השחזור התחיל. התוצאה תופיע בפעילות."); pollActivity(); } catch (e) { note(e.message, true); }
    };
  } catch (e) { box.textContent = e.message; }
}
let EDIT = null;
async function openEdit(id) {
  const b = STATE.businesses.find((x) => x.id === id); EDIT = JSON.parse(JSON.stringify(b)); delete EDIT.status; delete EDIT.hasKeys; delete EDIT.hasSecret;
  $("edit").hidden = false; $("editTitle").textContent = `עריכה: ${b.tenant?.businessNameHe || id}`;
  $("eName").value = b.tenant?.businessNameHe || ""; $("eUrl").value = b.siteUrl || "";
  const sel = new Set(b.features || []); EDIT._sel = sel;
  featureChooser($("eFeats"), STATE.catalog, sel);
  $("ePrices").innerHTML = "";
  for (const f of STATE.catalog) { const l = document.createElement("label"); l.className = "f"; l.innerHTML = `<b></b><input type="number" min="0" inputmode="numeric" data-price="${f.id}">`; l.querySelector("b").textContent = f.name; l.querySelector("input").value = (b.prices || {})[f.id] ?? ""; $("ePrices").appendChild(l); }
  keyFields($("eKeyFields"));
  const k = await api("GET", "/api/keys?id=" + id).catch(() => ({ keys: [] }));
  const where = "בלוח";
  $("eKeys").textContent = k.keys.length
    ? `שמורים ${where}: ${k.keys.join(", ")} (ממלאים רק מה שרוצים להחליף)`
    : b.hasSecret ? `יש לעסק מפתחות ב־GitHub, אבל הם לא שמורים ${where}.` : "אין עדיין מפתחות לעסק הזה.";
  $("eReplaceWrap").hidden = !(k.keys.length === 0 && b.hasSecret);
  $("eReplaceAll").checked = false;
  $("eShots").innerHTML = "";
  for (const name of ["home-phone.png", "home-desktop.png", "booking-phone.png", "admin-calendar.png", "admin-features.png", "account-phone.png"]) {
    api("GET", `/api/screenshot?id=${id}&name=${name}`).then((r) => { if (r.data) { const img = document.createElement("img"); img.src = r.data; img.alt = name; img.loading = "lazy"; $("eShots").appendChild(img); } }).catch(() => {});
  }
  $("edit").scrollIntoView({ behavior: "smooth" });
}
$("eClose").onclick = () => ($("edit").hidden = true);
$("eSave").onclick = async () => {
  try {
    EDIT.features = STATE.catalog.map((f) => f.id).filter((id) => EDIT._sel.has(id));
    const body = { ...EDIT }; delete body._sel;
    body.tenant = { ...body.tenant, businessNameHe: $("eName").value.trim() }; body.siteUrl = $("eUrl").value.trim() || undefined;
    body.prices = Object.fromEntries([...document.querySelectorAll("[data-price]")].filter((i) => i.value !== "").map((i) => [i.dataset.price, Number(i.value)]));
    await api("PUT", "/api/business", { business: body, message: `fleet: edit ${EDIT.id} (control app)` });
    note("נשמר. כדי שיגיע לאתר: גרסאות ← בדיקה ← פרסום (שינוי בהגדרות צריך בדיקה חדשה)."); await load();
  } catch (e) { note(e.message, true); }
};
$("eSaveKeys").onclick = async () => {
  try { const r = await api("POST", "/api/keys", { id: EDIT.id, keys: collectKeys($("eKeyFields")), replaceAll: $("eReplaceAll").checked }); note("המפתחות נשמרו: " + r.keys.join(", ")); await load(); openEdit(EDIT.id); } catch (e) { note(e.message, true); }
};

// ── גרסאות ─────────────────────────────────────────────────────────────────────────────────────
// Every version is tested on every business (owner 2026-12-21). Each version card shows each
// business: on its site now / passed ✓ (→ "פרסום") / failed ✗ (why) / testing ⏳ (live step).
let ACTIVITY = [];
const nameOf = (b) => b.tenant?.businessNameHe || b.id;
const esc = (t) => String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const bdi = (t) => `<bdi dir="ltr">${esc(t)}</bdi>`;
const STEP_HE = [
  [/^Set up job/, "מתכונן"], [/checkout/i, "מוריד את הקוד"], [/setup-node/i, "מכין את הסביבה"], [/npm ci/, "מתקין"],
  [/playwright/i, "מכין דפדפן לבדיקה"], [/^Temporary test database/, "מכין מסד נתונים לבדיקה"],
  [/^Migrate/, "מעדכן את מסד הנתונים ומכניס נתוני דוגמה"], [/^Build as the business/, "בונה את האתר של העסק"],
  [/^Feature matrix/, "בודק כל דף, קישור ותכונה"], [/^Her real data/, "בודק על עותק של הנתונים האמיתיים"],
  [/^Delete the test branch/, "מנקה"], [/^Status file|upload-artifact/i, "שומר תוצאות"],
  [/^Keep the fleet tools/, "מתכונן"], [/^Passed its tests/, "מוודא שהבדיקה עברה"], [/^Features newly granted/, "בודק תכונות חדשות"],
  [/^Her Vercel/, "מכין את Vercel של העסק"], [/^Deploy the release/, "מעלה את הגרסה לאתר"], [/^Record the version/, "רושם את הגרסה"],
  [/^Save the result/, "שומר את התוצאה"], [/^Complete job|^Post /, "מסיים"],
];
const stepHe = (name) => (STEP_HE.find(([re]) => re.test(name)) || [null, name || "מתחיל"])[1];
const running = () => ACTIVITY.filter((a) => a.status !== "completed");
const busyFor = (b, version) => {
  for (const a of running()) {
    if (a.version !== version || !(a.businesses.includes(b.id) || a.businesses.includes("all"))) continue;
    const job = a.jobs.find((j) => j.business === b.id);
    return { kind: a.kind, job };
  }
  if (PENDING && PENDING.version === version && (PENDING.businesses.includes(b.id) || PENDING.businesses.includes("all"))) return { kind: PENDING.kind, job: null, pending: true };
  return null;
};

// ── 12m: what this page started (owner 2027-01-01: "I clicked פרסום and I see no change") ──────
// Right after a press: "⏳ נשלח — מתחיל…" at once, a check every 3 s until GitHub shows the run
// (up to 90 s), then every 10 s while it runs; when it ends, a card says how it ended — it stays
// until closed (kept on this device, so a reload keeps it too).
let PENDING = null; // { kind, version, businesses, at, known: [run ids seen before the press] }
const WATCH_KEY = "fc.watch", DONE_KEY = "fc.done";
const readList = (k) => { try { return JSON.parse(localStorage.getItem(k) || "[]"); } catch { return []; } };
const writeList = (k, list) => { try { localStorage.setItem(k, JSON.stringify(list.slice(-10))); } catch {} };
function started(kind, version, businesses) {
  PENDING = { kind, version, businesses, at: Date.now(), known: ACTIVITY.map((a) => a.id) };
  renderLive(); renderBusinesses();
  if (!document.querySelector('[data-panel="updates"]').hidden) renderUpdates();
  clearTimeout(pollTimer); pollTimer = setTimeout(pollActivity, 3000);
}
function nextPollMs() {
  if (PENDING && Date.now() - PENDING.at < 90000) return 3000;
  if (running().length || readList(WATCH_KEY).length) return 10000;
  return 60000;
}
const whoOf = (ids) => (ids.includes("all") ? STATE.businesses.map((b) => b.id) : ids);
function resultLines(w) {
  const lines = [];
  for (const id of whoOf(w.businesses)) {
    const b = STATE.businesses.find((x) => x.id === id) || { id };
    if (w.kind === "publish") {
      const pub = STATE.published?.[id];
      const ok = (pub && pub.version === w.version && pub.ok) || (!pub && b.version === w.version);
      lines.push(ok
        ? { ok: true, text: `✓ ${nameOf(b)} עכשיו על ${w.version}` }
        : { ok: false, text: `✗ ${nameOf(b)}: לא פורסם${pub && pub.version === w.version && pub.why ? ` — ${pub.why}` : ""}. האתר נשאר על ${b.version || "הגרסה הקודמת"} ועובד.` });
    } else {
      const sha = STATE.tags.find((t) => t.name === w.version)?.sha;
      const r = sha ? STATE.results?.[sha]?.[id] : null;
      lines.push(r?.ok
        ? { ok: true, text: `✓ ${nameOf(b)}: ${w.version} עברה את הבדיקה — אפשר לפרסם` }
        : { ok: false, text: `✗ ${nameOf(b)}: ${r ? `הבדיקה של ${w.version} נכשלה${r.why ? ` — ${r.why}` : ""}` : `אין תוצאה לבדיקה של ${w.version}`}` });
    }
  }
  return lines;
}
function renderDone() {
  const box = $("runDone"); if (!box) return;
  box.innerHTML = "";
  for (const d of readList(DONE_KEY)) {
    const el = document.createElement("div");
    el.className = "callout " + (d.lines.every((l) => l.ok) ? "green" : "bad"); el.dataset.done = d.id;
    el.innerHTML = `<div class="row"><b style="flex:1"></b><button class="g" data-close>סגירה</button></div>`;
    el.querySelector("b").textContent = `${d.kind === "publish" ? "הפרסום" : "הבדיקה"} של ${d.version} הסתיים${d.kind === "publish" ? "" : "ה"}`;
    for (const l of d.lines) { const x = document.createElement("div"); x.className = l.ok ? "ok" : "bad"; x.textContent = l.text; el.appendChild(x); }
    el.querySelector("[data-close]").onclick = () => { writeList(DONE_KEY, readList(DONE_KEY).filter((x) => x.id !== d.id)); renderDone(); };
    box.appendChild(el);
  }
}
/** After each activity check: the press found its run; a watched run ended → its card. */
async function followRuns() {
  if (PENDING) {
    const a = ACTIVITY.find((x) => !PENDING.known.includes(x.id) && x.kind === PENDING.kind && (!PENDING.version || x.version === PENDING.version));
    if (a) { writeList(WATCH_KEY, [...readList(WATCH_KEY), { id: a.id, kind: PENDING.kind, version: PENDING.version, businesses: PENDING.businesses }]); PENDING = null; }
    else if (Date.now() - PENDING.at > 180000) PENDING = null;
  }
  const ended = [];
  const keep = [];
  for (const w of readList(WATCH_KEY)) {
    const a = ACTIVITY.find((x) => x.id === w.id);
    if (!a) continue; // fell off the list of recent runs
    (a.status === "completed" ? ended : keep).push(w);
  }
  writeList(WATCH_KEY, keep);
  if (!ended.length) return false;
  await load();
  writeList(DONE_KEY, [...readList(DONE_KEY), ...ended.map((w) => ({ ...w, lines: resultLines(w) }))]);
  renderDone();
  return true;
}
// The result of this version for this business, valid only on the settings file it has now.
function resultFor(b, tag) {
  const r = STATE.results?.[tag.sha]?.[b.id];
  if (!r) return null;
  const h = b.fileHash || {};
  const same = (r.businessFileNorm && r.businessFileNorm === h.norm) || (r.businessFile && r.businessFile === h.raw) || (!r.businessFileNorm && !r.businessFile);
  return { ...r, stale: !same };
}
function rowState(b, tag) {
  const busy = busyFor(b, tag.name);
  const r = resultFor(b, tag);
  const pub = STATE.published?.[b.id];
  const failedPublish = pub && pub.version === tag.name && !pub.ok ? pub.why : "";
  if (busy) return { key: "busy", busy, r, failedPublish };
  if (b.version === tag.name) return { key: "live", r };
  if (r && r.ok && !r.stale) return { key: "passed", r, failedPublish };
  if (r && r.ok && r.stale) return { key: "stale", r };
  if (r && !r.ok) return { key: "failed", r };
  return { key: "untested" };
}
function renderNotes(box, text) {
  box.innerHTML = "";
  let list = null;
  for (const line of String(text || "").split("\n")) {
    const t = line.trim();
    if (!t) { list = null; continue; }
    if (/^[-*•] /.test(t)) { if (!list) { list = document.createElement("ul"); box.appendChild(list); } const li = document.createElement("li"); li.textContent = t.slice(2); list.appendChild(li); continue; }
    list = null;
    const el = document.createElement(/^#{1,4} /.test(t) ? "h4" : "p");
    el.textContent = t.replace(/^#{1,4} /, "");
    box.appendChild(el);
  }
  if (!box.childNodes.length) box.innerHTML = "<p class='hint'>אין תיאור לגרסה הזו.</p>";
}
async function renderUpdates() {
  if (!STATE) return;
  $("uMain").textContent = `הקוד הנוכחי: ${STATE.main.message} (${new Date(STATE.main.date).toLocaleDateString("he-IL")})`;
  // A stage Claude closed, waiting for her "להפוך לגרסה".
  const later = sessionStorage.getItem("fc.later") === STATE.next;
  $("vNext").hidden = !STATE.next || later;
  if (STATE.next) renderNotes($("vNextNotes"), STATE.next);
  renderLive();
  const list = $("vList"); list.innerHTML = "";
  if (!STATE.tags.length) list.innerHTML = "<p class='hint'>אין עדיין גרסאות.</p>";
  STATE.tags.forEach((tag, i) => list.appendChild(versionCard(tag, i === 0)));
}
function versionCard(tag, newest) {
  const wrap = document.createElement(newest ? "div" : "details");
  wrap.className = "ver" + (newest ? " newest" : "");
  wrap.dataset.version = tag.name;
  const states = STATE.businesses.map((b) => ({ b, s: rowState(b, tag) }));
  const onIt = states.filter((x) => x.s.key === "live").map((x) => nameOf(x.b));
  const head = document.createElement(newest ? "div" : "summary");
  head.className = "ver-head";
  head.innerHTML = `<span class="name">${bdi(tag.name)}</span>${newest ? '<span class="chip new">החדשה ביותר</span>' : ""}<span class="hint">${tag.date ? new Date(tag.date).toLocaleDateString("he-IL") : ""}</span><span class="hint" style="flex:1">${onIt.length ? "באתר אצל: " + esc(onIt.join(", ")) : ""}</span>`;
  wrap.appendChild(head);
  const body = document.createElement("div"); body.className = "ver-body"; wrap.appendChild(body);
  const notes = document.createElement("div"); notes.className = "notes"; renderNotes(notes, tag.notes); body.appendChild(notes);
  // The verdict for this version over all businesses.
  const failed = states.filter((x) => x.s.key === "failed");
  const waiting = states.filter((x) => ["busy", "untested", "stale"].includes(x.s.key));
  const ready = states.filter((x) => x.s.key === "passed");
  const verdict = document.createElement("div");
  if (failed.length) { verdict.className = "verdict bad"; verdict.textContent = failed.length === 1
    ? `✗ העסק ${nameOf(failed[0].b)} לא עומד בגרסה הזו — לא מפרסמים לו עד שמתקנים (מבקשים מ־Claude: "תתקן את העסקים שנכשלו").`
    : `✗ העסקים ${failed.map((x) => nameOf(x.b)).join(", ")} לא עומדים בגרסה הזו — לא מפרסמים להם עד שמתקנים (מבקשים מ־Claude: "תתקן את העסקים שנכשלו").`; }
  else if (waiting.length) { verdict.className = "verdict wait"; verdict.textContent = states.some((x) => x.s.key === "busy") ? "⏳ הבדיקות רצות על העסקים…" : `עוד לא נבדקה על: ${waiting.map((x) => nameOf(x.b)).join(", ")}`; }
  else { verdict.className = "verdict ok"; verdict.textContent = ready.length ? `✓ הגרסה עברה על כל ${states.length} העסקים — אפשר לפרסם` : "✓ כל העסקים כבר על הגרסה הזו"; }
  body.appendChild(verdict);
  for (const { b, s } of states) body.appendChild(versionRow(b, tag, s));
  const actions = document.createElement("div"); actions.className = "row";
  const all = document.createElement("button"); all.className = "b"; all.textContent = `פרסום לכולם (${ready.length})`; all.dataset.publishAll = tag.name;
  all.disabled = !ready.length || failed.length > 0 || waiting.length > 0;
  all.title = all.disabled ? "נפתח כשכל העסקים עברו את הבדיקה של הגרסה הזו" : "";
  all.onclick = () => publish(tag, ready.map((x) => x.b));
  const again = document.createElement("button"); again.className = "g"; again.textContent = "בדיקה שוב לכל העסקים"; again.dataset.testAll = tag.name;
  again.onclick = () => runTests(["all"], tag.name);
  actions.append(all, again);
  body.appendChild(actions);
  return wrap;
}
function versionRow(b, tag, s) {
  const row = document.createElement("div"); row.className = "vrow"; row.dataset.row = b.id;
  const site = b.version ? `באתר: ${bdi(b.version)}` : "באתר: עוד לא פורסם";
  let state = ""; const act = [];
  if (s.key === "busy") {
    const j = s.busy.job;
    const what = s.busy.pending ? "נשלח — מתחיל" : s.busy.kind === "publish" ? "מתפרסם" : "בבדיקה";
    state = `<span class="warn">⏳ ${what}${j ? `: ${esc(stepHe(j.step))} (שלב ${j.stepNo} מתוך ${j.steps})` : "…"}</span>`;
    if (j && j.steps) state += `<div class="bar2"><i style="width:${Math.round((100 * j.stepNo) / j.steps)}%"></i></div>`;
  } else if (s.key === "live") state = '<span class="ok">✓ הגרסה הזו באתר עכשיו</span>';
  else if (s.key === "passed") { state = `<span class="ok">✓ עברה את הבדיקה</span> <span class="hint">${s.r.testedAt ? new Date(s.r.testedAt).toLocaleString("he-IL") : ""}</span>`; act.push(["b", "פרסום", () => publish(tag, [b]), "publish"]); }
  else if (s.key === "stale") { state = '<span class="warn">ההגדרות של העסק השתנו אחרי הבדיקה — צריך בדיקה חדשה</span>'; act.push(["g", "בדיקה", () => runTests([b.id], tag.name), "test"]); }
  else if (s.key === "failed") { state = '<span class="bad">✗ נכשלה בבדיקה</span>'; act.push(["g", "בדיקה שוב", () => runTests([b.id], tag.name), "test"]); }
  else { state = '<span class="hint">עוד לא נבדקה</span>'; act.push(["g", "בדיקה", () => runTests([b.id], tag.name), "test"]); }
  row.innerHTML = `<div class="who">${esc(nameOf(b))} <span class="hint">${site}</span></div><div class="state">${state}</div><div class="act"></div>`;
  for (const [cls, label, fn, kind] of act) { const x = document.createElement("button"); x.className = cls; x.textContent = label; x.dataset.act = kind; x.onclick = fn; row.querySelector(".act").appendChild(x); }
  const why = s.key === "failed" ? s.r.why : s.failedPublish ? "הפרסום הקודם נכשל: " + s.failedPublish : "";
  if (why) { const w = document.createElement("div"); w.className = "why"; w.textContent = why; row.appendChild(w); }
  // Screenshots of this business's latest test, when it was this version.
  if (b.status?.sha === tag.sha && s.key !== "busy") {
    const btn = document.createElement("button"); btn.className = "g"; btn.textContent = "צילומי מסך"; btn.dataset.act = "shots";
    btn.onclick = () => { btn.remove(); const box = document.createElement("div"); box.className = "shots"; row.appendChild(box); loadShots(b.id, box); };
    row.querySelector(".act").appendChild(btn);
  }
  return row;
}
function loadShots(id, box) {
  for (const name of ["home-phone.png", "home-desktop.png", "booking-phone.png", "admin-calendar.png", "admin-features.png", "account-phone.png"]) {
    api("GET", `/api/screenshot?id=${id}&name=${name}`).then((r) => { if (r.data) { const img = document.createElement("img"); img.src = r.data; img.alt = name; img.loading = "lazy"; box.appendChild(img); } }).catch(() => {});
  }
}
function renderLive() {
  const now = running();
  const badge = $("tabBadge");
  badge.hidden = !now.length && !PENDING; badge.textContent = now.length || PENDING ? "⏳" : "";
  $("vLive").hidden = !now.length && !PENDING;
  $("vLiveRows").innerHTML = "";
  if (PENDING) {
    const el = document.createElement("div"); el.className = "step"; el.dataset.pending = "1";
    const who = PENDING.businesses.includes("all") ? "כל העסקים" : PENDING.businesses.map((id) => nameOf(STATE.businesses.find((b) => b.id === id) || { id })).join(", ");
    const slow = Date.now() - PENDING.at > 90000;
    el.innerHTML = `<b>⏳ נשלח — מתחיל…</b> ${PENDING.kind === "publish" ? "פרסום" : "בדיקה"} של ${bdi(PENDING.version)} · ${esc(who)}` + (slow ? `<div class="hint">GitHub עוד לא הראה את ההרצה. זה קורה לפעמים — הדף ממשיך לבדוק.</div>` : "");
    $("vLiveRows").appendChild(el);
  }
  for (const a of now) {
    const who = a.businesses.includes("all") ? "כל העסקים" : a.businesses.map((id) => nameOf(STATE.businesses.find((b) => b.id === id) || { id })).join(", ");
    const el = document.createElement("div"); el.className = "step";
    const jobs = a.jobs.filter((j) => j.business);
    el.innerHTML = `<b>${a.kind === "publish" ? "פרסום" : "בדיקה"} של ${bdi(a.version)}</b> · ${esc(who)} <span class="hint">${a.status === "queued" ? "ממתין לתור" : "רץ"} מ־${new Date(a.created).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" })}</span>`
      + jobs.map((j) => `<div class="hint">${esc(nameOf(STATE.businesses.find((b) => b.id === j.business) || { id: j.business }))}: ${j.status === "completed" ? (j.conclusion === "success" ? "✓ סיים" : "✗ נעצר") : esc(stepHe(j.step)) + ` (שלב ${j.stepNo} מתוך ${j.steps})`}</div>`).join("");
    $("vLiveRows").appendChild(el);
  }
}
// Live: every 20 s while something runs (60 s otherwise); when a run ends, everything reloads.
let pollTimer = null;
async function pollActivity() {
  clearTimeout(pollTimer);
  if (!STATE) return;
  if (!document.hidden) {
    try {
      const before = running().map((a) => a.id).join(",");
      ACTIVITY = await api("GET", "/api/activity");
      const after = running().map((a) => a.id).join(",");
      const reloaded = await followRuns();
      if (!reloaded && before && before !== after) await load();
      else if (!reloaded) { renderLive(); renderBusinesses(); if (!document.querySelector('[data-panel="updates"]').hidden) await renderUpdates(); }
    } catch {}
  }
  clearTimeout(pollTimer);
  pollTimer = setTimeout(pollActivity, nextPollMs());
}
async function publish(tag, list) {
  if (!list.length) return;
  if (!confirm(isoText(`לפרסם את ${tag.name} ל: ${list.map(nameOf).join(", ")}?\nהאתר יתעדכן תוך כמה דקות. אם משהו נכשל — האתר נשאר על הגרסה הקודמת.`))) return;
  try {
    await api("POST", "/api/run", { workflow: "publish", businesses: list.map((b) => b.id).join(","), version: tag.name });
    note(`הפרסום של ${tag.name} נשלח. ההתקדמות מופיעה למעלה ("עכשיו רץ"), ובסוף — כרטיס עם התוצאה.`);
    started("publish", tag.name, list.map((b) => b.id));
  } catch (e) { note(e.message, true); }
}
async function runTests(ids, version) {
  const ref = version || STATE.tags[0]?.name || "main";
  try {
    await api("POST", "/api/run", { workflow: "test", businesses: ids.join(","), ref });
    note(`הבדיקה של ${ref} נשלחה (${ids.includes("all") ? "כל העסקים" : ids.map((id) => nameOf(STATE.businesses.find((b) => b.id === id) || { id })).join(", ")}). זה לוקח כ־10–15 דקות; ההתקדמות מופיעה בלשונית ״גרסאות״, ובסוף — כרטיס עם התוצאה.`);
    started("test", ref, ids);
  } catch (e) { note(e.message, true); }
}
async function makeVersion() {
  if (!confirm("ליצור גרסה מהקוד הנוכחי? הבדיקות על כל העסקים יתחילו לבד.")) return;
  try {
    const r = await api("POST", "/api/release", {});
    note(r.existing ? `הקוד הנוכחי כבר בגרסה ${r.tag}.` : `נוצרה גרסה ${r.tag}. הבדיקות על כל העסקים נשלחו (כ־10–15 דקות); בסוף — כרטיס עם התוצאה.`);
    await load();
    if (!r.existing) started("test", r.tag, ["all"]);
  } catch (e) { note(e.message, true); }
}
$("vMake").onclick = makeVersion;
$("uRelease").onclick = makeVersion;
$("vLater").onclick = () => { sessionStorage.setItem("fc.later", STATE.next || ""); $("vNext").hidden = true; };

// ── עסק חדש (with drafts) ──────────────────────────────────────────────────────────────────────
const NEW = { sel: new Set(["gallery", "reminders", "dark-mode", "tips"]) };
let newFormWired = false;
function renderNewForm() {
  $("nVertical").innerHTML = (DATA?.verticals || []).map((v) => `<option value="${v.id}">${v.labelHe}</option>`).join("");
  $("nTheme").innerHTML = (DATA?.themes || []).map((t) => `<option value="${t.id}">${t.labelHe}</option>`).join("");
  featureChooser($("nFeats"), STATE.catalog, NEW.sel, autosave);
  keyFields($("nKeys"));
  if (!newFormWired) {
    newFormWired = true;
    $("nKeys").addEventListener("input", autosave);
    for (const el of document.querySelectorAll('[data-panel="new"] input, [data-panel="new"] select')) el.addEventListener("input", autosave);
  }
}
function draftNow() {
  const fields = Object.fromEntries([...document.querySelectorAll('[data-panel="new"] [id^="n"]')].filter((e) => "value" in e && e.type !== "file").map((e) => [e.id, e.value]));
  return { title: $("nNameHe").value || $("nId").value || "טיוטה", fields, features: [...NEW.sel], keys: collectKeys($("nKeys")) };
}
let saveTimer = null;
function autosave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    const d = draftNow();
    // The browser's own copy never holds keys (the PC server's copy / the locked box do).
    if (LOCAL) localStorage.setItem("fleet-new-draft", JSON.stringify({ ...d, keys: {} }));
    try { await api("PUT", "/api/draft", { name: "new" + ($("nId").value || "draft"), draft: d }); $("nStatus").textContent = "נשמר ✓ " + new Date().toLocaleTimeString("he-IL"); } catch {}
  }, 800);
}
function applyDraft(d) {
  for (const [id, v] of Object.entries(d.fields || {})) if ($(id)) $(id).value = v;
  NEW.sel = new Set(d.features || []); featureChooser($("nFeats"), STATE.catalog, NEW.sel, autosave);
  for (const [k, v] of Object.entries(d.keys || {})) { const i = document.querySelector(`#nKeys input[data-key="${k}"]`); if (i) i.value = v; }
  note("הטיוטה נטענה — ממשיכים מאיפה שעצרת.");
}
async function renderDrafts() {
  const list = await api("GET", "/api/drafts").catch(() => []);
  $("nDrafts").innerHTML = list.length ? "<span class='hint'>להמשיך מאיפה שעצרת:</span>" : "";
  for (const d of list) { const b = document.createElement("button"); b.className = "g"; b.textContent = `${d.title} (${new Date(d.savedAt).toLocaleString("he-IL")})`; b.onclick = async () => applyDraft(await api("GET", "/api/draft?name=" + d.name)); $("nDrafts").appendChild(b); }
}
$("nDownload").onclick = () => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify(draftNow(), null, 2)], { type: "application/json" })); a.download = "business-draft.json"; a.click(); };
$("nLoad").onclick = () => $("nUpload").click();
$("nUpload").onchange = async (e) => { const f = e.target.files[0]; if (f) applyDraft(JSON.parse(await f.text())); };
$("nCreate").onclick = async () => {
  const id = $("nId").value.trim().toLowerCase();
  if (!/^[a-z][a-z0-9]{1,39}$/.test(id)) return note("מזהה: אותיות אנגליות קטנות וספרות, מתחיל באות", true);
  if (STATE.businesses.some((b) => b.id === id)) return note("כבר יש עסק עם המזהה הזה", true);
  const keys = collectKeys($("nKeys"));
  for (const [k, label, req] of OWNER_KEYS) if (req && !keys[k]) return note(`חסר: ${label}`, true);
  let db;
  try { db = new URL(keys.DATABASE_URL); } catch { return note("ה־Connection string של Neon לא נראה תקין (מתחיל ב־postgresql://)", true); }
  const en = $("nNameEn").value.trim() || id; const he = $("nNameHe").value.trim();
  const v = await vapid();
  const site = `https://studio-${id}.vercel.app`;
  const adminUsername = $("nAdmin").value.trim() || id + "-admin";
  Object.assign(keys, {
    ADMIN_PASSWORD: $("nPass").value || rand(8), ADMIN_SESSION_SECRET: rand(32), CUSTOMER_SESSION_SECRET: rand(32), CRON_SECRET: rand(24),
    CALENDAR_TOKEN_ENCRYPTION_KEY: rand(32), NEXT_PUBLIC_VAPID_PUBLIC_KEY: v.pub, VAPID_PRIVATE_KEY: v.priv, VAPID_SUBJECT: "mailto:" + ($("nEmail").value || "studio@example.com"),
    EXPECTED_DATABASE_NAME: decodeURIComponent(db.pathname.slice(1)), NEXT_PUBLIC_APP_URL: site,
  });
  const business = {
    id, siteUrl: site,
    tenant: { id, ownerGender: $("nGender").value, clientAudience: $("nAudience").value, vertical: $("nVertical").value, defaultTheme: $("nTheme").value,
      businessNameEn: en, appNameEn: id, appDisplayName: en, appShortName: en.slice(0, 18), adminAppName: "Admin " + en, adminShortName: (en.split(" ")[0] + " Admin").slice(0, 18),
      businessNameHe: he, ownerNameHe: $("nOwner").value.trim() || he, shortNameHe: he, cityHe: $("nCity").value.trim(),
      adminUsername, contactEmail: $("nEmail").value.trim(), socialHandle: "",
      seo: { keywordLine: he, description: he, servedCities: [], servedRegion: "", about: he }, logo: null },
    features: STATE.catalog.map((f) => f.id).filter((f) => NEW.sel.has(f)), prices: {}, version: null, vercel: { project: "studio-" + id }, starter: null,
  };
  try {
    $("nStatus").textContent = "יוצר…";
    await api("POST", "/api/keys", { id, keys });
    await api("PUT", "/api/business", { business, message: `fleet: new business ${id} (control app)` });
    // "Who has what" (the guide). Never a key or password here.
    await api("PUT", "/api/accounts", { id, entry: {
      gmail: keys.GMAIL_USER || $("nEmail").value.trim() || "",
      vercel: { project: "studio-" + id },
      neon: { database: decodeURIComponent(db.pathname.slice(1)), projectId: keys.NEON_PROJECT_ID || "" },
      createdAt: new Date().toISOString().slice(0, 10),
    } }).catch(() => {});
    note(`העסק ${he || id} נוצר. סיסמת האדמין: ${keys.ADMIN_PASSWORD} — לשמור! עכשיו: גרסאות ← "בדיקה" ליד העסק בגרסה החדשה ← "פרסום". האתר יעלה ב־${site}`);
    localStorage.removeItem("fleet-new-draft"); await load();
  } catch (e) { note(e.message, true); }
};

// ── מחירון ─────────────────────────────────────────────────────────────────────────────────────
function renderPrices() {
  $("pRows").innerHTML = "";
  for (const f of STATE.catalog) {
    const l = document.createElement("label"); l.className = "f";
    l.innerHTML = `<b></b><div class="row" style="flex-wrap:nowrap"><input type="number" min="0" inputmode="numeric" data-cprice="${f.id}" style="flex:1"><select data-conetime="${f.id}" style="width:auto"><option value="1">חד־פעמי</option><option value="0">לחודש</option></select></div>`;
    l.querySelector("b").textContent = f.name; l.querySelector("input").value = f.price ?? ""; l.querySelector("select").value = f.oneTime === false ? "0" : "1";
    $("pRows").appendChild(l);
  }
}
$("pSave").onclick = async () => {
  try {
    const file = await api("GET", "/api/overview"); // fresh
    const catalog = file.catalog.map((f) => ({ ...f, price: (() => { const v = document.querySelector(`[data-cprice="${f.id}"]`).value; return v === "" ? null : Number(v); })(), oneTime: document.querySelector(`[data-conetime="${f.id}"]`).value === "1" }));
    await api("PUT", "/api/catalog", { features: catalog });
    note("המחירון נשמר."); await load();
  } catch (e) { note(e.message, true); }
};

// ── הגדרות ─────────────────────────────────────────────────────────────────────────────────────
const HOW_TOKEN = `
  <li>github.com ← התמונה ← Settings ← Developer settings ← Personal access tokens ← <b>Fine-grained tokens</b> ← Generate new token.</li>
  <li>שם: "לוח בקרה". Expiration: שנה. Repository access: <b>Only select repositories</b> ← בוחרים <b>שני</b> מאגרים: המאגר של האפליקציה (זה עם הקוד של האתרים) <b>ו־fleet-control</b>.</li>
  <li>Permissions: <b>Contents</b>, <b>Actions</b>, <b>Secrets</b> — Read and write (Metadata — Read נבחר לבד) ← Generate token.</li>
  <li>מעתיקים את המפתח לכאן. הוא נשמר בעותק הנעול בסיסמה שלך, וכל מכשיר משתמש בו.</li>`;
for (const ol of document.querySelectorAll(".howToken")) ol.innerHTML = HOW_TOKEN;
$("sConnect").onclick = async () => {
  try {
    const r = await api("POST", "/api/connect", { repo: $("sRepo").value, token: $("sToken").value });
    $("sToken").value = ""; note(`המפתח החדש נשמר — מחובר ל־${r.repo}. כל המכשירים משתמשים בו מעכשיו.`); await load(); showTab("biz");
  } catch (e) { note(e.message, true); }
};
$("sPwGo").onclick = async () => {
  try {
    $("sPwGo").disabled = true; note("מחליף סיסמה…");
    await api("POST", "/api/vault/password", { password: $("sPw").value, password2: $("sPw2").value });
    $("sPw").value = ""; $("sPw2").value = ""; note("הסיסמה הוחלפה. כל מכשיר אחר יבקש את הסיסמה החדשה.");
  } catch (e) { note(e.message, true); } finally { $("sPwGo").disabled = false; }
};
const forget = async () => { await api("POST", "/api/vault/forget").catch(() => {}); location.reload(); };
$("sForget").onclick = forget;
$("lockBtn").onclick = forget;
$("mSave").onclick = async () => { try { await api("POST", "/api/fleet-mail", { user: $("mUser").value.trim(), pass: $("mPass").value, to: $("mTo").value.trim() }); $("mPass").value = ""; note("נשמר. ההתראות יישלחו מהכתובת הזו."); } catch (e) { note(e.message, true); } };
$("vSave").onclick = async () => { try { await api("PUT", "/api/vendor", { vendor: { name: $("vName").value.trim(), whatsapp: $("vWa").value.trim(), phone: $("vPhone").value.trim(), email: $("vEmail").value.trim() } }); note("נשמר."); } catch (e) { note(e.message, true); } };

// ── The board's own version (owner 2026-12-21: "every time I have changes, the other PC gets them
// too"). PC: the server compares itself with the phone page (version.json) and updates with one tap,
// then restarts on the same address. Phone: the page notices a newer version.json and offers a refresh.
let BOARD = null;
let boardTimer = null;
const showBoard = (v) => { $("sBoard").textContent = `גרסת הלוח: ${v.commit || v.current || v.version || "—"}${v.builtAt ? " · " + new Date(v.builtAt).toLocaleDateString("he-IL") : ""}`; };
function kitBanner(text, button, fn) {
  $("kitBanner").hidden = false; $("kitText").textContent = text;
  $("kitGo").hidden = !button; $("kitGo").textContent = button || ""; $("kitGo").onclick = fn;
}
async function checkBoard() {
  clearTimeout(boardTimer);
  try {
    if (LOCAL) {
      const v = await api("GET", "/api/kit");
      showBoard(v);
      if (v.available) kitBanner("יש עדכון ללוח הבקרה.", "לעדכן עכשיו", updateKit);
    } else {
      const v = await fetch(`version.json?t=${Date.now()}`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null));
      if (v && !BOARD) { BOARD = v; showBoard(v); }
      else if (v && v.version !== BOARD.version) kitBanner("יש עדכון ללוח הבקרה.", "לרענון", () => location.reload());
    }
  } catch {}
  boardTimer = setTimeout(checkBoard, 10 * 60_000);
}
async function updateKit() {
  kitBanner("מתעדכן… הלוח ייפתח מחדש לבד.", "", null);
  try {
    const r = await api("POST", "/api/kit/update");
    if (!r.ok) { $("kitBanner").hidden = true; note("העדכון לא הושלם — הלוח נשאר כמו שהיה. (" + r.why + ")", true); return; }
  } catch { /* the server is already restarting */ }
  sessionStorage.setItem("fc.updated", "1");
  await new Promise((res) => setTimeout(res, 1500));
  for (let i = 0; i < 60; i++) {
    try { await api("POST", "/api/ping"); location.reload(); return; } catch { await new Promise((res) => setTimeout(res, 1000)); }
  }
  note("הלוח לא חזר — סוגרים את החלון השחור ופותחים שוב את start.bat.", true);
}

// ── Start ──────────────────────────────────────────────────────────────────────────────────────
async function startApp() {
  document.body.classList.remove("locked");
  $("lock").hidden = true;
  $("lockBtn").hidden = false;
  await load();
  if (sessionStorage.getItem("fc.updated")) { sessionStorage.removeItem("fc.updated"); note("הלוח עודכן ✓"); }
  checkBoard();
  if (LOCAL) {
    const local = localStorage.getItem("fleet-new-draft");
    if (local && STATE) { const d = JSON.parse(local); if (d.fields && d.fields.nId) note(`יש טיוטה של עסק חדש (${d.title}) — בלשונית ״עסק חדש״ ← להמשיך.`); }
  }
}
// Drafts are written online every few seconds; when the page goes to the background, right away.
// Back on screen (a phone coming back to the board): is there a newer board?
document.addEventListener("visibilitychange", () => {
  if (document.hidden) api("POST", "/api/vault/flush").catch(() => {});
  else if (STATE && !LOCAL) checkBoard();
});

// The lock screen: "first" (connect once: GitHub key + a password), "reset" (forgot the password:
// connect again over the old copy), "locked" (only the password).
let LOCKMODE = "locked";
function showLock(v) {
  document.body.classList.add("locked");
  $("lock").hidden = false;
  LOCKMODE = v.state === "none" ? "first" : v.state === "reset" ? "reset" : "locked";
  const first = LOCKMODE !== "locked";
  $("lockTitle").textContent = LOCKMODE === "first" ? "חיבור ראשון — פעם אחת בלבד" : LOCKMODE === "reset" ? "סיסמה חדשה ללוח" : "לוח הבקרה נעול";
  $("lockHint").textContent = LOCKMODE === "first"
    ? "מדביקים את מפתח ה־GitHub ובוחרים סיסמה ללוח (לפחות 10 תווים: אותיות ומספרים, או כמה מילים). מעכשיו, בכל טלפון או מחשב — רק הסיסמה."
    : LOCKMODE === "reset"
      ? "אין דרך לשחזר סיסמה. אם יש מכשיר שעוד פתוח — עדיף שם: הגדרות ← שינוי סיסמה. אחרת: מפתח GitHub + סיסמה חדשה. מפתחות העסקים שהיו שמורים בלוח יימחקו ממנו (באתרים וב־GitHub הם נשארים), ואז בעדכון מפתחות לעסק מסמנים ״אלה כל המפתחות״."
      : "מקלידים את הסיסמה של הלוח — אותה סיסמה בכל טלפון ומחשב. המכשיר הזה יזכור אותה.";
  if (v.legacyToken && LOCKMODE === "first") $("lockHint").textContent += " מפתח ה־GitHub כבר שמור במחשב הזה — רק בוחרים סיסמה.";
  $("lockFirst").hidden = !first;
  $("lTokenWrap").hidden = Boolean(v.legacyToken) && LOCKMODE === "first";
  $("pw2").hidden = !first;
  $("pwStrength").hidden = !first;
  $("pw").autocomplete = first ? "new-password" : "current-password";
  $("pwGo").textContent = first ? "חיבור" : "פתיחה";
  $("pwForgot").hidden = LOCKMODE !== "locked";
  $("pw").value = ""; $("pw2").value = ""; $("lockMsg").textContent = ""; $("lockMsg").className = "hint";
  setTimeout(() => (first && !$("lTokenWrap").hidden ? $("lToken") : $("pw")).focus(), 50);
}
let strengthOf = null;
$("pw").addEventListener("input", () => {
  if ($("pwStrength").hidden || !strengthOf) return;
  const s = strengthOf($("pw").value);
  $("pwStrength").textContent = $("pw").value ? `חוזק: ${s.label}` : "";
  $("pwStrength").style.color = s.score === 0 ? "var(--bad)" : s.score === 1 ? "var(--warn)" : "var(--ok)";
});
async function submitLock() {
  const msg = (text, bad) => { $("lockMsg").textContent = text; $("lockMsg").className = bad ? "hint bad" : "hint"; };
  $("pwGo").disabled = true;
  try {
    if (LOCKMODE === "locked") {
      msg("פותח…");
      await api("POST", "/api/vault/unlock", { password: $("pw").value });
      return startApp();
    }
    msg("מתחבר… (כמה שניות)");
    const r = await api("POST", "/api/vault/create", { token: $("lToken").value, repo: $("lRepo").value, password: $("pw").value, password2: $("pw2").value, replace: LOCKMODE === "reset" });
    $("lToken").value = "";
    await startApp();
    note(`מחובר ל־${r.repo}. מעכשיו בכל טלפון או מחשב: פותחים את הלוח ומקלידים רק את הסיסמה.`);
  } catch (e) {
    msg(e.message, true);
    if (LOCKMODE === "locked") $("pw").value = "";
  } finally {
    $("pwGo").disabled = false;
  }
}
$("pwGo").onclick = submitLock;
for (const id of ["pw", "pw2", "lToken"]) $(id).addEventListener("keydown", (e) => { if (e.key === "Enter") submitLock(); });
$("pwForgot").onclick = () => showLock({ state: "reset" });

async function boot() {
  let v;
  try { v = await api("GET", "/api/vault"); } catch (e) {
    showLock({ state: "locked" });
    $("lockMsg").textContent = explain(e.message); $("lockMsg").className = "hint bad";
    return;
  }
  if (v.state === "open") return startApp();
  showLock(v);
}

if (LOCAL) {
  setInterval(() => api("POST", "/api/ping").catch(() => {}), 60000);
  strengthOf = (await import("./vault-core.mjs")).passwordStrength;
  boot();
} else {
  // Phone / browser: the logic runs here, against GitHub's API.
  const [{ createCore }, { createBrowserVault, legacyBrowser }, vc] = await Promise.all([import("./core.mjs"), import("./web-store.mjs"), import("./vault-core.mjs")]);
  strengthOf = vc.passwordStrength;
  DATA = await fetch("config-data.json", { cache: "no-store" }).then((r) => r.json()).catch(() => ({}));
  const apiBase = document.querySelector('meta[name="fc-api"]')?.content || "https://api.github.com";
  // Where the locked copy is: this page's own repo, read from its address (<owner>.github.io/<repo>/).
  const vault = createBrowserVault({ apiBase, repo: document.querySelector('meta[name="fc-vault"]')?.content || vc.vaultRepoFromAddress(location.href) });
  core = createCore({
    apiBase,
    headers: { "X-GitHub-Api-Version": "2022-11-28" },
    fetchInit: { cache: "no-store" },
    getAuth: () => vault.getAuth(),
    setAuth: (a) => vault.setAuth(a),
    keys: vault.keys,
    drafts: vault.drafts,
    vault,
    legacy: legacyBrowser,
    async health(url) {
      try { await fetch(new URL("/terms", url), { mode: "no-cors", cache: "no-store" }); return { ok: true, status: "" }; }
      catch { return { ok: false, status: "לא עונה" }; }
    },
    sodium: loadSodium,
  });
  boot();
}
