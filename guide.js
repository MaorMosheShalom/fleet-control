// The "מדריך" tab of the control page (fleet): the big picture, who has what (read live from the
// private repo: the business files + businesses/_accounts.json, never built into this file), a new
// business step by step, what to do when…, and what never to do. This file is public (GitHub Pages),
// so it holds no names, addresses or accounts of anyone.
const ltr = (s) => `<bdi dir="ltr">${esc(s)}</bdi>`;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function bigPicture(state) {
  const list = state?.businesses ?? [];
  const biz = list.slice(0, 6).map((b) => `
    <div class="node"><b>${esc(b.tenant?.businessNameHe || b.id)}</b>
      <div class="stack"><span class="chip">אתר · Vercel</span><span class="chip">נתונים · Neon</span><span class="chip">מייל · Gmail</span></div>
      <small class="hint" style="margin-top:6px">בחשבונות שלו. גרסה: ${esc(b.version || "עוד לא פורסם")}</small></div>`).join("");
  const more = list.length > 6 ? `<div class="node"><b>ועוד ${list.length - 6}</b></div>` : "";
  return `
  <section>
    <h2>התמונה הגדולה</h2>
    <div class="flow">
      <div class="node me"><b>אתה — המנהל של כל העסקים</b><small>מכאן, מהטלפון או מהמחשב</small></div>
      <div class="arrow">עורך עסקים, מחירים ותכונות</div>
      <div class="node hub"><b>GitHub — המאגר שלך</b><small>הקוד של כולם · ההגדרות של כל עסק · הבדיקות · המפתחות של כל עסק (מוצפנים)</small></div>
      <div class="arrow">רק כשלוחצים "פרסום", ורק אחרי שהבדיקה עברה</div>
      <div class="bizrow">${biz || `<div class="node hint">עוד אין עסקים</div>`}${more}</div>
    </div>
    <div class="callout green">כל עסק יושב על החשבונות <b>שלו</b>: האתר, הנתונים והמייל שייכים לו מהרגע הראשון. אתה מחזיק את הקוד ואת המפתחות שהוא נתן לך, ושום עדכון לא מגיע לאתר בלי שלחצת "פרסום".</div>
  </section>`;
}

function row(k, v, small) {
  return `<div><span class="k">${esc(k)}</span><span class="v">${v}${small ? `<small>${esc(small).replace(/→/g, "←")}</small>` : ""}</span></div>`;
}

function whoHasWhat(state) {
  if (!state) return `<section><h2>מי מחזיק מה</h2><p class="hint">מתחברים ל־GitHub (הגדרות) כדי לראות את החשבונות של כל עסק.</p></section>`;
  const acc = state.accounts ?? {};
  // "a → b" in the accounts file is a path: shown right to left ("a ← b"), each English part kept whole.
  const path = (v) => String(v ?? "").split(/\s*[→←]\s*/).map((p) => (/[\u0590-\u05FF]/.test(p) ? esc(p) : ltr(p))).join(" ← ");
  const you = (acc.you ?? []).map((a) => row(a.service, path(a.account), a.holds)).join("");
  const cards = state.businesses.map((b) => {
    const a = acc.businesses?.[b.id] ?? {};
    const t = b.tenant ?? {};
    // A path of accounts reads right to left, like the page: "צוות ← פרויקט", each English name kept whole.
    const vercel = [a.vercel?.team, a.vercel?.project].filter(Boolean).map(ltr).join(" ← ");
    const neon = [a.neon?.org && ltr(a.neon.org), a.neon?.project && ltr(a.neon.project), a.neon?.database && a.neon.database !== a.neon?.project ? `מסד ${ltr(a.neon.database)}` : ""].filter(Boolean).join(" ← ");
    const site = b.siteUrl || a.site || "";
    const keysOk = b.hasSecret ? `<span class="ok">✓ שמורים ב־GitHub</span>` : `<span class="bad">✗ אין עדיין</span>`;
    return `<div class="acct">
      <div class="acct-head"><span>${esc(t.businessNameHe || b.id)}</span><span class="hint ltr">${esc(b.id)}</span></div>
      ${row("האתר", site ? `<a href="${esc(site)}" target="_blank" rel="noopener" dir="ltr">${esc(site.replace(/^https:\/\//, ""))}</a>` : "עוד אין (נוצר בפרסום הראשון)", "הכניסה שלו: הכתובת + ‎/admin")}
      ${row("Gmail", a.gmail || t.contactEmail ? ltr(a.gmail || t.contactEmail) : "—", "שולח את המיילים ללקוחות שלו")}
      ${row("Vercel (האתר)", vercel || "—", a.vercel?.account ? `בחשבון ${a.vercel.account}` : "בחשבון שלו")}
      ${row("Neon (הנתונים)", neon || "—", a.neon?.youAreAdmin ? "אתה מנהל שם גם (כדי לקבל מפתח)" : "בחשבון שלו")}
      ${row("שם משתמש לאדמין", `<span class="ltr">${esc(t.adminUsername || "—")}</span>`, "הסיסמה לא נשמרת כאן")}
      ${row("המפתחות שלו", keysOk, `BIZ_${b.id.toUpperCase()} — רק הבדיקות והפרסום קוראים אותם`)}
      ${row("גרסה", b.version ? ltr(b.version) : "עוד לא פורסם", `${(b.features ?? []).length} תכונות`)}
      ${row("גישה לקוד", a.codeAccess ? "יש" : "אין", "רק אתה רואה ומשנה את הקוד")}
      ${a.connections ? row("החיבורים שלו", esc(a.connections).replace(/→/g, "←"), "שמורים במסד הנתונים שלו ונשארים בכל עדכון") : ""}
      ${a.notes ? row("הערה", esc(a.notes).replace(/→/g, "←")) : ""}
    </div>`;
  }).join("");
  return `
  <section>
    <h2>מי מחזיק מה</h2>
    <h3>החשבונות שלך (מנהל כל העסקים)</h3>
    ${you ? `<div class="acct">${you}</div>` : `<p class="hint">עוד לא נרשמו (businesses/_accounts.json).</p>`}
    <h3>כל עסק</h3>
    <div class="grid">${cards}</div>
  </section>`;
}

function newBusiness(opts) {
  const ownerGuide = opts.local ? null : new URL("OWNER-GUIDE.html", location.href).href;
  const share = ownerGuide
    ? `<div class="row" style="margin-top:6px"><a class="g" style="text-decoration:none;display:inline-flex;align-items:center;min-height:44px;padding:0 16px;border:1px solid var(--line);border-radius:999px" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent("המדריך לפתיחת החשבונות לאתר שלך: " + ownerGuide)}">שליחה בוואטסאפ</a><button class="g" data-copy="${esc(ownerGuide)}">העתקת הקישור</button></div>`
    : `<div class="hint">הקובץ OWNER-GUIDE.html נמצא בתיקיית לוח הבקרה (ובטלפון: מדריך ← כפתור שליחה).</div>`;
  const step = (title, body, time, phone = true) => `<li><div><b>${title}</b><div>${body}</div><div class="meta"><span class="chip">${time}</span>${phone ? `<span class="chip">אפשר מהטלפון</span>` : ""}</div></div></li>`;
  return `
  <section>
    <h2>עסק חדש — צעד אחר צעד</h2>
    <ol class="steps">
      ${step("שולחים לבעל העסק את המדריך", "הוא פותח לבד Gmail, Neon ו־Vercel (חינם), לפי המדריך עם התמונות." + share, "דקה")}
      ${step("הוא שולח לך את המפתחות", "בהודעה פרטית בלבד (לא בקבוצה). מה שצריך: Neon — Connection string, Neon — API key + Project ID, Vercel Token, Gmail + סיסמת אפליקציה.", "כ־15 דקות אצלו")}
      ${step("ממלאים \"עסק חדש\"", "שם, עיר, סוג העסק, צבעים, התכונות שקנה, והמפתחות. לוחצים \"יצירת העסק\" ו<b>שומרים את סיסמת האדמין</b> שמופיעה. אפשר לעצור באמצע — הכול נשמר כטיוטה.", "5 דקות")}
      ${step("מריצים בדיקה", "גרסאות ← בגרסה החדשה ביותר, ליד העסק ← \"בדיקה\". הבדיקה בונה את האתר שלו, עוברת על כל הדפים ומצלמת אותם. ההתקדמות מופיעה בלוח (\"עכשיו רץ\"), ואם משהו נכשל — רואים ✗ והסיבה.", "כ־10–15 דקות")}
      ${step("מסתכלים על צילומי המסך", "עסקים ← \"עריכה ומפתחות\" ← למטה: איך האתר שלו נראה בטלפון ובמחשב.", "דקה")}
      ${step("לוחצים \"פרסום\"", "כשמופיע ✓ ליד העסק ← \"פרסום\". בפעם הראשונה נוצר לו האתר ב־Vercel שלו, עם כל ההגדרות, לבד.", "כ־5 דקות")}
      ${step("שולחים לו את הכניסה", "כתובת האתר, הכתובת + ‎/admin, שם המשתמש והסיסמה. מעכשיו הוא מנהל את האתר שלו, ואתה — את הגרסאות והתכונות.", "דקה")}
    </ol>
  </section>`;
}

function whatIf() {
  const item = (q, a) => `<details><summary>${q}</summary><div>${a}</div></details>`;
  return `
  <section>
    <h2>מה עושים כש…</h2>
    ${item("בדיקה נכשלה", "בלשונית גרסאות, ליד העסק, מופיע ✗ והסיבה (וצילומי מסך). <b>האתר שלו לא נפגע</b> — הוא נשאר כמו שהיה עד שתלחץ פרסום. במחשב: פותחים את Claude בתיקיית הפרויקט וכותבים \"תקן את העסקים שנכשלו\". אחרי התיקון Claude מכין שלב חדש ← \"להפוך לגרסה\" ← הבדיקות רצות לבד ← פרסום.")}
    ${item("רוצים לתת לעסק תכונה", "עסקים ← עריכה ← מסמנים את התכונה (אפור = צריך קודם תכונה אחרת) ← שמירה. ואז גרסאות ← \"בדיקה\" ליד העסק ← כשיש ✓: \"פרסום\". אם התכונה חדשה יותר מהגרסה שבאתר שלו — מפרסמים לו את הגרסה החדשה ביותר.")}
    ${item("משנים מחיר", "מחירון ← שמירה. מחיר מיוחד לעסק אחד: עסקים ← עריכה ← \"מחיר מיוחד\". המחיר מופיע אצלו ב״התכונות שלי״ אחרי הפרסום הבא שלו.")}
    ${item("יש גרסה חדשה", "כש־Claude מסיים שלב, הוא שואל אותך אם להפוך אותו לגרסה, ובלשונית גרסאות מופיע \"שלב מוכן לגרסה\" עם מה חדש ← \"להפוך לגרסה\". הבדיקות על <b>כל</b> העסקים מתחילות לבד. כשכולם ✓ ← \"פרסום לכולם\". אם עסק אחד ✗ — \"פרסום לכולם\" נעול עד שמתקנים, כדי שאף עסק לא יקבל עדכון שהוא לא עומד בו.")}
    ${item("רוצים לחזור לגרסה הקודמת", "גרסאות ← פותחים את הגרסה הישנה ← \"פרסום\" ליד העסק (התוצאה של הבדיקה שלה נשמרת, אז בדרך כלל לא צריך לבדוק שוב). הנתונים שלו (תורים, לקוחות, הגדרות) נשארים.")}
    ${item("בעל עסק שכח את סיסמת האדמין", "אם הוא עוד מחובר: הגדרות ← אבטחה באתר שלו. אחרת: במחשב, Claude — \"איפוס סיסמת אדמין לעסק …\".")}
    ${item("עסק עוזב", "החשבונות כבר שלו. אם הוא רוצה את הקוד: במחשב, Claude — \"עותק עצמאי לעסק …\". אחר כך מוחקים את הקובץ שלו ואת BIZ_… ב־GitHub.")}
    ${item("טלפון או מחשב חדש", "פותחים את הלוח (בטלפון: הכתובת של הלוח; במחשב: start.bat) ומקלידים את הסיסמה של הלוח. זהו — כל העסקים, המפתחות והטיוטות כבר שם. המכשיר זוכר את הסיסמה עד ש״נעילה״.")}
    ${item("טלפון או מחשב אבד", "ממכשיר אחר: הגדרות ← שינוי סיסמה (המכשיר שאבד כבר לא ייפתח). ואז ב־github.com ← התמונה ← Settings ← Developer settings ← Fine-grained tokens: מוחקים את \"לוח בקרה\", יוצרים חדש באותה דרך, והגדרות ← החלפת מפתח GitHub. אם יש חשש — מחליפים גם את מפתחות העסקים.")}
    ${item("שכחתי את הסיסמה של הלוח", "אם יש מכשיר שעוד פתוח: הגדרות ← שינוי סיסמה. אם אין: במסך הנעילה ← \"שכחתי את הסיסמה\" ← מפתח GitHub + סיסמה חדשה. מפתחות העסקים שהיו שמורים בלוח יימחקו ממנו (באתרים וב־GitHub הם נשארים).")}
    ${item("מפתח GitHub פג תוקף (אחרי שנה)", "מופיעה הודעה שהמפתח פג. יוצרים מפתח חדש באותה דרך (הגדרות ← ההוראות) ← \"החלפת מפתח GitHub\". כל המכשירים מקבלים אותו לבד.")}
  </section>`;
}

function never() {
  return `
  <section>
    <h2>לעולם לא</h2>
    <div class="callout"><ul class="never" style="margin:0;padding-inline-start:20px">
      <li>מפתחות וסיסמאות — לא בקבוצת וואטסאפ, לא במייל פתוח ולא בצ׳אט עם בינה מלאכותית. רק כאן, בשדות המפתחות.</li>
      <li>לא מוחקים ולא משנים ידנית חשבונות של עסק (Vercel / Neon / Gmail) — זה האתר והנתונים שלו.</li>
      <li>לא מפרסמים בלי בדיקה שעברה (הלוח ממילא לא מאפשר).</li>
      <li>לא מוחקים את המאגר ב־GitHub ולא משנים בו קבצים ידנית — רק דרך הלוח או Claude.</li>
    </ul></div>
  </section>`;
}

function onPhone(opts) {
  if (opts.local) return "";
  return `
  <section>
    <h2>כמו אפליקציה בטלפון</h2>
    <p><b>iPhone:</b> Safari ← כפתור השיתוף ← "הוספה למסך הבית". <b>Android:</b> Chrome ← ⋮ ← "הוספה למסך הבית".</p>
    <p class="hint">הדף עצמו ציבורי וריק: אין בו שום עסק, שם או מפתח. המפתחות שמורים בעותק נעול שרק הסיסמה שלך פותחת — לכן הסיסמה ארוכה (לפחות 10 תווים), ולא נותנים אותה לאף אחד.</p>
  </section>`;
}

export function renderGuide(box, state, opts) {
  box.innerHTML = `
    <h2 style="font-size:20px;margin:0">מדריך — כל מה שצריך לדעת</h2>
    <p class="lead">מי מחזיק מה, איך פותחים עסק חדש, ומה עושים כשמשהו לא עובר.</p>
    ${bigPicture(state)}${whoHasWhat(state)}${newBusiness(opts)}${whatIf()}${never()}${onPhone(opts)}`;
  for (const b of box.querySelectorAll("[data-copy]")) b.onclick = async () => {
    try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = "הועתק ✓"; } catch { prompt("להעתקה:", b.dataset.copy); }
  };
}
