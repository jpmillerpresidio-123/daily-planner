// Daily Planner front end (vanilla JS). Data the user types lives in the
// local server's data/store.json; calendar, school and sports are read-only feeds.

const TABS = [
  ["today", "Today"], ["calendar", "Calendar"], ["school", "School"], ["sports", "Sports"],
  ["fitness", "Fitness"], ["money", "Money"],
];
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uid = () => Math.random().toString(36).slice(2, 10);
const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYmd = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const todayStr = () => ymd(new Date());
const dayDiff = (a, b) => Math.round((parseYmd(a) - parseYmd(b)) / 86_400_000);
const fmtTime = (iso) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const fmtDay = (s, opts = { weekday: "short", month: "short", day: "numeric" }) => parseYmd(s).toLocaleDateString([], opts);
const money = (n) => (n < 0 ? "-" : "") + "$" + Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const DEFAULTS = {
  todos: [], groceries: [], notes: [], workouts: [], money: [], rules: [],
  habits: [{ id: "water", name: "Drink water" }, { id: "sleep", name: "8 hours sleep" }, { id: "read", name: "Read 20 min" }, { id: "stretch", name: "Stretch" }],
  habitLog: {}, mood: {}, events: [], doneAssignments: {}, dayNotes: {}, showSchool: true,
};

const S = {
  tab: new URLSearchParams(location.search).has("synced") || new URLSearchParams(location.search).has("syncError") ? "school" : ["today", "calendar", "school", "sports", "fitness", "money"].includes(localGet("tab")) ? localGet("tab") : "today",
  cursor: (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; })(),
  calView: localGet("calView") || "month",
  selDay: null,
  data: structuredClone(DEFAULTS),
  events: new Map(), loaded: new Set(), calErrors: [],
  assignments: null, sports: null, status: null, weather: null, google: null,
  classFilter: "all", noteId: null, updatedAt: 0, schoolWeek: 0,
};
const monthOf = (d) => new Date(d.getFullYear(), d.getMonth(), 1);
const weekStartOf = (d) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); return addDays(x, -((x.getDay() + 6) % 7)); };
// Your school's Assignment Center, from the Blackbaud link you added.
const portalUrl = () => S.status?.schoolHost ? `https://${S.status.schoolHost}/app/student#studentmyday/assignment-center` : "https://www.blackbaud.com/";

// The feed has no turned-in status: anything whose due date has passed counts as
// turned in unless you uncheck it; anything upcoming counts as to-do until checked.
// Blackbaud's own status wins when we have it (synced from the Assignment Center):
// 1 completed / 2 graded = done. Otherwise your own check mark, then the date rule.
function isDone(a) {
  if (a.bbStatus === 1 || a.bbStatus === 2) return true;
  const v = S.data.doneAssignments[a.id];
  if (v !== undefined && v !== null) return Boolean(v);
  if (a.bbStatus === -1 || a.bbStatus === 0) return false;
  return a.due < todayStr();
}

function localGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function localSet(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } }

// ---------- persistence ----------
let saveTimer;
function save() {
  $("#sync").textContent = "Saving…";
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      await fetch("/api/store", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(S.data) });
      $("#sync").textContent = "Synced";
    } catch { $("#sync").textContent = "Offline"; }
  }, 350);
}
const api = (p) => fetch(p).then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.error || r.status); return j; });

// ---------- data loading ----------
function gridRange(month) {
  const start = addDays(month, -((month.getDay() + 6) % 7)); // Monday-first
  return { start, end: addDays(start, 42) };
}
function viewRange() {
  if (S.calView === "day") return { start: new Date(S.cursor), end: addDays(S.cursor, 1) };
  if (S.calView === "week") { const s = weekStartOf(S.cursor); return { start: s, end: addDays(s, 7) }; }
  return gridRange(monthOf(S.cursor));
}
async function loadRange({ start, end }) {
  const key = `${ymd(start)}|${ymd(end)}`;
  if (S.loaded.has(key)) return;
  try {
    const r = await api(`/api/calendar?from=${start.toISOString()}&to=${end.toISOString()}`);
    for (const e of r.events) S.events.set(`${e.title}|${e.start}`, e);
    S.calErrors = r.errors ?? [];
    S.loaded.add(key);
  } catch (e) { S.calErrors = [e.message]; }
}
async function loadTeam() { try { S.team = await api("/api/teamsnap"); } catch (e) { if (!S.team?.connected) S.team = { connected: false, events: [], error: e.message }; } }
async function loadWeather() { try { S.weather = await api("/api/weather"); } catch { /* keep the last reading */ } }
async function loadGoogle() { try { S.google = await api("/api/google"); } catch { S.google = null; } }
async function refreshAll() {
  S.events = new Map(); S.loaded = new Set();
  const [status] = await Promise.all([
    api("/api/status").catch(() => S.status), loadAssignments(), loadSports(), loadTeam(), loadWeather(), loadGoogle(),
    loadRange(viewRange()), loadRange({ start: weekStartOf(new Date()), end: addDays(weekStartOf(new Date()), 7) }),
  ]);
  S.status = status;
  S.updatedAt = Date.now();
}
async function loadAssignments() {
  try { S.assignments = await api("/api/assignments"); } catch (e) { if (!S.assignments?.assignments?.length) S.assignments = { connected: true, assignments: [], error: e.message }; }
}
async function loadSports() {
  try { S.sports = await api("/api/sports"); } catch (e) { S.sports = { teams: [], error: e.message }; }
}

// Everything on a given day, from all sources.
function itemsByDay() {
  const map = {};
  const put = (day, item) => (map[day] ??= []).push(item);
  for (const e of S.events.values()) {
    if (e.allDay) {
      if ((e.kind === "class" || e.kind === "daylabel") && !S.data.showSchool) continue;
      for (let d = parseYmd(e.start); ymd(d) < e.end; d = addDays(d, 1)) put(ymd(d), { kind: e.kind === "daylabel" ? "daylabel" : "cal", title: e.title, allDay: true, color: e.color, src: e });
    } else {
      if (e.kind === "class" && !S.data.showSchool) continue;
      const s = new Date(e.start), last = ymd(new Date(Math.max(+s, new Date(e.end) - 1)));
      let d = new Date(s.getFullYear(), s.getMonth(), s.getDate());
      for (let i = 0; i < 31 && ymd(d) <= last; i++, d = addDays(d, 1)) put(ymd(d), { kind: e.kind === "class" ? "class" : "cal", title: e.title, time: i === 0 ? e.start : null, allDay: i > 0, color: e.color, src: e });
    }
  }
  for (const e of S.data.events) put(e.date, { kind: "mine", title: e.title, time: e.time ? `${e.date}T${e.time}` : null, id: e.id });
  if (S.data.showSchool) for (const a of S.assignments?.assignments ?? []) put(a.due, { kind: a.kind, title: `${a.cls.replace(/ - [A-Z]$/, "")}: ${a.title}`, time: a.time, a });
  for (const k in map) map[k].sort((x, y) => (x.allDay ? -1 : 0) - (y.allDay ? -1 : 0) || String(x.time ?? "").localeCompare(String(y.time ?? "")));
  return map;
}
const evClass = (it) => (it.kind === "cal" ? "" : it.kind === "mine" ? "mine" : it.kind === "homework" ? "hw" : it.kind);
const isClassItem = (i) => i.kind === "class" || i.kind === "daylabel";
const evStyle = (it) => (it.kind === "cal" ? `style="--evc:var(--c${it.color % 5})"` : "");

// ---------- shell ----------
function renderTabs() {
  $("#tabs").innerHTML = TABS.map(([id, label]) => `<button class="tab ${S.tab === id ? "on" : ""}" data-tab="${id}">${label}</button>`).join("");
}
function setTab(id) { S.tab = id; localSet("tab", id); renderTabs(); render(); window.scrollTo(0, 0); }
function render() {
  const v = $("#view");
  const fn = VIEWS[S.tab] || VIEWS.today;
  v.innerHTML = fn();
  AFTER[S.tab]?.();
}
function applyTheme() {
  const t = localGet("theme");
  if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme;
  const dark = t ? t === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  $("#themeBtn").textContent = dark ? "☾ Dark" : "☀︎ Light";
}

// ---------- views ----------
const VIEWS = {};
const AFTER = {};

function scheduleList(day) {
  const items = itemsByDay()[day] ?? [];
  const cal = items.filter((i) => i.kind === "cal" || i.kind === "mine" || i.kind === "class");
  if (!cal.length) return `<div class="empty">${googleOk() || S.status?.google ? "Nothing on the calendar today." : `Nothing yet. <button class="chip" data-open-settings style="margin-top:8px">Connect Google Calendar</button>`}</div>`;
  return `<div class="list">${cal.map((i) => `<div class="row"><span class="time">${i.allDay ? "All day" : i.time ? fmtTime(i.time) : "—"}</span><span class="dot" style="--evc:${itemColor(i)};margin-top:6px"></span><div class="grow"><div class="t">${esc(i.title)}</div>${i.src?.location ? `<div class="m">${esc(i.src.location)}</div>` : ""}</div></div>`).join("")}</div>`;
}
const googleOk = () => Boolean(S.status?.claudeGoogle?.ok);

const linkify = (s) => esc(s).replace(/https?:\/\/[^\s<>"')\]]+/g, (u) => `<a href="${u.replace(/[.,;:!?]+$/, "")}" target="_blank" rel="noopener">${u}</a>`);
const LINK_ICON = { "Google Doc": "📄", "Google Slides": "📊", "Google Sheet": "📈", "Google Form": "📝", "Google Drive": "📁", YouTube: "▶️", PDF: "📕" };

function assignmentRow(a, today, inDayGroup = false) {
  const done = isDone(a);
  const d = dayDiff(a.due, today);
  const when = d === 0 ? "Due today" : d === 1 ? "Due tomorrow" : `Due ${fmtDay(a.due)}`;
  const stillOpen = d < 0 && !done;
  return `<details class="row ${done ? "done" : ""}">
    <summary style="display:flex;gap:10px;align-items:flex-start;width:100%">
      <input type="checkbox" class="check" data-done="${esc(a.id)}" ${done ? "checked" : ""} title="${done ? "Turned in" : "Mark as turned in"}">
      <div class="grow"><div class="t">${esc(a.title)}</div><div class="m">${esc(a.cls.replace(/ - [A-Z]$/, ""))}${inDayGroup ? "" : ` · ${when}`}${a.time ? ` · ${fmtTime(a.time)}` : ""}${stillOpen ? ` · <span class="tag todo">still to do</span>` : ""}${a.links?.length ? ` · 🔗 ${a.links.length}` : ""}</div></div>
      ${done ? `<span class="turned-in">✓ Done</span>` : `<span class="tag ${a.kind}">${a.kind}</span>`}
    </summary>
    <div class="details">${a.details ? linkify(a.details) : `<span class="muted">No instructions from the teacher.</span>`}
      ${a.links?.length ? `<div class="links">${a.links.map((l) => `<a class="link" href="${esc(l.url)}" target="_blank" rel="noopener">${LINK_ICON[l.kind] ?? "🔗"} ${esc(l.kind)}</a>`).join("")}</div>` : ""}
      <div class="links"><a class="link ghost" href="${portalUrl()}" target="_blank" rel="noopener">Open in Blackbaud → files & turn-in</a></div>
    </div>
  </details>`;
}

function weekStats() {
  const ws = ymd(weekStartOf(new Date())), we = ymd(addDays(weekStartOf(new Date()), 7));
  const thisWeek = (S.assignments?.assignments ?? []).filter((a) => a.due >= ws && a.due < we);
  const left = thisWeek.filter((a) => !isDone(a));
  const map = itemsByDay();
  let meetings = 0, meetingsLeft = 0;
  const now = Date.now();
  for (let d = weekStartOf(new Date()); ymd(d) < we; d = addDays(d, 1)) {
    for (const i of map[ymd(d)] ?? []) {
      if ((i.kind === "cal" || i.kind === "mine") && !i.allDay && i.time) { meetings++; if (Date.parse(i.time) > now) meetingsLeft++; }
    }
  }
  return { thisWeek, left, meetings, meetingsLeft };
}

function updatedLabel() {
  if (!S.updatedAt) return "Loading…";
  const m = Math.round((Date.now() - S.updatedAt) / 60_000);
  return m < 1 ? "Updated just now" : `Updated ${m} min ago`;
}

VIEWS.today = () => {
  const now = new Date(), today = todayStr();
  const { thisWeek, left, meetings, meetingsLeft } = weekStats();
  const W = S.weather;
  const G = S.google;
  const unread = G?.unread;
  const mailNote = G?.error ? "Connect Gmail in Claude" : G?.running && unread == null ? "Checking Gmail…" : unread == null ? "Not connected yet" : "";
  const nextUp = left.filter((a) => a.due >= today).slice(0, 1)[0];
  const habitsDone = S.data.habitLog[today] ?? [];
  const team = S.sports?.teams?.[0];
  const next = team?.upcoming?.[0];
  const last = team?.recent?.[0];
  const nextTeam = S.team?.connected ? S.team.events.find((e) => Date.parse(e.allDay ? e.start + "T23:59:00" : e.end) >= Date.now()) : null;
  return `
  <section class="hero">
    <div class="hero-pills">
      ${W ? `<span class="pill"><span class="wx">${W.icon}</span><b>${W.temp}°</b><span class="muted">${esc(W.place)}</span></span>` : ""}
      <button class="pill" data-open-settings>${googleOk() ? `<span class="g">G</span> Google connected` : `<span class="g">G</span> <b>Connect Google</b>`}</button>
      <button class="pill" data-refresh title="Refresh everything now">↻ <span class="muted" id="updated">${updatedLabel()}</span></button>
    </div>
    <div class="eyebrow">${now.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}</div>
    <h1 class="hero-title">Hi${S.status?.name ? ` ${esc(S.status.name)}` : " there"}. Here's what needs you.</h1>
    <p class="hero-sub">Today first, then the rest of the week. Your calendar, school, sports and inbox in one calm place.${nextUp ? ` Next up: <b>${esc(nextUp.title)}</b> for ${esc(nextUp.cls.replace(/ - [A-Z]$/, ""))}, ${dayDiff(nextUp.due, today) === 0 ? "due today" : dayDiff(nextUp.due, today) === 1 ? "due tomorrow" : `due ${fmtDay(nextUp.due, { weekday: "long" })}`}.` : ""}</p>
    <button class="hero-btn" data-add-event="${today}">＋ New event</button>
    <div class="rainbow"><span></span><span></span><span></span><span></span></div>
    <div class="stats">
      <button class="stat-tile" data-open-settings-if-needed="${unread == null ? 1 : ""}" ${unread != null ? `onclick="window.open('https://mail.google.com/mail/u/0/#inbox','_blank')"` : ""}>
        <div class="num">${unread ?? "—"}</div><div class="lbl">Unread emails</div>${mailNote ? `<div class="hint">${mailNote}</div>` : ""}</button>
      <button class="stat-tile" data-tab="school">
        <div class="num">${S.assignments ? left.length : "—"}</div><div class="lbl">Assignments left this week</div><div class="hint">${S.assignments ? `${thisWeek.length - left.length} of ${thisWeek.length} turned in` : "Loading…"}</div></button>
      <button class="stat-tile" data-tab="calendar">
        <div class="num">${meetings}</div><div class="lbl">Meetings this week</div><div class="hint">${meetings || googleOk() || S.status?.google ? `${meetingsLeft} still to come${googleOk() ? "" : " · add Google for more"}` : "Connect Google to count them"}</div></button>
      <div class="stat-tile">
        <div class="num">${W ? `${W.temp}°` : "—"}</div><div class="lbl">${W ? esc(W.label) : "Weather"}</div><div class="hint">${W ? `H ${W.high}° · L ${W.low}°${W.rain != null ? ` · ${W.rain}% rain` : ""}` : "Loading…"}</div></div>
    </div>
  </section>
  <div class="grid g3">
    <div class="card"><h2>Today's schedule ${(itemsByDay()[today] ?? []).filter((i) => i.kind === "daylabel").map((i) => `<span class="count">${esc(i.title)}</span>`).join("")}</h2>${scheduleList(today)}</div>
    <div class="card"><h2>School this week <span class="count">${S.assignments?.connected ? `${left.length} left` : ""}</span></h2>
      ${!S.assignments ? `<div class="empty">Loading…</div>` : !S.assignments.connected ? `<div class="empty">Blackbaud isn't connected.</div>` : thisWeek.length ? `<div class="list">${thisWeek.map((a) => assignmentRow(a, today)).join("")}</div>` : `<div class="empty">Nothing due this week. 🎉</div>`}
    </div>
    <div class="card"><h2>To-do <span class="count">${S.data.todos.filter((t) => !t.done).length} left</span></h2>
      <div class="list">${S.data.todos.map((t) => `<div class="row ${t.done ? "done" : ""}"><input type="checkbox" class="check" data-todo="${t.id}" ${t.done ? "checked" : ""}><div class="grow t">${esc(t.text)}</div><button class="x" data-del-todo="${t.id}">×</button></div>`).join("") || `<div class="empty">Nothing on your list.</div>`}</div>
      <form class="add" data-form="todo"><input name="text" placeholder="Add a to-do…" autocomplete="off"><button class="btn">Add</button></form>
    </div>
    <div class="card"><h2>${team ? esc(team.name) : "Sports"}</h2>
      ${!S.sports ? `<div class="empty">Loading…</div>` : !team ? `<div class="empty">No teams set.</div>` : `
        ${last ? `<div class="m small muted">Last game</div><div class="game" style="border:0"><img src="${esc(last.opponentLogo ?? "")}" alt=""><span>${last.home ? "vs" : "@"} ${esc(last.opponent)}</span><span class="score ${last.won ? "w" : "l"}">${last.won ? "W" : "L"} ${esc(last.us)}–${esc(last.them)}</span></div>` : ""}
        ${next ? `<div class="m small muted" style="margin-top:8px">Next game</div><div class="game" style="border:0"><img src="${esc(next.opponentLogo ?? "")}" alt=""><span>${next.home ? "vs" : "@"} ${esc(next.opponent)}</span><span class="score small muted" style="font-weight:500">${new Date(next.when).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}</span></div>` : ""}
        ${nextTeam ? `<div class="m small muted" style="margin-top:10px">${esc(S.team.team)}</div>${teamEventRow(nextTeam)}` : `<div class="small muted" style="margin-top:10px">TeamSnap <span class="badge-off">not connected</span></div>`}`}
    </div>
    <div class="card"><h2>Note for today</h2>
      <textarea rows="7" data-daynote="${today}" placeholder="Anything on your mind…">${esc(S.data.dayNotes[today] ?? "")}</textarea>
    </div>
  </div>`;
};

// ----- calendar: month / week / day -----
const itemColor = (i) => (i.kind === "mine" ? "var(--c3)" : i.kind === "cal" ? `var(--c${(i.color ?? 0) % 5})` : isClassItem(i) ? "var(--class)" : `var(--${i.kind})`);

function calTitle() {
  const c = S.cursor;
  if (S.calView === "day") return c.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  if (S.calView === "week") {
    const s = weekStartOf(c), e = addDays(s, 6);
    const sameMonth = s.getMonth() === e.getMonth();
    return `${s.toLocaleDateString([], { month: "long", day: "numeric" })} – ${e.toLocaleDateString([], sameMonth ? { day: "numeric" } : { month: "short", day: "numeric" })}, ${e.getFullYear()}`;
  }
  return c.toLocaleDateString([], { month: "long", year: "numeric" });
}

function monthGrid(map, today) {
  const m = monthOf(S.cursor);
  const { start } = gridRange(m);
  const cells = [];
  for (let i = 0; i < 42; i++) {
    const d = addDays(start, i), k = ymd(d), items = (map[k] ?? []).filter((it) => it.kind !== "class");
    cells.push(`<button class="day ${d.getMonth() !== m.getMonth() ? "other" : ""} ${k === today ? "today" : ""} ${k === S.selDay ? "sel" : ""}" data-day="${k}">
      <span class="num">${d.getDate()}</span>
      ${items.slice(0, 3).map((it) => `<span class="ev ${evClass(it)}" ${evStyle(it)} title="${esc(it.title)}">${it.time && !it.allDay ? `${esc(fmtTime(it.time).replace(":00", "").replace(" ", "").toLowerCase())} ` : ""}${esc(it.title)}</span>`).join("")}
      ${items.length > 3 ? `<span class="more">+${items.length - 3} more</span>` : ""}
    </button>`);
  }
  return `<div class="panel">
    <div class="cal-head">${["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => `<div>${d}</div>`).join("")}</div>
    <div class="cal">${cells.join("")}</div>
  </div>`;
}

const HOUR_PX = 52;
function timeGrid(days, map, today) {
  // Hours shown: 7am–10pm, stretched to fit any earlier/later event.
  let h0 = 7, h1 = 22;
  const timed = days.map((d) => (map[ymd(d)] ?? []).filter((i) => i.time && !i.allDay));
  for (const list of timed) for (const i of list) {
    const s = new Date(i.time), e = new Date(i.src?.end ?? Date.parse(i.time) + 3600_000);
    h0 = Math.min(h0, s.getHours()); h1 = Math.max(h1, Math.min(24, e.getHours() + (e.getMinutes() ? 1 : 0)));
  }
  const cols = days.length;
  const allDayRow = days.map((d) => {
    const items = (map[ymd(d)] ?? []).filter((i) => !i.time || i.allDay);
    return `<div class="tg-allday">${items.map((i) => `<span class="ev ${evClass(i)}" ${evStyle(i)} title="${esc(i.title)}">${esc(i.title)}</span>`).join("")}</div>`;
  }).join("");
  const body = timed.map((list, ci) => {
    const d = days[ci];
    const base = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h0).getTime();
    // simple overlap lanes
    const evs = list.map((i) => { const s = Date.parse(i.time); const e = Math.max(s + 20 * 60_000, Date.parse(i.src?.end ?? s + 3600_000)); return { i, s, e }; }).sort((a, b) => a.s - b.s);
    const lanes = [];
    for (const ev of evs) { let l = lanes.findIndex((end) => end <= ev.s); if (l < 0) { l = lanes.length; lanes.push(0); } lanes[l] = ev.e; ev.lane = l; }
    for (const ev of evs) ev.n = Math.max(1, ...evs.filter((o) => o.s < ev.e && o.e > ev.s).map((o) => o.lane + 1));
    const nowLine = ymd(d) === today ? (() => { const top = ((Date.now() - base) / 3600_000) * HOUR_PX; return top > 0 && top < (h1 - h0) * HOUR_PX ? `<div class="now" style="top:${top}px"></div>` : ""; })() : "";
    return `<div class="tg-col ${ymd(d) === today ? "today" : ""}" data-day="${ymd(d)}" style="height:${(h1 - h0) * HOUR_PX}px">
      ${evs.map((ev) => `<div class="tg-ev" style="--evc:${itemColor(ev.i)};top:${((ev.s - base) / 3600_000) * HOUR_PX}px;height:${Math.max(22, ((ev.e - ev.s) / 3600_000) * HOUR_PX - 3)}px;left:calc(${(ev.lane / ev.n) * 100}% + 3px);width:calc(${100 / ev.n}% - 6px)" title="${esc(ev.i.title)}"><b>${esc(ev.i.title)}</b><span>${fmtTime(ev.i.time)}${ev.i.src?.end ? ` – ${fmtTime(ev.i.src.end)}` : ""}${ev.i.src?.location ? ` · ${esc(ev.i.src.location)}` : ""}</span></div>`).join("")}
      ${nowLine}
    </div>`;
  }).join("");
  const hours = Array.from({ length: h1 - h0 }, (_, k) => { const h = h0 + k; return `<div class="tg-hour" style="height:${HOUR_PX}px">${h === 0 ? "12 AM" : h < 12 ? `${h} AM` : h === 12 ? "12 PM" : `${h - 12} PM`}</div>`; }).join("");
  return `<div class="panel tg" style="--cols:${cols}">
    <div class="tg-head"><div></div>${days.map((d) => `<button class="tg-dayname ${ymd(d) === today ? "today" : ""}" data-goto-day="${ymd(d)}"><span>${d.toLocaleDateString([], { weekday: "short" })}</span><b>${d.getDate()}</b></button>`).join("")}</div>
    <div class="tg-head"><div class="tg-label">all day</div>${allDayRow}</div>
    <div class="tg-body" style="background-size:100% ${HOUR_PX}px"><div class="tg-hours">${hours}</div>${body}</div>
  </div>`;
}

VIEWS.calendar = () => {
  const today = todayStr();
  const map = itemsByDay();
  const m = monthOf(S.cursor);
  let grid, hlFrom, hlTo, hlName;
  if (S.calView === "week") {
    const s = weekStartOf(S.cursor);
    grid = timeGrid(Array.from({ length: 7 }, (_, i) => addDays(s, i)), map, today);
    hlFrom = ymd(s); hlTo = ymd(addDays(s, 7)); hlName = "This week's highlights";
  } else if (S.calView === "day") {
    grid = timeGrid([S.cursor], map, today);
    hlFrom = ymd(S.cursor); hlTo = ymd(addDays(S.cursor, 1)); hlName = "Today's highlights";
  } else {
    grid = monthGrid(map, today);
    hlFrom = ymd(m) > today ? ymd(m) : today; hlTo = ymd(monthOf(addDays(m, 32))); hlName = "This month's highlights";
  }
  const highlights = Object.entries(map).filter(([k]) => k >= hlFrom && k < hlTo).sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([k, items]) => items.filter((i) => i.kind === "test" || i.kind === "project" || i.kind === "mine" || i.allDay || (S.calView === "day" && i.kind !== "homework")).map((i) => ({ ...i, day: k }))).slice(0, 12);
  const views = [["month", "Month"], ["week", "Week"], ["day", "Day"]];
  return `
  <div class="page-head">
    <button class="round" data-step="-1" aria-label="Previous">‹</button>
    <h1>${calTitle()}</h1>
    <button class="round" data-step="1" aria-label="Next">›</button>
    <button class="chip" data-step="0">Today</button>
    <div class="seg" role="tablist">${views.map(([id, l]) => `<button class="${S.calView === id ? "on" : ""}" data-view="${id}">${l}</button>`).join("")}</div>
    <button class="plus" data-add-event="${S.calView === "day" ? ymd(S.cursor) : S.selDay || today}" title="Add event">+</button>
  </div>
  <div class="legend">
    <span><span class="dot" style="--evc:var(--c0)"></span> Google Calendar ${googleOk() || S.status?.google ? "" : `<button class="chip" data-open-settings style="padding:2px 8px;margin-left:4px">Connect</button>`}</span>
    <span><span class="dot" style="--evc:var(--c3)"></span> My events</span>
    <label class="toggle"><input type="checkbox" class="check" data-toggle-school ${S.data.showSchool ? "checked" : ""}> School: <span class="dot" style="--evc:var(--class)"></span> classes <span class="dot" style="--evc:var(--test)"></span> tests <span class="dot" style="--evc:var(--project)"></span> projects <span class="dot" style="--evc:var(--homework)"></span> homework</label>
    ${S.calErrors.length ? `<span class="err">${esc(S.calErrors[0])}</span>` : ""}
  </div>
  ${grid}
  <div class="card highlights"><h2>${hlName}</h2>
    ${highlights.length ? `<div class="hl">${highlights.map((h) => `<div class="item" style="--evc:${itemColor(h)}"><div class="d">${fmtDay(h.day)}${h.time && !h.allDay ? ` · ${fmtTime(h.time)}` : ""}</div><div>${esc(h.title)}</div></div>`).join("")}</div>` : `<div class="empty">Tests, projects, all-day events and your own events show up here.</div>`}
  </div>`;
};

function dayModal(day) {
  const items = itemsByDay()[day] ?? [];
  openModal(`<h3>${fmtDay(day, { weekday: "long", month: "long", day: "numeric" })}</h3>
    <div class="list" style="margin-top:10px">${items.map((i) => `<div class="row"><span class="time">${i.allDay ? "All day" : i.time ? fmtTime(i.time) : "Due"}</span><span class="dot" style="--evc:${itemColor(i)};margin-top:6px"></span><div class="grow"><div class="t">${esc(i.title)}</div>${i.src?.location ? `<div class="m">${esc(i.src.location)}</div>` : ""}</div>${i.kind === "mine" ? `<button class="x" style="opacity:1" data-del-event="${i.id}">×</button>` : ""}</div>`).join("") || `<div class="empty">Nothing planned.</div>`}</div>
    <form data-form="event" data-day="${day}">
      <div class="field"><label>Add an event</label>
        <div class="add" style="margin:0"><input name="title" placeholder="What's happening?" required autocomplete="off"><input name="time" type="time" style="flex:0 0 120px"></div>
      </div>
      <div class="help" style="margin-top:6px">Saved in your planner. (Google Calendar is read-only here.)</div>
      <div class="actions"><button type="button" class="btn ghost" data-goto-day="${day}">Open day view</button><button type="button" class="btn ghost" data-close>Close</button><button class="btn">Add event</button></div>
    </form>`);
  setTimeout(() => $("#modalBody input[name=title]")?.focus(), 30);
}

// The bookmark posts back to wherever this planner is running.
const BB_SYNC_SRC = "(async()=>{try{if(!/myschoolapp\\.com$/.test(location.hostname)){alert('Open your school's Blackbaud site (something.myschoolapp.com) first, then click this bookmark.');return}const f=d=>(d.getMonth()+1)+'/'+d.getDate()+'/'+d.getFullYear();const n=new Date();const q='/api/DataDirect/AssignmentCenterAssignments/?format=json&filter=2&dateStart='+encodeURIComponent(f(new Date(n-45*864e5)))+'&dateEnd='+encodeURIComponent(f(new Date(+n+90*864e5)))+'&persona=2&statusList=&sectionList=';const r=await fetch(q,{credentials:'include'});if(!r.ok){alert('Blackbaud said '+r.status+'. Sign in again, then retry.');return}const j=await r.json();const fm=document.createElement('form');fm.method='POST';fm.action='http://localhost:4321/api/blackbaud/status';fm.target='_blank';const i=document.createElement('input');i.type='hidden';i.name='payload';i.value=JSON.stringify({items:j.map(x=>({cls:x.groupname,title:x.short_description,due:x.date_due,status:x.assignment_status}))});fm.appendChild(i);document.body.appendChild(fm);fm.submit();fm.remove()}catch(e){alert('Planner sync failed: '+e.message)}})()";
const bbSync = () => "javascript:" + encodeURIComponent(BB_SYNC_SRC.replace("http://localhost:4321", location.origin));
function agoLabel(iso) {
  if (!iso) return "never";
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} hr ago` : `${Math.round(m / 1440)} days ago`;
}

function dueHeading(due, today) {
  const d = dayDiff(due, today);
  const date = fmtDay(due, { month: "short", day: "numeric" });
  const wk = fmtDay(due, { weekday: "long" });
  if (d === 0) return { label: "Due today", date: `${wk}, ${date}` };
  if (d === 1) return { label: "Due tomorrow", date: `${wk}, ${date}` };
  if (d < 7) return { label: `Due ${wk}`, date };
  if (d < 14) return { label: `Due next ${wk}`, date };
  return { label: `Due ${fmtDay(due, { weekday: "short" })}, ${date}`, date: "" };
}

function daySection(due, items, today, extraClass = "") {
  const h = dueHeading(due, today);
  const left = items.filter((a) => !isDone(a)).length;
  const badge = left ? `<span class="day-left">${left} to do</span>` : `<span class="day-done">✓ All done</span>`;
  return `<section class="dayblock ${extraClass} ${left ? "" : "all-done"}">
    <div class="day-head"><span class="day-label">${h.label}</span>${h.date ? `<span class="day-date">${h.date}</span>` : ""}${badge}</div>
    <div class="list">${items.map((a) => assignmentRow(a, today, true)).join("")}</div>
  </section>`;
}

// School weeks run Sunday through Saturday.
const sundayOf = (d) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); return addDays(x, -x.getDay()); };
const shortCls = (c) => c.replace(/ - [A-Z]$/, "");

function weekCard(a) {
  const done = isDone(a);
  return `<details class="wcard ${done ? "done" : ""} k-${a.kind}">
    <summary>
      <input type="checkbox" class="check" data-done="${esc(a.id)}" ${done ? "checked" : ""} title="${done ? "Done" : "Mark as done"}">
      <div class="grow">
        <div class="t">${esc(a.title)}</div>
        <div class="m">${esc(shortCls(a.cls))}${a.links?.length ? ` · 🔗 ${a.links.length}` : ""}</div>
        ${done ? `<span class="turned-in">✓ Done</span>` : `<span class="tag ${a.kind}">${a.kind}</span>`}
      </div>
    </summary>
    <div class="details">${a.details ? linkify(a.details) : `<span class="muted">No instructions from the teacher.</span>`}
      ${a.links?.length ? `<div class="links">${a.links.map((l) => `<a class="link" href="${esc(l.url)}" target="_blank" rel="noopener">${LINK_ICON[l.kind] ?? "🔗"} ${esc(l.kind)}</a>`).join("")}</div>` : ""}
      <div class="links"><a class="link ghost" href="${portalUrl()}" target="_blank" rel="noopener">Open in Blackbaud →</a></div>
    </div>
  </details>`;
}

VIEWS.school = () => {
  const A = S.assignments;
  if (!A) return `<div class="empty">Loading assignments…</div>`;
  if (!A.connected) return `<div class="card connect"><div class="big">🎒</div><h2 style="justify-content:center">Blackbaud isn't connected</h2><p class="muted">Add your Assignment Center calendar link.</p><button class="btn" data-open-settings>Open connections</button></div>`;
  const today = todayStr();
  const sun = addDays(sundayOf(new Date()), 7 * S.schoolWeek);
  const ws = ymd(sun), we = ymd(addDays(sun, 7));
  const classes = [...new Set(A.assignments.map((a) => a.cls))].sort();
  const order = (a, b) => (a.due + (a.time ?? "~")).localeCompare(b.due + (b.time ?? "~")) || a.cls.localeCompare(b.cls) || a.title.localeCompare(b.title);
  const list = A.assignments.filter((a) => S.classFilter === "all" || a.cls === S.classFilter).sort(order);
  const week = list.filter((a) => a.due >= ws && a.due < we);
  const leftWeek = week.filter((a) => !isDone(a));
  const stillOpen = list.filter((a) => a.due < today && a.due < ws && !isDone(a));
  const upcomingOpen = list.filter((a) => a.due >= today && !isDone(a));
  const tests = list.filter((a) => a.kind === "test" && !isDone(a) && a.due >= today && dayDiff(a.due, today) <= 7);
  const next = upcomingOpen[0];
  const last = addDays(sun, 6);
  const range = sun.getMonth() === last.getMonth()
    ? `${sun.toLocaleDateString([], { month: "long" })} ${sun.getDate()} – ${last.getDate()}`
    : `${sun.toLocaleDateString([], { month: "short", day: "numeric" })} – ${last.toLocaleDateString([], { month: "short", day: "numeric" })}`;
  const which = S.schoolWeek === 0 ? "This week" : S.schoolWeek === 1 ? "Next week" : S.schoolWeek === -1 ? "Last week" : S.schoolWeek > 0 ? `In ${S.schoolWeek} weeks` : `${-S.schoolWeek} weeks ago`;
  const days = Array.from({ length: 7 }, (_, i) => addDays(sun, i));
  return `
  <div class="page-head">
    <h1>School</h1>
    <button class="round" data-school-step="-1" aria-label="Previous week">‹</button>
    <div class="wk-title"><b>${range}</b><span>${which}</span></div>
    <button class="round" data-school-step="1" aria-label="Next week">›</button>
    ${S.schoolWeek !== 0 ? `<button class="chip" data-school-step="0">This week</button>` : ""}
    <span class="sub" style="margin-left:auto">${updatedLabel().toLowerCase()} · synced ${agoLabel(A.statusAt)}</span>
    <button class="chip" data-refresh>↻ Refresh</button>
  </div>
  <div class="filters">
    <button class="chip ${S.classFilter === "all" ? "on" : ""}" data-class="all">All classes</button>
    ${classes.map((c) => `<button class="chip ${S.classFilter === c ? "on" : ""}" data-class="${esc(c)}">${esc(shortCls(c))}</button>`).join("")}
    <span class="wk-count ${leftWeek.length ? "" : "all"}">${week.length ? (leftWeek.length ? `${leftWeek.length} of ${week.length} left` : `✓ All ${week.length} done`) : "Nothing due"}</span>
  </div>
  ${A.error ? `<div class="err">${esc(A.error)}</div>` : ""}
  ${stillOpen.length && S.schoolWeek === 0 ? `<div class="card open-past-bar"><b>Unchecked from earlier:</b> ${stillOpen.map((a) => `<span class="chip">${esc(shortCls(a.cls))}: ${esc(a.title)} · ${fmtDay(a.due, { month: "short", day: "numeric" })}</span>`).join(" ")}</div>` : ""}
  <div class="weekboard school-list">
    ${days.map((d) => {
      const k = ymd(d);
      const items = week.filter((a) => a.due === k);
      const left = items.filter((a) => !isDone(a)).length;
      const weekend = d.getDay() === 0 || d.getDay() === 6;
      return `<div class="wcol ${k === today ? "is-today" : ""} ${k < today ? "past" : ""} ${weekend ? "weekend" : ""}">
        <div class="wcol-head">
          <span class="wd">${d.toLocaleDateString([], { weekday: "short" })}</span>
          <span class="dn">${d.getDate()}</span>
          ${items.length ? (left ? `<span class="day-left">${left} to do</span>` : `<span class="day-done">✓</span>`) : ""}
        </div>
        <div class="wcol-body">${items.map(weekCard).join("") || `<div class="wempty">—</div>`}</div>
      </div>`;
    }).join("")}
  </div>
  <div class="school-cards">
    ${next ? `<div class="card"><h2>Up next</h2><div class="t" style="font-weight:600">${esc(next.title)}</div><div class="small muted">${esc(shortCls(next.cls))} · ${dueHeading(next.due, today).label.toLowerCase()}</div></div>` : `<div class="card"><h2>Up next</h2><div class="empty">Nothing left to do. 🎉</div></div>`}
    <div class="card"><h2>Tests in the next 7 days</h2>${tests.length ? `<div class="list">${tests.map((a) => `<div class="row"><span class="tag test">${dayDiff(a.due, today) === 0 ? "Today" : fmtDay(a.due, { weekday: "short" })}</span><div class="grow"><div class="t">${esc(a.title)}</div><div class="m">${esc(shortCls(a.cls))}</div></div></div>`).join("")}</div>` : `<div class="empty">No tests coming up.</div>`}</div>
    <div class="card bb-sync ${A.statusAt && Date.now() - Date.parse(A.statusAt) < 6 * 3600_000 ? "" : "stale"}">
      <h2>Turned-in status</h2>
      <div class="small">Synced from Blackbaud <b>${agoLabel(A.statusAt)}</b>. To update, drag this to your bookmarks bar once, then click it while you're on Blackbaud.</div>
      <a class="btn sync-bm" style="margin-top:10px" href="${bbSync()}" onclick="event.preventDefault(); alert('Drag this button to your bookmarks bar, then click it while you are on Blackbaud.')">⟳ Sync planner</a>
    </div>
  </div>`;
};

VIEWS.sports = () => {
  const T = S.sports;
  return `
  <div class="page-head"><h1>Sports</h1></div>
  <div class="grid g2">
    ${teamCard()}
    ${!T ? `<div class="card"><div class="empty">Loading scores…</div></div>` : (T.teams.length ? T.teams : [{ name: "No teams", error: "Add a team under Connections (top right)" }]).map((t) => `
    <div class="card">
      ${t.error ? `<h2>${esc(t.name)}</h2><div class="err">${esc(t.error)}</div>` : `
      <div class="team">${t.logo ? `<img src="${esc(t.logo)}" alt="">` : ""}<div><div class="n">${esc(t.name)}</div><div class="muted small">${esc(t.league)}${t.record ? ` · ${esc(t.record)}` : ""}</div></div></div>
      <div class="group-title">Recent</div>
      ${t.recent.map((g) => `<div class="game"><img src="${esc(g.opponentLogo ?? "")}" alt=""><span>${g.home ? "vs" : "@"} ${esc(g.opponent)}</span><span class="muted small">${new Date(g.when).toLocaleDateString([], { month: "short", day: "numeric" })}</span><span class="score ${g.won ? "w" : "l"}">${g.won ? "W" : "L"} ${esc(g.us)}–${esc(g.them)}</span></div>`).join("") || `<div class="empty">No games yet.</div>`}
      <div class="group-title">Upcoming</div>
      ${t.upcoming.map((g) => `<div class="game"><img src="${esc(g.opponentLogo ?? "")}" alt=""><span>${g.home ? "vs" : "@"} ${esc(g.opponent)}</span><span class="score small" style="font-weight:500">${new Date(g.when).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}${g.tv ? ` · ${esc(g.tv)}` : ""}</span></div>`).join("") || `<div class="empty">No upcoming games.</div>`}`}
    </div>`).join("")}
  </div>`;
};

const TEAMSNAP_URL = "https://go.teamsnap.com";
function teamEventRow(e, big = false) {
  const d = e.allDay ? parseYmd(e.start) : new Date(e.start);
  const when = e.allDay ? d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }) : d.toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const label = e.isGame ? `${e.home ? "vs" : "@"} ${esc(e.opponent)}` : esc(e.title.replace(e.team + " - ", "").replace(e.team, "").trim() || e.title);
  return `<div class="row team-ev ${big ? "big" : ""}">
    <div class="tdate"><span>${d.toLocaleDateString([], { month: "short" })}</span><b>${d.getDate()}</b></div>
    <div class="grow"><div class="t">${label} ${e.isGame ? `<span class="tag" style="--evc:var(--c2)">game</span>` : ""}</div>
      <div class="m">${when}${e.location ? ` · ${esc(e.location)}` : ""}${e.arrival && !e.allDay ? ` · arrive ${esc(e.arrival)}` : ""}</div></div>
    ${Date.parse(e.end || e.start) >= Date.now() - 86_400_000 ? rsvpBoxes(e) : ""}
  </div>`;
}
const RSVP = [["yes", 1, "✓ Yes"], ["maybe", 2, "? Maybe"], ["no", 0, "✕ No"]];
function rsvpBoxes(e) {
  const signedIn = S.status?.teamsnapApi?.signedIn;
  if (!signedIn) return `<div class="rsvp off" title="Connect TeamSnap to RSVP from here">${RSVP.map(([k, , l]) => `<button class="rsvp-btn ${k}" data-rsvp-connect>${l}</button>`).join("")}</div>`;
  if (!e.rsvp) return `<a class="link" href="${TEAMSNAP_URL}" target="_blank" rel="noopener" title="This event isn't matched to your TeamSnap account">Open in TeamSnap</a>`;
  const pending = S.rsvpPending?.[e.rsvp.availabilityId];
  return `<div class="rsvp">${RSVP.map(([k, code, l]) => `<button class="rsvp-btn ${k} ${e.rsvp.status === code ? "on" : ""} ${pending === k ? "busy" : ""}" data-rsvp="${k}" data-avail="${esc(e.rsvp.availabilityId)}" aria-pressed="${e.rsvp.status === code}">${l}</button>`).join("")}</div>`;
}
function teamCard() {
  const T = S.team;
  if (!T) return `<div class="card"><div class="empty">Loading team schedule…</div></div>`;
  if (!T.connected) return `<div class="card"><h2>My team · TeamSnap <span class="count"><span class="badge-off">not connected</span></span></h2>
    <div class="connect"><div class="big">🏀</div><p style="margin:6px 0 4px;font-weight:600">Games and practices go here</p>
    <p class="muted small" style="margin:0 auto 14px;max-width:360px">In TeamSnap, open Schedule, then Export / Sync calendar, and copy the calendar link. Paste it under Connections → Extra calendars.</p>
    <button class="btn" data-open-settings>Open connections</button></div></div>`;
  const now = Date.now();
  const up = T.events.filter((e) => Date.parse(e.allDay ? e.start + "T23:59:00" : e.end) >= now);
  const past = T.events.filter((e) => !up.includes(e)).slice(-3).reverse();
  return `<div class="card">
    <h2>${esc(T.team)} <span class="count"><span class="badge-on">TeamSnap</span></span></h2>
    ${up[0] ? `<div class="group-title">Next up</div>${teamEventRow(up[0], true)}` : `<div class="empty">No upcoming events.</div>`}
    ${up.length > 1 ? `<div class="group-title">Coming up · ${up.length - 1}</div><div class="list team-list">${up.slice(1, 15).map((e) => teamEventRow(e)).join("")}</div>` : ""}
    ${past.length ? `<details class="group"><summary class="group-title">Recent</summary><div class="list">${past.map((e) => teamEventRow(e)).join("")}</div></details>` : ""}
    <div class="small muted" style="margin-top:12px">${S.status?.teamsnapApi?.signedIn
      ? (T.rsvp?.error ? `<span class="err">${esc(T.rsvp.error)}</span>` : `Your Yes / Maybe / No goes straight to TeamSnap${T.rsvp?.member ? ` for ${esc(T.rsvp.member)}` : ""}.`)
      : `<button class="btn" data-open-settings>Connect TeamSnap to RSVP from here</button>`}</div>
  </div>`;
}

VIEWS.fitness = () => {
  const w = S.data.workouts;
  const weekStart = ymd(addDays(new Date(), -((new Date().getDay() + 6) % 7)));
  const thisWeek = w.filter((x) => x.date >= weekStart);
  const mins = thisWeek.reduce((s, x) => s + (+x.minutes || 0), 0);
  return `
  <div class="page-head"><h1>Fitness</h1></div>
  <div class="grid g3">
    <div class="card stat"><div class="k">Workouts this week</div><div class="v">${thisWeek.length}</div></div>
    <div class="card stat"><div class="k">Minutes this week</div><div class="v">${mins}</div></div>
    <div class="card stat"><div class="k">All-time workouts</div><div class="v">${w.length}</div></div>
    <div class="card span2"><h2>Log</h2>
      <div class="list">${[...w].sort((a, b) => b.date.localeCompare(a.date)).map((x) => `<div class="row"><span class="time">${fmtDay(x.date, { month: "short", day: "numeric" })}</span><div class="grow"><div class="t">${esc(x.type)}</div>${x.note ? `<div class="m">${esc(x.note)}</div>` : ""}</div><span class="amt">${x.minutes ? `${esc(x.minutes)} min` : ""}</span><button class="x" data-del-workout="${x.id}">×</button></div>`).join("") || `<div class="empty">No workouts logged yet.</div>`}</div>
    </div>
    <div class="card"><h2>Log a workout</h2>
      <form data-form="workout">
        <input class="input" style="width:100%" name="type" placeholder="Practice, lift, run…" required autocomplete="off">
        <div class="add"><input name="minutes" type="number" min="0" placeholder="Minutes"><input name="date" type="date" value="${todayStr()}"></div>
        <div class="add"><input name="note" placeholder="Notes (optional)" autocomplete="off"><button class="btn">Log</button></div>
      </form>
    </div>
  </div>`;
};

VIEWS.money = () => {
  const tx = S.data.money;
  const month = todayStr().slice(0, 7);
  const sum = (l) => l.reduce((s, x) => s + x.amount, 0);
  const mtx = tx.filter((x) => x.date.startsWith(month));
  const inc = sum(mtx.filter((x) => x.amount > 0)), out = -sum(mtx.filter((x) => x.amount < 0));
  return `
  <div class="page-head"><h1>Money</h1></div>
  <div class="grid g3">
    <div class="card stat"><div class="k">Balance</div><div class="v">${money(sum(tx))}</div></div>
    <div class="card stat"><div class="k">In this month</div><div class="v w">${money(inc)}</div></div>
    <div class="card stat"><div class="k">Spent this month</div><div class="v l">${money(out)}</div></div>
    <div class="card span2"><h2>Transactions</h2>
      <div class="list">${[...tx].sort((a, b) => b.date.localeCompare(a.date)).map((x) => `<div class="row"><span class="time">${fmtDay(x.date, { month: "short", day: "numeric" })}</span><div class="grow t">${esc(x.what)}</div><span class="amt ${x.amount >= 0 ? "w" : "l"}">${x.amount >= 0 ? "+" : ""}${money(x.amount)}</span><button class="x" data-del-money="${x.id}">×</button></div>`).join("") || `<div class="empty">Nothing tracked yet.</div>`}</div>
    </div>
    <div class="card"><h2>Add</h2>
      <form data-form="money">
        <input class="input" style="width:100%" name="what" placeholder="What for?" required autocomplete="off">
        <div class="add"><select name="dir"><option value="-1">Spent</option><option value="1">Earned</option></select><input name="amount" type="number" step="0.01" min="0" placeholder="0.00" required></div>
        <div class="add"><input name="date" type="date" value="${todayStr()}"><button class="btn">Add</button></div>
      </form>
    </div>
  </div>`;
};

// ---------- settings ----------
function settingsModal(err = "") {
  const st = S.status ?? {};
  openModal(`<h3>Connections</h3><div class="help">Links are stored only on this computer, in the data folder, and never shown back in the page.</div>
    <form data-form="name"><div class="field"><label>Your name</label>
      <div class="add" style="margin:0"><input name="name" value="${esc(st.name ?? "")}" placeholder="First name"><button class="btn">Save</button></div></div></form>
    <div class="field"><label>Gmail + Google Calendar (through Claude) ${st.claudeGoogle?.ok ? `<span class="badge-on">connected</span>` : st.claudeGoogle?.running ? `<span class="badge-off">checking…</span>` : `<span class="badge-off">not connected</span>`}</label>
      <div class="help">Uses your claude.ai Gmail and Google Calendar connections to read your unread count and events every 10 minutes. It only reads, never sends or changes anything.
        ${st.claudeGoogle?.error ? `<div class="err" style="margin-top:6px">${esc(st.claudeGoogle.error)}.<br>To fix it: (1) connect <b>Gmail</b> and <b>Google Calendar</b> at <a href="https://claude.ai/settings/connectors" target="_blank" rel="noopener">claude.ai/settings/connectors</a>; (2) make sure Claude Code is signed in: open Terminal, run <code>claude</code>, type <code>/login</code>. Then click Check now.</div>` : st.claudeGoogle?.at ? `<div style="margin-top:4px">Last checked ${new Date(st.claudeGoogle.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.</div>` : ""}</div>
      <div style="display:flex;justify-content:flex-end"><button type="button" class="btn ghost" data-google-now>Check now</button></div></div>
    <form data-form="google">
      <div class="field"><label>Extra calendars by private link (optional) ${st.google ? `<span class="badge-on">${st.google} added</span>` : ""}</label>
        <input class="input" name="url" placeholder="Paste the secret iCal address…" autocomplete="off">
        <div class="help"><ol><li>Open Google Calendar on a computer → gear icon → Settings.</li><li>Under "Settings for my calendars", click your calendar → <b>Integrate calendar</b>.</li><li>Copy <b>Secret address in iCal format</b> and paste it here. Repeat for each calendar.</li></ol></div>
        <div style="display:flex;gap:8px;justify-content:flex-end">${st.google ? `<button type="button" class="btn ghost" data-clear-google>Remove all</button>` : ""}<button class="btn">Add calendar</button></div>
      </div>
    </form>
    <div class="field"><label>Blackbaud ${st.blackbaud ? `<span class="badge-on">connected</span>` : `<span class="badge-off">not connected</span>`}</label>
      <form data-form="blackbaud" class="add" style="margin:0"><input name="url" placeholder="${st.blackbaud ? "Replace the Assignment Center feed link…" : "Assignment Center → calendar feed link"}" autocomplete="off"><button class="btn">Save</button></form></div>
    <form data-form="teams"><div class="field"><label>Pro teams to follow</label>
      <div class="add" style="margin:0"><input name="teams" value="${esc((st.teams ?? []).join(", "))}" placeholder="e.g. Lakers, 49ers"><button class="btn">Save</button></div></div></form>
    <form data-form="city"><div class="field"><label>Weather location</label>
      <div class="add" style="margin:0"><input name="city" value="${esc(st.location ?? "")}" placeholder="City"><button class="btn">Save</button></div></div></form>
    ${teamsnapSettings(st)}
    ${err ? `<div class="err" style="margin-top:12px">${esc(err)}</div>` : ""}
    <div class="actions"><button class="btn ghost" data-close>Done</button></div>`);
}
function teamsnapSettings(st) {
  const t = st.teamsnapApi ?? {};
  if (t.signedIn) return `<div class="field"><label>TeamSnap RSVPs <span class="badge-on">signed in</span></label>
    <div class="help">Yes / Maybe / No buttons on the Sports tab send your answer to TeamSnap.</div>
    <div style="display:flex;justify-content:flex-end"><button type="button" class="btn ghost" data-teamsnap-signout>Sign out of TeamSnap</button></div></div>`;
  return `<div class="field"><label>TeamSnap RSVPs <span class="badge-off">not connected</span></label>
    <div class="help"><ol>
      <li>Go to <a href="https://auth.teamsnap.com" target="_blank" rel="noopener">auth.teamsnap.com</a> and sign in. Open <b>Your Applications</b>, then <b>New Application</b>.</li>
      <li>Name it "Daily Planner" and set the Redirect URI to <code>${esc(t.redirect)}</code></li>
      <li>Copy the <b>Client ID</b> and <b>Client Secret</b> into the boxes below, click Save, then Sign in with TeamSnap.</li></ol></div>
    <form data-form="teamsnap-app">
      <input class="input" style="width:100%;margin-top:6px" name="clientId" value="${esc(t.clientId ?? "")}" placeholder="Client ID" autocomplete="off">
      <input class="input" style="width:100%;margin-top:6px" name="clientSecret" type="password" placeholder="${t.hasApp ? "Client Secret (saved)" : "Client Secret"}" autocomplete="off">
      <input class="input" style="width:100%;margin-top:6px" name="redirect" value="${esc(t.redirect)}" placeholder="Redirect URI">
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:8px"><button class="btn ghost">Save</button>${t.hasApp ? `<a class="btn" href="/teamsnap/login" target="_blank" rel="noopener" style="text-decoration:none">1. Sign in with TeamSnap</a>` : ""}</div>
    </form>
    ${t.hasApp ? `<form data-form="teamsnap-code" style="margin-top:10px"><div class="help">2. After you click Authorize, TeamSnap shows a code. Copy it and paste it here:</div>
      <div class="add" style="margin-top:6px"><input name="code" placeholder="Paste the code from TeamSnap" autocomplete="off"><button class="btn ghost">Finish</button></div></form>` : ""}
  </div>`;
}
async function postSettings(body) {
  const r = await fetch("/api/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || "Couldn't save that");
  S.status = await api("/api/status");
  S.events = new Map(); S.loaded = new Set();
}

// ---------- modal ----------
function openModal(html) { $("#modalBody").innerHTML = html; $("#modal").hidden = false; }
function closeModal() { $("#modal").hidden = true; }

// ---------- events ----------
const find = (list, id) => list.find((x) => x.id === id);
document.addEventListener("click", async (e) => {
  const t = e.target.closest("[data-rsvp],[data-rsvp-connect],[data-teamsnap-signout],[data-tab],[data-step],[data-school-step],[data-view],[data-goto-day],[data-refresh],[data-google-now],[data-open-settings-if-needed],[data-day],[data-add-event],[data-close],[data-open-settings],[data-class],[data-mood],[data-note],[data-new-note],[data-clear-groceries],[data-clear-google],[data-del-todo],[data-del-grocery],[data-del-habit],[data-del-workout],[data-del-note],[data-del-money],[data-del-rule],[data-del-event]");
  if (e.target.id === "modal") return closeModal();
  if (!t) return;
  const d = t.dataset;
  const D = S.data;
  if (d.rsvpConnect != null) return settingsModal();
  if (d.teamsnapSignout != null) { await postSettings({ teamsnapSignOut: true }); await loadTeam(); render(); return settingsModal(); }
  if (d.rsvp) return sendRsvp(d.avail, d.rsvp);
  if (d.tab) return setTab(d.tab);
  if (d.step != null) {
    const n = +d.step, c = S.cursor;
    if (n === 0) { S.cursor = parseYmd(todayStr()); }
    else if (S.calView === "month") S.cursor = new Date(c.getFullYear(), c.getMonth() + n, 1);
    else S.cursor = addDays(c, n * (S.calView === "week" ? 7 : 1));
    render(); await loadRange(viewRange()); return render();
  }
  if (d.view) { S.calView = d.view; localSet("calView", d.view); if (d.view === "month" && S.selDay) S.cursor = parseYmd(S.selDay); render(); await loadRange(viewRange()); return render(); }
  if (d.gotoDay) { closeModal(); S.cursor = parseYmd(d.gotoDay); S.calView = "day"; localSet("calView", "day"); if (S.tab !== "calendar") setTab("calendar"); else render(); await loadRange(viewRange()); return render(); }
  if (d.refresh != null) { $("#sync").textContent = "Refreshing…"; await refreshAll(); $("#sync").textContent = "Synced"; return render(); }
  if (d.googleNow != null) { await fetch("/api/google", { method: "POST" }); S.status = await api("/api/status"); settingsModal(); pollGoogle(); return; }
  if (d.openSettingsIfNeeded) return settingsModal();
  if (d.day && t.classList.contains("day")) { S.selDay = d.day; S.cursor = parseYmd(d.day); render(); return dayModal(d.day); }
  if (d.day && t.classList.contains("tg-col") && e.target === t) { S.selDay = d.day; return dayModal(d.day); }
  if (d.addEvent) return dayModal(d.addEvent);
  if (d.close != null) { closeModal(); return render(); }
  if (d.openSettings != null) return settingsModal();
  if (d.class) { S.classFilter = d.class; return render(); }
  if (d.schoolStep != null) { const n = +d.schoolStep; S.schoolWeek = n === 0 ? 0 : S.schoolWeek + n; return render(); }
  if (d.mood) { D.mood[todayStr()] = +d.mood; save(); return render(); }
  if (d.note) { S.noteId = d.note; return render(); }
  if (d.newNote != null) { const n = { id: uid(), title: "", body: "", updated: Date.now() }; D.notes.push(n); S.noteId = n.id; save(); render(); return $("[data-note-title]")?.focus(); }
  if (d.clearGroceries != null) { D.groceries = D.groceries.filter((i) => !i.done); save(); return render(); }
  if (d.clearGoogle != null) { await postSettings({ clearGoogle: true }); await loadRange(viewRange()); render(); return settingsModal(); }
  const del = (key, id) => { D[key] = D[key].filter((x) => x.id !== id); save(); render(); };
  if (d.delTodo) return del("todos", d.delTodo);
  if (d.delGrocery) return del("groceries", d.delGrocery);
  if (d.delHabit) return del("habits", d.delHabit);
  if (d.delWorkout) return del("workouts", d.delWorkout);
  if (d.delMoney) return del("money", d.delMoney);
  if (d.delRule) return del("rules", d.delRule);
  if (d.delNote) { if (confirm("Delete this note?")) del("notes", d.delNote); return; }
  if (d.delEvent) { D.events = D.events.filter((x) => x.id !== d.delEvent); save(); render(); return dayModal(S.selDay); }
});

document.addEventListener("change", (e) => {
  const t = e.target, d = t.dataset, D = S.data;
  if (d.todo) { find(D.todos, d.todo).done = t.checked; save(); return render(); }
  if (d.grocery) { find(D.groceries, d.grocery).done = t.checked; save(); return render(); }
  if (d.done) {
    D.doneAssignments[d.done] = t.checked;
    save();
    // keep the row where it is, just cross it out (no re-render, so nothing jumps)
    t.closest(".row, .wcard")?.classList.toggle("done", t.checked);
    clearTimeout(window.__rr); window.__rr = setTimeout(() => { if (!document.querySelector("details.row[open], details.wcard[open]")) render(); else refreshCounts(); }, 900);
    return;
  }
  if (d.habit) {
    const l = (D.habitLog[d.day] ??= []);
    D.habitLog[d.day] = t.checked ? [...new Set([...l, d.habit])] : l.filter((x) => x !== d.habit);
    save(); return render();
  }
  if (t.matches("[data-toggle-school]")) { D.showSchool = t.checked; save(); return render(); }
});

document.addEventListener("input", (e) => {
  const t = e.target, D = S.data;
  if (t.dataset.daynote) { D.dayNotes[t.dataset.daynote] = t.value; return save(); }
  const n = find(D.notes, S.noteId);
  if (n && t.matches("[data-note-title]")) { n.title = t.value; n.updated = Date.now(); const item = $(`[data-note="${n.id}"] div`); if (item) item.textContent = t.value || "Untitled"; return save(); }
  if (n && t.matches("[data-note-body]")) { n.body = t.value; n.updated = Date.now(); return save(); }
});

document.addEventListener("submit", async (e) => {
  const f = e.target.closest("form[data-form]");
  if (!f) return;
  e.preventDefault();
  const v = Object.fromEntries(new FormData(f));
  const D = S.data;
  const kind = f.dataset.form;
  try {
    if (kind === "todo" && v.text.trim()) D.todos.push({ id: uid(), text: v.text.trim(), done: false });
    else if (kind === "grocery") D.groceries.push({ id: uid(), text: v.text.trim(), aisle: v.aisle, done: false });
    else if (kind === "habit") D.habits.push({ id: uid(), name: v.name.trim() });
    else if (kind === "workout") D.workouts.push({ id: uid(), type: v.type.trim(), minutes: v.minutes, date: v.date || todayStr(), note: v.note.trim() });
    else if (kind === "money") D.money.push({ id: uid(), what: v.what.trim(), amount: Math.round(+v.amount * 100) / 100 * +v.dir, date: v.date || todayStr() });
    else if (kind === "rule") D.rules.push({ id: uid(), text: v.text.trim() });
    else if (kind === "event") { D.events.push({ id: uid(), date: f.dataset.day, title: v.title.trim(), time: v.time || "" }); save(); render(); return dayModal(f.dataset.day); }
    else if (kind === "google") {
      if (!v.url.trim()) return;
      f.querySelector("button:not([type])").disabled = true;
      await postSettings({ addGoogleIcal: v.url.trim() }); await loadRange(viewRange()); render(); return settingsModal();
    } else if (kind === "blackbaud") {
      if (!v.url.trim()) return;
      await postSettings({ blackbaudIcal: v.url.trim() }); S.status = await api("/api/status").catch(() => S.status); await loadAssignments(); render(); return settingsModal();
    } else if (kind === "teamsnap-app") {
      await postSettings({ teamsnapApp: { clientId: v.clientId, clientSecret: v.clientSecret, redirect: v.redirect } }); return settingsModal();
    } else if (kind === "teamsnap-code") {
      const r = await fetch("/api/teamsnap/code", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: v.code }) });
      const j = await r.json(); if (!r.ok) throw new Error(j.error || "Couldn't finish signing in");
      S.status = await api("/api/status"); await loadTeam(); render(); return settingsModal();
    } else if (kind === "city") {
      await postSettings({ city: v.city }); await loadWeather(); render(); return settingsModal();
    } else if (kind === "name") {
      await postSettings({ name: v.name }); S.status = await api("/api/status").catch(() => S.status); render(); return settingsModal();
    } else if (kind === "teams") {
      await postSettings({ teams: v.teams.split(",") }); S.sports = null; render(); await loadSports(); render(); return settingsModal();
    } else return;
  } catch (err) { return settingsModal(err.message); }
  save(); render();
  const again = $(`form[data-form="${kind}"] input:not([type=date]):not([type=number])`);
  again?.focus();
});

document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#modal").hidden) { closeModal(); render(); } });
$("#settingsBtn").onclick = () => settingsModal();
$("#themeBtn").onclick = () => {
  const dark = document.documentElement.dataset.theme ? document.documentElement.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  localSet("theme", dark ? "light" : "dark"); applyTheme();
};

// ---------- boot ----------
(async function boot() {
  if (new URLSearchParams(location.search).get("connected") === "teamsnap") { S.tab = "sports"; history.replaceState(null, "", "/"); setTimeout(() => toast("TeamSnap connected. Tap Yes, Maybe or No on any event."), 800); }
  applyTheme(); renderTabs(); render();
  const [store, status] = await Promise.all([api("/api/store").catch(() => ({})), api("/api/status").catch(() => null)]);
  S.data = { ...structuredClone(DEFAULTS), ...store };
  S.status = status;
  render();
  await refreshAll();
  { const q = new URLSearchParams(location.search);
    if (q.has("synced")) setTimeout(() => toast(`Synced from Blackbaud: ${q.get("synced")} statuses`), 300);
    if (q.has("syncError")) setTimeout(() => toast(`Blackbaud sync failed: ${q.get("syncError")}`, true), 300);
    if (q.has("synced") || q.has("syncError")) history.replaceState(null, "", "/"); }
  render();
  if (S.google?.running) pollGoogle();
  // Keep everything current: every 5 minutes, and whenever the window comes back into focus.
  const quiet = () => $("#modal").hidden && !document.activeElement?.matches("input,textarea") && !document.querySelector("details[open].row, details[open].wcard");
  const tick = async () => { await refreshAll(); if (quiet()) render(); };
  setInterval(tick, 5 * 60_000);
  window.addEventListener("focus", () => { if (Date.now() - S.updatedAt > 60_000) tick(); });
  let day = todayStr();
  setInterval(() => {
    const u = $("#updated"); if (u) u.textContent = updatedLabel();
    if (todayStr() !== day) { day = todayStr(); tick(); }
  }, 30_000);
})();

// Send an RSVP to TeamSnap: highlight right away, roll back if TeamSnap says no.
async function sendRsvp(availabilityId, status) {
  const code = { yes: 1, maybe: 2, no: 0 }[status];
  const evs = (S.team?.events ?? []).filter((e) => String(e.rsvp?.availabilityId) === String(availabilityId));
  const before = evs[0]?.rsvp?.status ?? null;
  if (before === code) return;
  S.rsvpPending = { ...(S.rsvpPending ?? {}), [availabilityId]: status };
  for (const e of evs) e.rsvp.status = code;
  render();
  try {
    const r = await fetch("/api/teamsnap/rsvp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ availabilityId, status }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || "TeamSnap didn't accept that");
    toast(`Sent to TeamSnap: ${status === "yes" ? "Yes" : status === "no" ? "No" : "Maybe"}`);
  } catch (err) {
    for (const e of evs) e.rsvp.status = before;
    toast(err.message, true);
  }
  delete S.rsvpPending[availabilityId];
  render();
}
function toast(msg, bad = false) {
  let t = $("#toast");
  if (!t) { t = document.createElement("div"); t.id = "toast"; document.body.appendChild(t); }
  t.textContent = msg; t.className = bad ? "show bad" : "show";
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.className = ""; }, 3500);
}

// While Claude is reading Gmail/Calendar in the background, check back every 15s.
let pollTimer;
function pollGoogle() {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(async () => {
    await loadGoogle();
    if (S.google?.running) return pollGoogle();
    S.status = await api("/api/status").catch(() => S.status);
    S.events = new Map(); S.loaded = new Set();
    await Promise.all([loadRange(viewRange()), loadRange({ start: weekStartOf(new Date()), end: addDays(weekStartOf(new Date()), 7) })]);
    if ($("#modal").hidden) render(); else if ($("#modalBody h3")?.textContent === "Connections") settingsModal();
  }, 15_000);
}

// Update the little counters without collapsing an open assignment.
function refreshCounts() {
  if (S.tab !== "school" && S.tab !== "today") return;
  const scroll = window.scrollY, open = [...document.querySelectorAll("details.row[open] [data-done], details.wcard[open] [data-done]")].map((x) => x.dataset.done);
  render();
  for (const id of open) document.querySelector(`[data-done="${CSS.escape(id)}"]`)?.closest("details")?.setAttribute("open", "");
  window.scrollTo(0, scroll);
}
