// The control page (fleet). Two ways it runs, same screens:
//   - PC kit: served by server.mjs, which puts window.FC_BOOT (its token + config data) in the page;
//     every action goes to that local server (keys kept with Windows DPAPI).
//   - Phone / any browser (GitHub Pages): no server. core.mjs runs right here and talks to GitHub,
//     and her keys sit in a PIN-locked box in this browser (web-store.mjs).
import { renderGuide } from "./guide.js";

const BOOT = window.FC_BOOT ?? null;
const LOCAL = Boolean(BOOT?.token);
const $ = (id) => document.getElementById(id);
const note = (text, bad) => { const n = $("note"); n.hidden = !text; n.textContent = text || ""; n.style.color = bad ? "var(--bad)" : ""; if (text) n.scrollIntoView({ block: "nearest", behavior: "smooth" }); };
let STATE = null;
let DATA = BOOT?.data ?? null;
let core = null;
let vault = null;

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
  if (tab === "updates") renderUpdates();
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
    $("sRepo").value = st.repo || "";
    if (!st.connected) { showTab("settings"); return; }
    STATE = await api("GET", "/api/overview");
    const v = STATE.vendor || {}; $("vName").value = v.name || ""; $("vWa").value = v.whatsapp || ""; $("vPhone").value = v.phone || ""; $("vEmail").value = v.email || "";
    renderBusinesses(); renderPrices(); renderNewForm();
  } catch (e) { note(e.message, true); }
}
function statusLine(b) {
  const s = b.status;
  if (!s) return "<span class='warn'>עדיין לא נבדק</span>";
  return s.ok ? `<span class="ok">✓ עבר</span> <span class="hint">${new Date(s.testedAt).toLocaleString("he-IL")}</span>` : `<span class="bad">✗ נכשל</span> <span class="hint"></span>`;
}
function renderBusinesses() {
  const box = $("bizList"); box.innerHTML = "";
  for (const b of STATE.businesses) {
    const el = document.createElement("div"); el.className = "biz"; el.dataset.biz = b.id;
    el.innerHTML = `<div class="row"><b style="flex:1"></b><span class="hint ltr"></span></div><div>${statusLine(b)}</div><div class="hint why"></div><div class="feats"></div><div class="row"><span class="health hint"></span></div><div class="row"><button class="g edit">עריכה ומפתחות</button><button class="g test">הרצת בדיקות</button></div>`;
    el.querySelector("b").textContent = `${b.tenant?.businessNameHe || b.id}`;
    el.querySelector(".ltr").textContent = `${b.id} · ${b.version || "לא פורסם"}`;
    if (b.status && !b.status.ok) el.querySelector(".why").textContent = b.status.why;
    el.querySelector(".feats").innerHTML = (b.features || []).map((f) => `<span class="pill">${(STATE.catalog.find((c) => c.id === f) || {}).name || f}</span>`).join("");
    el.querySelector(".edit").onclick = () => openEdit(b.id);
    el.querySelector(".test").onclick = () => runTests([b.id]);
    const siteUrl = b.siteUrl || STATE.accounts?.businesses?.[b.id]?.site;
    if (siteUrl) api("GET", "/api/health?url=" + encodeURIComponent(siteUrl)).then((h) => { el.querySelector(".health").innerHTML = h.ok ? "<span class='ok'>● האתר באוויר</span>" : `<span class='bad'>● האתר לא עונה (${h.status})</span>`; }).catch(() => {});
    box.appendChild(el);
  }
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
  const where = LOCAL ? "במחשב הזה" : "במכשיר הזה";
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
    note("נשמר. כדי שיגיע לאתר: עדכונים ← הרצת בדיקות ← פרסום."); await load();
  } catch (e) { note(e.message, true); }
};
$("eSaveKeys").onclick = async () => {
  try { const r = await api("POST", "/api/keys", { id: EDIT.id, keys: collectKeys($("eKeyFields")), replaceAll: $("eReplaceAll").checked }); note("המפתחות נשמרו: " + r.keys.join(", ")); await load(); openEdit(EDIT.id); } catch (e) { note(e.message, true); }
};

// ── עדכונים ────────────────────────────────────────────────────────────────────────────────────
async function renderUpdates() {
  if (!STATE) return;
  $("uMain").textContent = `הקוד הנוכחי: ${STATE.main.message} (${new Date(STATE.main.date).toLocaleDateString("he-IL")})`;
  $("uVersion").innerHTML = STATE.tags.map((t) => `<option value="${t.name}">${t.name}</option>`).join("") || "<option value=''>אין עדיין גרסה</option>";
  await fillUpdateRows();
  const runs = await api("GET", "/api/runs").catch(() => []);
  $("uRuns").innerHTML = runs.map((r) => `${r.name} · ${r.status === "completed" ? (r.conclusion === "success" ? "<span class='ok'>✓</span>" : "<span class='bad'>✗</span>") : "⏳"} · ${new Date(r.created).toLocaleString("he-IL")} · <a href="${r.url}" target="_blank" rel="noopener">פרטים</a>`).join("<br>") || "—";
}
async function fillUpdateRows() {
  const version = $("uVersion").value; const tag = STATE.tags.find((t) => t.name === version);
  const rows = $("uRows"); rows.innerHTML = "";
  for (const b of STATE.businesses) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td><input type="checkbox" data-pick="${b.id}"></td><td></td><td class="ltr">${b.version || "—"}</td><td class="imp hint">…</td><td>${statusLine(b)}</td>`;
    tr.children[1].textContent = b.tenant?.businessNameHe || b.id;
    rows.appendChild(tr);
    if (!tag) { tr.querySelector(".imp").textContent = "—"; continue; }
    if (!b.version) { tr.querySelector(".imp").textContent = "חדש — כל הגרסה"; continue; }
    api("POST", "/api/impact", { from: b.version, to: tag.name, granted: b.features, catalog: STATE.catalog })
      .then((r) => { tr.querySelector(".imp").innerHTML = r.affected ? `<span class="warn">נוגע: ${r.why.join(", ")}</span>` : "לא נוגע"; if (r.affected) tr.querySelector("input").checked = true; })
      .catch((e) => (tr.querySelector(".imp").textContent = e.message));
  }
}
$("uVersion").onchange = fillUpdateRows;
$("uRelease").onclick = async () => { try { const r = await api("POST", "/api/release"); note(r.existing ? `הקוד הנוכחי כבר בגרסה ${r.tag}` : `נוצרה גרסה ${r.tag}`); await load(); renderUpdates(); } catch (e) { note(e.message, true); } };
const picked = () => [...document.querySelectorAll("[data-pick]:checked")].map((i) => i.dataset.pick);
async function runTests(ids) {
  try { await api("POST", "/api/run", { workflow: "test", businesses: ids.join(","), ref: $("uVersion").value || "main" }); note(`הבדיקות התחילו (${ids.join(", ")}). זה לוקח כ־10 דקות; התוצאות יופיעו כאן ובמייל מ־GitHub אם משהו נכשל.`); } catch (e) { note(e.message, true); }
}
$("uTest").onclick = () => { const ids = picked(); if (!ids.length) return note("לא נבחרו עסקים", true); runTests(ids); };
$("uPublish").onclick = async () => {
  const ids = picked(); const version = $("uVersion").value;
  if (!ids.length || !version) return note("בוחרים עסקים וגרסה", true);
  const failing = ids.filter((id) => { const s = STATE.businesses.find((b) => b.id === id).status; return !s || !s.ok || s.sha !== (STATE.tags.find((t) => t.name === version) || {}).sha; });
  if (failing.length) return note(`לא עברו בדיקה על הגרסה הזו: ${failing.join(", ")} — מריצים בדיקות קודם.`, true);
  if (!confirm(`לפרסם את ${version} ל: ${ids.join(", ")}?`)) return;
  try { await api("POST", "/api/run", { workflow: "publish", businesses: ids.join(","), version }); note("הפרסום התחיל. אפשר לעקוב ב״הרצות אחרונות״."); } catch (e) { note(e.message, true); }
};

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
    note(`העסק ${he || id} נוצר. סיסמת האדמין: ${keys.ADMIN_PASSWORD} — לשמור! עכשיו: עדכונים ← הרצת בדיקות ← פרסום. האתר יעלה ב־${site}`);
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
$("sConnect").onclick = async () => { try { await api("POST", "/api/connect", { repo: $("sRepo").value, token: $("sToken").value }); $("sToken").value = ""; note("מחובר ✓"); await load(); showTab("biz"); } catch (e) { note(e.message, true); } };
$("vSave").onclick = async () => { try { await api("PUT", "/api/vendor", { vendor: { name: $("vName").value.trim(), whatsapp: $("vWa").value.trim(), phone: $("vPhone").value.trim(), email: $("vEmail").value.trim() } }); note("נשמר."); } catch (e) { note(e.message, true); } };
$("sWhere").textContent = LOCAL
  ? "הוא נשמר מוצפן, ורק המשתמש שלך ב־Windows יכול לקרוא אותו."
  : "הוא נשמר מוצפן במכשיר הזה בלבד, נעול בקוד שלך. הוא לא נשלח לשום מקום חוץ מ־GitHub.";

// ── Start ──────────────────────────────────────────────────────────────────────────────────────
async function startApp() {
  document.body.classList.remove("locked");
  $("lock").hidden = true;
  await load();
  if (LOCAL) {
    const local = localStorage.getItem("fleet-new-draft");
    if (local && STATE) { const d = JSON.parse(local); if (d.fields && d.fields.nId) note(`יש טיוטה של עסק חדש (${d.title}) — בלשונית ״עסק חדש״ ← להמשיך.`); }
  }
}

if (LOCAL) {
  setInterval(() => api("POST", "/api/ping").catch(() => {}), 60000);
  startApp();
} else {
  // Phone / browser: the logic runs here; her keys sit behind her PIN.
  const [{ createCore }, { createVault }] = await Promise.all([import("./core.mjs"), import("./web-store.mjs")]);
  DATA = await fetch("config-data.json", { cache: "no-store" }).then((r) => r.json()).catch(() => ({}));
  vault = createVault();
  core = createCore({
    apiBase: document.querySelector('meta[name="fc-api"]')?.content || "https://api.github.com",
    headers: { "X-GitHub-Api-Version": "2022-11-28" },
    fetchInit: { cache: "no-store" },
    getAuth: () => vault.getAuth(),
    setAuth: (a) => vault.setAuth(a),
    keys: vault.keys,
    drafts: vault.drafts,
    async health(url) {
      try { await fetch(new URL("/terms", url), { mode: "no-cors", cache: "no-store" }); return { ok: true, status: "" }; }
      catch { return { ok: false, status: "לא עונה" }; }
    },
    sodium: loadSodium,
  });
  $("lockBtn").hidden = false;
  $("sDevice").hidden = false;
  $("lockBtn").onclick = () => { vault.lock(); location.reload(); };
  $("sWipe").onclick = () => { if (confirm("למחוק מהמכשיר הזה את מפתח ה־GitHub, מפתחות העסקים והטיוטות? ב־GitHub לא נמחק כלום.")) { vault.wipe(); location.reload(); } };
  // Locks itself after 10 minutes in the background.
  let hiddenAt = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) hiddenAt = Date.now();
    else if (hiddenAt && Date.now() - hiddenAt > 10 * 60_000 && vault.unlocked()) { vault.lock(); location.reload(); }
  });
  showLock();
}

function showLock() {
  document.body.classList.add("locked");
  $("lock").hidden = false;
  const creating = !vault.exists();
  $("lockTitle").textContent = creating ? "בחירת קוד לטלפון הזה" : "לוח הבקרה נעול";
  $("lockHint").textContent = creating
    ? "4 עד 6 ספרות. הקוד נועל את מפתח ה־GitHub ואת מפתחות העסקים שיישמרו כאן. אחרי 5 טעויות ברצף — הכול נמחק מהמכשיר (ב־GitHub לא נמחק כלום)."
    : `מקלידים את הקוד. נשארו ${vault.triesLeft()} ניסיונות.`;
  $("pin2").hidden = !creating;
  $("pinGo").textContent = creating ? "שמירת הקוד" : "פתיחה";
  $("pinForgot").hidden = creating;
  $("pin").value = ""; $("pin2").value = ""; $("lockMsg").textContent = "";
  setTimeout(() => $("pin").focus(), 50);
}
async function submitPin() {
  const pin = $("pin").value.trim();
  if (!vault.validPin(pin)) { $("lockMsg").textContent = "4 עד 6 ספרות"; return; }
  $("pinGo").disabled = true;
  try {
    if (!vault.exists()) {
      if (pin !== $("pin2").value.trim()) { $("lockMsg").textContent = "שני הקודים לא זהים"; return; }
      await vault.create(pin);
      await startApp();
      return;
    }
    $("lockMsg").textContent = "בודק…";
    const r = await vault.unlock(pin);
    if (r === true) return startApp();
    if (r === "wiped") { alert("5 טעויות ברצף — כל מה שהיה שמור בטלפון הזה נמחק. ב־GitHub לא נמחק כלום: בוחרים קוד חדש ומתחברים שוב."); return showLock(); }
    $("pin").value = "";
    $("lockMsg").textContent = `קוד שגוי. נשארו ${vault.triesLeft()} ניסיונות.`;
  } finally {
    $("pinGo").disabled = false;
  }
}
if (!LOCAL) {
  $("pinGo").onclick = submitPin;
  for (const id of ["pin", "pin2"]) $(id).addEventListener("keydown", (e) => { if (e.key === "Enter") submitPin(); });
  $("pinForgot").onclick = () => { if (confirm("למחוק את מה שבטלפון הזה ולהתחיל מחדש? ב־GitHub לא נמחק כלום — רק צריך להתחבר שוב עם מפתח GitHub.")) { vault.wipe(); showLock(); } };
}
