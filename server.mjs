// Daily Planner: a zero-dependency local server.
// Serves public/, keeps planner data in data/store.json, and reads private
// calendar feed links from data/config.json (never sent back to the browser).
import http from "node:http";
import { spawn } from "node:child_process";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseIcs, expandEvents } from "./lib/ical.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(HERE, "data");
const CONFIG = path.join(DATA, "config.json");
const STORE = path.join(DATA, "store.json");
const PORT = Number(process.env.PORT || 4321);
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;

await mkdir(DATA, { recursive: true });

async function readJson(file, fallback) {
  try { return JSON.parse(await readFile(file, "utf8")); } catch { return fallback; }
}
const writeJson = (file, v) => writeFile(file, JSON.stringify(v, null, 2), { mode: 0o600 }); // private to this user

const defaultConfig = {
  name: "", googleIcal: [], blackbaudIcal: "", teams: [], teamsnapToken: "",
  teamsnapApp: { clientId: "", clientSecret: "", redirect: "" },
  location: null, // set from Connections → Weather location
  useClaudeGoogle: true,
};
const getConfig = async () => ({ ...defaultConfig, ...(await readJson(CONFIG, {})) });

// ---------- feeds (cached 5 min; URLs work like passwords, never echoed) ----------
const feedCache = new Map();
async function fetchFeed(url) {
  const u = url.trim().replace(/^webcal:\/\//i, "https://");
  const hit = feedCache.get(u);
  if (hit && Date.now() - hit.at < 300_000) return hit.text;
  try {
    const res = await fetch(u, { headers: { "user-agent": "daily-planner/1.0" }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`A calendar feed returned ${res.status}`);
    const text = await res.text();
    if (!text.includes("BEGIN:VCALENDAR")) throw new Error("A calendar link didn't return a calendar");
    feedCache.set(u, { at: Date.now(), text });
    return text;
  } catch (e) {
    if (hit) return hit.text; // a network blip: keep showing the last good copy
    throw e;
  }
}

// ---------- Gmail unread + Google Calendar through the user's own Claude login ----------
// Same approach as the old Jarvis brief: a small headless `claude -p` run that may
// only call read-only Gmail / Calendar tools from the claude.ai connectors.
const GOOGLE_FILE = path.join(DATA, "google.json");
let google = await readJson(GOOGLE_FILE, { unread: null, events: [], at: null, error: null, running: false });
google.running = false;
const CLAUDE_BIN = [process.env.CLAUDE_BIN, path.join(process.env.HOME || "", ".local/bin/claude"), "/opt/homebrew/bin/claude", "/usr/local/bin/claude"].find((p) => p && existsSync(p));

function runClaude(prompt, tools) {
  return new Promise((resolve, reject) => {
    if (!CLAUDE_BIN) return reject(new Error("Claude Code isn't installed on this computer"));
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (/^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|ANTHROPIC_BASE_URL|CLAUDECODE|CLAUDE_CODE_.*)$/.test(k)) delete env[k];
    const cwd = path.join(DATA, "claude-run");
    mkdir(cwd, { recursive: true }).then(() => {
      const p = spawn(CLAUDE_BIN, ["-p", prompt, "--output-format", "json", "--model", "haiku", "--permission-mode", "dontAsk", "--allowedTools", ...tools], { cwd, env });
      let out = "", err = "";
      const timer = setTimeout(() => p.kill("SIGKILL"), 240_000);
      p.stdout.on("data", (d) => { out += d; });
      p.stderr.on("data", (d) => { err += d; });
      p.on("error", reject);
      p.on("close", () => {
        clearTimeout(timer);
        let res;
        try { res = JSON.parse(out); } catch { return reject(new Error((out || err).trim().slice(0, 200) || "Claude didn't answer")); }
        if (res.is_error || !res.result) return reject(new Error(String(res.result || "Claude run failed").slice(0, 200)));
        const r = res.result;
        try { resolve(JSON.parse(r.slice(r.indexOf("{"), r.lastIndexOf("}") + 1))); } catch { reject(new Error("Claude couldn't reach Gmail or Google Calendar. Connect both at claude.ai/settings/connectors")); }
      });
    }, reject);
  });
}

async function refreshGoogle() {
  const cfg = await getConfig();
  if (!cfg.useClaudeGoogle || google.running) return;
  google.running = true;
  const now = new Date();
  const from = addDaysUtc(startOfWeek(now), -7), to = addDaysUtc(now, 42);
  const prompt = `Use ToolSearch to load the Gmail search_threads tool and the Google Calendar list_calendars and list_events tools.
1) Call search_threads with query "is:unread in:inbox" and read resultCountEstimate.
2) Call list_calendars. Then for each calendar the user owns or has selected (skip holiday, birthday and "contacts" calendars), call list_events from ${from.toISOString()} to ${to.toISOString()} with singleEvents/expanded recurring events, up to 250 results.
Reply with ONLY this JSON and nothing else:
{"unread": <number>, "events": [{"title": "...", "start": "<ISO date-time with offset, or YYYY-MM-DD if all-day>", "end": "<ISO with offset, or YYYY-MM-DD (exclusive) if all-day>", "allDay": <true|false>, "location": "<or empty>", "calendar": "<calendar name>"}]}`;
  try {
    const j = await runClaude(prompt, ["ToolSearch", "mcp__claude_ai_Gmail__search_threads", "mcp__claude_ai_Google_Calendar__list_calendars", "mcp__claude_ai_Google_Calendar__list_events"]);
    google = { unread: Number(j.unread) || 0, events: Array.isArray(j.events) ? j.events : [], at: Date.now(), error: null, running: false, from: from.toISOString(), to: to.toISOString() };
  } catch (e) {
    const msg = /OAuth|authenticate|login|log in/i.test(e.message) ? "Claude Code needs you to sign in again" : e.message;
    google = { ...google, error: msg, running: false, triedAt: Date.now() };
  }
  await writeJson(GOOGLE_FILE, google);
}
function startOfWeek(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; }
function addDaysUtc(d, n) { return new Date(d.getTime() + n * 86_400_000); }
setTimeout(refreshGoogle, 1000);
setInterval(refreshGoogle, 10 * 60_000);

function googleEventsIn(from, to) {
  const lo = from.getTime(), hi = to.getTime();
  return google.events.filter((e) => e && e.start).map((e, i) => {
    const allDay = Boolean(e.allDay) || /^\d{4}-\d{2}-\d{2}$/.test(e.start);
    const s = allDay ? e.start.slice(0, 10) : new Date(e.start).toISOString();
    let en = e.end || e.start;
    if (allDay) { en = /^\d{4}-\d{2}-\d{2}/.test(en) ? en.slice(0, 10) : s; if (en <= s) en = new Date(Date.parse(s) + 86_400_000).toISOString().slice(0, 10); }
    else en = new Date(en).toISOString();
    return { id: `g|${i}|${s}`, title: String(e.title || "(No title)"), location: String(e.location || ""), description: "", allDay, start: s, end: en, source: e.calendar || "Google", color: 0 };
  }).filter((e) => { const a = Date.parse(e.start), b = Date.parse(e.end); return a < hi && Math.max(b, a + 1) > lo; });
}

// ---------- weather (Open-Meteo, no key) ----------
const WMO = { 0: ["Clear", "☀️"], 1: ["Mostly clear", "🌤️"], 2: ["Partly cloudy", "⛅"], 3: ["Cloudy", "☁️"], 45: ["Fog", "🌫️"], 48: ["Fog", "🌫️"], 51: ["Drizzle", "🌦️"], 53: ["Drizzle", "🌦️"], 55: ["Drizzle", "🌦️"], 61: ["Light rain", "🌧️"], 63: ["Rain", "🌧️"], 65: ["Heavy rain", "🌧️"], 71: ["Snow", "🌨️"], 73: ["Snow", "🌨️"], 75: ["Heavy snow", "❄️"], 80: ["Showers", "🌦️"], 81: ["Showers", "🌧️"], 82: ["Downpours", "⛈️"], 95: ["Thunderstorms", "⛈️"], 96: ["Thunderstorms", "⛈️"], 99: ["Thunderstorms", "⛈️"] };
const weatherCache = { at: 0, data: null };
async function weather() {
  if (weatherCache.data && Date.now() - weatherCache.at < 15 * 60_000) return weatherCache.data;
  const { location: L } = await getConfig();
  if (!L) return null; // no city set yet
  const u = `https://api.open-meteo.com/v1/forecast?latitude=${L.lat}&longitude=${L.lon}&current=temperature_2m,weather_code,apparent_temperature&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&temperature_unit=fahrenheit&timezone=auto&forecast_days=1`;
  let j;
  try {
    const r = await fetch(u, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`Weather ${r.status}`);
    j = await r.json();
  } catch (e) { if (weatherCache.data) return weatherCache.data; throw e; }
  const [label, icon] = WMO[j.current.weather_code] ?? ["", "🌡️"];
  weatherCache.data = { place: L.name, temp: Math.round(j.current.temperature_2m), feels: Math.round(j.current.apparent_temperature), label, icon, high: Math.round(j.daily.temperature_2m_max[0]), low: Math.round(j.daily.temperature_2m_min[0]), rain: j.daily.precipitation_probability_max?.[0] ?? null };
  weatherCache.at = Date.now();
  return weatherCache.data;
}

async function calendarEvents(from, to) {
  const cfg = await getConfig();
  const out = cfg.useClaudeGoogle ? googleEventsIn(from, to) : [];
  const errors = [];
  await Promise.all(cfg.googleIcal.map(async (url, i) => {
    if (isSchoolFeed(url, cfg)) return; // the Blackbaud feed belongs to School, not the calendar
    try {
      const cal = parseIcs(await fetchFeed(url));
      if (isTeamSnap(url)) { for (const e of teamEvents(cal, from, to)) out.push(e); return; }
      if (isBlackbaudCalendar(url)) { for (const e of schoolScheduleEvents(cal, from, to)) out.push(e); return; }
      const seen = new Set(out.map((x) => `${x.title}|${x.start}`));
      for (const e of expandEvents(cal, from, to)) if (!seen.has(`${e.summary ?? e.title}|${e.start}`)) out.push({ ...e, source: cal.name || `Calendar ${i + 1}`, color: (i + 1) % 5 });
    } catch (e) { errors.push(e.message); }
  }));
  out.sort((a, b) => a.start.localeCompare(b.start));
  if (cfg.useClaudeGoogle && google.error && !google.at) errors.push(google.error);
  return { connected: cfg.googleIcal.length > 0 || Boolean(google.at), events: out, errors };
}

// ---------- TeamSnap (calendar feed: schedule only; RSVPs happen in TeamSnap) ----------
const isTeamSnap = (url) => /teamsnap\.com/i.test(url);
const normFeed = (u) => { try { return decodeURIComponent(String(u).trim().replace(/^webcal:/i, "https:")); } catch { return String(u).trim(); } };
// The assignments feed itself is only used by School.
// "yourschool.myschoolapp.com" from the Assignment Center link, for "Open in Blackbaud" links.
function schoolHost(cfg) {
  try { const h = new URL(cfg.blackbaudIcal.trim().replace(/^webcal:/i, "https:")).hostname; return /myschoolapp\.com$/i.test(h) ? h : ""; } catch { return ""; }
}
const isSchoolFeed = (url, cfg) => normFeed(url) === normFeed(cfg.blackbaudIcal);
// Other Blackbaud "My Calendar" feeds: keep class meetings and rotation-day labels, drop assignment copies.
const isBlackbaudCalendar = (url) => /myschoolapp\.com/i.test(url);
function schoolScheduleEvents(cal, from, to) {
  const out = [];
  for (const e of expandEvents(cal, from, to)) {
    const t = e.title.replace(/&amp;/g, "&");
    const label = /\([^()]*School\)\s*$/i.test(t);
    const isAssignment = !label && /^[^:]+ - [A-Z]: /.test(t);
    if (isAssignment) continue;
    if (label) out.push({ ...e, title: t.replace(/\s*\([^()]*School\)\s*$/i, ""), kind: "daylabel", source: "Blackbaud", color: 4 });
    else out.push({ ...e, title: t.replace(/\s*\([A-Z]\)\s*$/, "").replace(/ - [A-Z]$/, ""), kind: "class", source: "Blackbaud", color: 4 });
  }
  return out;
}
function teamEvents(cal, from, to) {
  return expandEvents(cal, from, to).map((e) => {
    let { start, end, allDay } = e;
    // Midnight-to-midnight items are really all-day notes; zero-length items get a game-length block.
    const st = new Date(start);
    if (!allDay && Date.parse(end) - Date.parse(start) >= 86_400_000 && st.getHours() === 0 && st.getMinutes() === 0) {
      allDay = true; start = localDate(new Date(start)); end = localDate(new Date(Date.parse(start + "T12:00:00") + 86_400_000));
    } else if (!allDay && Date.parse(end) <= Date.parse(start)) end = new Date(Date.parse(start) + 90 * 60_000).toISOString();
    const arrival = (e.description.match(/Arrival Time:\s*([0-9:]+\s*[AP]M)/i) || [])[1] || "";
    const m = e.title.match(/^(.*?)\s+(vs\.?|at|@)\s+(.+)$/i);
    return { ...e, start, end, allDay, source: "TeamSnap", color: 2, kind: "team", team: m ? m[1] : e.title.split(" - ")[0], opponent: m ? m[3] : "", home: m ? !/^(at|@)$/i.test(m[2]) : null, isGame: Boolean(m), arrival };
  });
}
async function teamsnap() {
  const cfg = await getConfig();
  const urls = cfg.googleIcal.filter(isTeamSnap);
  if (!urls.length) return { connected: false, events: [] };
  const now = new Date();
  const events = [];
  for (const u of urls) events.push(...teamEvents(parseIcs(await fetchFeed(u)), new Date(now.getTime() - 21 * 86_400_000), new Date(now.getTime() + 180 * 86_400_000)));
  events.sort((a, b) => a.start.localeCompare(b.start));
  let rsvp = { connected: false };
  if (cfg.teamsnapToken) {
    try { rsvp = await teamsnapRsvpState(events); } catch (e) { rsvp = { connected: true, error: e.message }; }
  }
  const counts = {};
  for (const e of events) counts[e.team] = (counts[e.team] || 0) + 1;
  return { connected: true, team: Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "My team", events, rsvp: { connected: rsvp.connected, error: rsvp.error, member: rsvp.member } };
}

// ---------- TeamSnap API (sign-in + RSVPs) ----------
// Collection+JSON API at api.teamsnap.com/v3. RSVP status codes: 1 yes, 0 no, 2 maybe.
const TS_API = "https://api.teamsnap.com/v3";
const TS_AUTH = "https://auth.teamsnap.com";
const tsObj = (item) => Object.fromEntries((item?.data ?? []).map((d) => [d.name, d.value]));
async function ts(pathOrUrl, opts = {}) {
  const { teamsnapToken } = await getConfig();
  const r = await fetch(pathOrUrl.startsWith("http") ? pathOrUrl : TS_API + pathOrUrl, {
    ...opts, headers: { authorization: `Bearer ${teamsnapToken}`, accept: "application/vnd.collection+json, application/json", ...(opts.headers || {}) }, signal: AbortSignal.timeout(15000),
  });
  const text = await r.text();
  if (r.status === 401) throw new Error("TeamSnap sign-in expired. Sign in again.");
  if (!r.ok) throw new Error(`TeamSnap ${r.status}: ${text.slice(0, 160)}`);
  const j = text ? JSON.parse(text) : {};
  return (j.collection?.items ?? []).map(tsObj);
}
const tsCache = { at: 0, data: null };
async function tsAccount() {
  if (tsCache.data && Date.now() - tsCache.at < 30 * 60_000) return tsCache.data;
  const [me] = await ts("/me");
  const teams = await ts(`/teams/search?user_id=${me.id}`);
  const members = [];
  for (const t of teams) for (const m of await ts(`/members/search?user_id=${me.id}&team_id=${t.id}`)) members.push({ ...m, teamName: t.name });
  tsCache.data = { me, teams, members };
  tsCache.at = Date.now();
  return tsCache.data;
}
const rsvpCache = { at: 0, map: null };
/** Adds rsvp {status, availabilityId, eventId, memberId} to feed events. */
async function teamsnapRsvpState(events) {
  const { members } = await tsAccount();
  if (!members.length) return { connected: true, error: "No TeamSnap member found for your account" };
  if (!rsvpCache.map || Date.now() - rsvpCache.at > 2 * 60_000) {
    const map = new Map();
    for (const m of members) for (const a of await ts(`/availabilities/search?member_id=${m.id}`)) map.set(String(a.event_id), { availabilityId: a.id, status: a.status_code ?? null, memberId: m.id, memberName: [m.first_name, m.last_name].filter(Boolean).join(" ") });
    rsvpCache.map = map; rsvpCache.at = Date.now();
  }
  for (const e of events) {
    // TeamSnap feed UIDs look like "<teamId>-<eventId>"
    const eventId = String(e.id || "").split("|")[0].split("-").pop();
    const a = rsvpCache.map.get(eventId);
    if (a) e.rsvp = { ...a, eventId };
  }
  const m = members[0];
  return { connected: true, member: [m.first_name, m.last_name].filter(Boolean).join(" ") };
}
async function setRsvp(availabilityId, status) {
  const code = { yes: 1, no: 0, maybe: 2 }[status];
  if (code === undefined) throw new Error("Pick yes, no or maybe");
  const body = JSON.stringify({ template: { data: [{ name: "status_code", value: code }] } });
  await ts(`/availabilities/${availabilityId}`, { method: "PATCH", headers: { "content-type": "application/vnd.collection+json" }, body });
  for (const v of rsvpCache.map?.values() ?? []) if (String(v.availabilityId) === String(availabilityId)) v.status = code;
  return code;
}
async function teamsnapExchange(code) {
  const cfg = await getConfig(), app = cfg.teamsnapApp;
  if (!app.clientId || !app.clientSecret) throw new Error("Add your TeamSnap app's Client ID and Secret first");
  const r = await fetch(`${TS_AUTH}/oauth/token`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({ client_id: app.clientId, client_secret: app.clientSecret, redirect_uri: app.redirect, code, grant_type: "authorization_code" }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(`TeamSnap sign-in failed: ${j.error_description || j.error || r.status}`);
  cfg.teamsnapToken = j.access_token;
  await writeJson(CONFIG, cfg);
  tsCache.data = null; rsvpCache.map = null;
}

// ---------- Blackbaud assignments ----------
function kindOf(title) {
  if (/\b(hw|homework|prep|prepare|preparing|study for|review for|practice)\b/i.test(title)) return "homework";
  if (/\b(test|exam|quiz|midterm|final exam|assessment|evaluaci[oó]n)\b/i.test(title)) return "test";
  if (/\b(project|essay|paper|presentation|report|lab)\b/i.test(title)) return "project";
  return "homework";
}
const localDate = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

/** Links a teacher pasted into the instructions (the feed carries no attachments). */
function linksIn(text) {
  const seen = new Set(), out = [];
  for (const m of String(text).matchAll(/https?:\/\/[^\s<>"')\]]+/g)) {
    const url = m[0].replace(/[.,;:!?]+$/, "");
    if (seen.has(url)) continue;
    seen.add(url);
    let host = "";
    try { host = new URL(url).hostname.replace(/^www\./, ""); } catch { continue; }
    const kind = /docs\.google\.com\/document/.test(url) ? "Google Doc" : /docs\.google\.com\/presentation/.test(url) ? "Google Slides"
      : /docs\.google\.com\/spreadsheets/.test(url) ? "Google Sheet" : /docs\.google\.com\/forms|forms\.gle/.test(url) ? "Google Form"
      : /drive\.google\.com/.test(url) ? "Google Drive" : /youtube\.com|youtu\.be/.test(url) ? "YouTube" : /\.pdf(\?|$)/i.test(url) ? "PDF" : host;
    out.push({ url, kind });
  }
  return out;
}

async function assignments() {
  const cfg = await getConfig();
  if (!cfg.blackbaudIcal) return { connected: false, assignments: [] };
  const cal = parseIcs(await fetchFeed(cfg.blackbaudIcal));
  const list = [];
  for (const e of cal.events) {
    const summary = e.summary.trim();
    const sep = summary.indexOf(": ");
    if (sep <= 0 || /\([^()]*\bschool\)\s*$/i.test(summary)) continue; // class meetings & school-wide events
    const cls = summary.slice(0, sep).trim(), title = summary.slice(sep + 2).trim();
    // Assignments are due at their end; all-day DTEND is exclusive.
    let due, time = null;
    if (e.allDay) {
      const d = new Date(`${(e.endDate || e.startDate)}T12:00:00Z`);
      if (e.endDate) d.setUTCDate(d.getUTCDate() - 1);
      due = d.toISOString().slice(0, 10);
    } else {
      const at = new Date(e.end || e.start);
      due = localDate(at);
      time = at.toISOString();
    }
    const details = e.description.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
    list.push({ id: e.uid || `${cls}|${title}|${due}`, cls, title, due, time, kind: kindOf(title), details, links: linksIn(e.description), assigned: e.startDate || (e.start ? localDate(new Date(e.start)) : null) });
  }
  list.sort((a, b) => a.due.localeCompare(b.due) || String(a.time).localeCompare(String(b.time)));
  // Real turned-in status, synced from the Assignment Center while you're signed in.
  const st = await readJson(BB_STATUS, { at: null, items: {} });
  for (const a of list) {
    const v = st.items[bbKey(a.cls, a.title, a.due)] ?? st.items[bbKey(a.cls, a.title, "")];
    if (v !== undefined) a.bbStatus = v;
  }
  return { connected: true, assignments: list, statusAt: st.at };
}

// ---------- Blackbaud Assignment Center status ----------
// The calendar feed has no turned-in status. The Assignment Center does, but only
// inside your signed-in session, so the "Sync" bookmark (run on myschoolapp.com)
// posts the statuses here. -1 to do, 0 in progress, 1 completed, 2 graded, 4 overdue.
const BB_STATUS = path.join(DATA, "blackbaud-status.json");
// Any school's Blackbaud site (https://<school>.myschoolapp.com) may post statuses.
const isBbOrigin = (o) => /^https:\/\/[a-z0-9-]+\.myschoolapp\.com$/i.test(String(o || ""));
const bbNorm = (t) => String(t).replace(/<[^>]+>/g, "").replace(/&nbsp;|\u00a0/g, " ")
  .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/\s+/g, " ").trim().toLowerCase();
const bbKey = (cls, title, due) => `${bbNorm(cls)}|${bbNorm(title)}|${due}`;
function bbDue(s) { // "12/11/2026 9:30 AM" -> "2026-12-11"
  const m = String(s).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  return m ? `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}` : "";
}
async function saveBlackbaudStatus(items) {
  if (!Array.isArray(items) || !items.length) throw new Error("No assignments came from Blackbaud");
  const out = {};
  const seen = new Map();
  for (const it of items) {
    const status = Number(it.status);
    if (!Number.isFinite(status)) continue;
    out[bbKey(it.cls, it.title, bbDue(it.due))] = status;
    const k = bbKey(it.cls, it.title, "");
    seen.set(k, seen.has(k) ? null : status); // date-less key only when the title is unique
  }
  for (const [k, v] of seen) if (v !== null) out[k] = v;
  await writeJson(BB_STATUS, { at: new Date().toISOString(), items: out });
  return Object.keys(out).length;
}

// ---------- pro sports (ESPN public API) ----------
const ESPN = "https://site.api.espn.com/apis/site/v2/sports";
const LEAGUES = [["basketball", "nba"], ["football", "nfl"], ["baseball", "mlb"], ["hockey", "nhl"], ["basketball", "wnba"], ["soccer", "usa.1"]];
let teamIndex = null;
async function espn(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`ESPN ${r.status}`);
  return r.json();
}
async function findTeam(name) {
  if (!teamIndex) {
    const lists = await Promise.all(LEAGUES.map(async ([sport, league]) => {
      try {
        const d = await espn(`${ESPN}/${sport}/${league}/teams`);
        return (d.sports?.[0]?.leagues?.[0]?.teams ?? []).map(({ team: t }) => ({ sport, league, id: String(t.id), name: t.displayName, logo: t.logos?.[0]?.href, words: [t.displayName, t.name, t.location, t.abbreviation].filter(Boolean).map((w) => w.toLowerCase()) }));
      } catch { return []; }
    }));
    teamIndex = lists.flat();
  }
  const q = name.toLowerCase().trim();
  return teamIndex.find((t) => t.words.includes(q)) || teamIndex.find((t) => t.words.some((w) => w.includes(q) || q.includes(w)));
}
const sportsCache = { at: 0, data: null };
async function sports() {
  if (sportsCache.data && Date.now() - sportsCache.at < 120_000) return sportsCache.data;
  const cfg = await getConfig();
  const teams = await Promise.all(cfg.teams.map(async (name) => {
    try {
      const t = await findTeam(name);
      if (!t) return { name, error: "Team not found" };
      const s = await espn(`${ESPN}/${t.sport}/${t.league}/teams/${t.id}/schedule`);
      const games = (s.events ?? []).map((e) => {
        const c = e.competitions?.[0];
        const us = c?.competitors?.find((x) => String(x.team?.id) === t.id);
        const them = c?.competitors?.find((x) => x !== us);
        const st = c?.status?.type ?? {};
        const sc = (x) => (typeof x?.score === "object" ? x.score.displayValue : x?.score) ?? null;
        return { when: e.date, final: Boolean(st.completed), detail: st.shortDetail ?? "", home: us?.homeAway === "home", opponent: them?.team?.displayName ?? "?", opponentLogo: them?.team?.logos?.[0]?.href, us: sc(us), them: sc(them), won: typeof us?.winner === "boolean" ? us.winner : null, tv: (c?.broadcasts ?? []).map((b) => b.media?.shortName).filter(Boolean).join(", ") };
      });
      const now = Date.now();
      return { name: t.name, league: t.league.toUpperCase(), logo: t.logo, record: s.team?.recordSummary, recent: games.filter((g) => g.final).slice(-3).reverse(), upcoming: games.filter((g) => !g.final && Date.parse(g.when) > now - 4 * 3600_000).slice(0, 4) };
    } catch (e) { return { name, error: e.message }; }
  }));
  sportsCache.data = { teams };
  sportsCache.at = Date.now();
  return sportsCache.data;
}

// ---------- HTTP ----------
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };
const send = (res, code, body, type = "application/json") => {
  res.writeHead(code, { "content-type": type, "cache-control": "no-store" });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};
const body = (req) => new Promise((ok, bad) => {
  let s = ""; req.on("data", (c) => { s += c; if (s.length > 5e6) req.destroy(); });
  req.on("end", () => { try { ok(s ? JSON.parse(s) : {}); } catch (e) { bad(e); } });
});

const handler = async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  try {
    if (url.pathname === "/api/blackbaud/status") {
      // Only the Blackbaud site (the sync bookmark) or this computer may post statuses.
      const origin = req.headers.origin;
      if (origin && !isBbOrigin(origin) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return send(res, 403, { error: "Not allowed" });
      if (isBbOrigin(origin)) {
        res.setHeader("access-control-allow-origin", origin);
        res.setHeader("access-control-allow-methods", "POST");
        res.setHeader("access-control-allow-headers", "content-type");
        res.setHeader("access-control-allow-private-network", "true");
      }
      if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
      if (req.method !== "POST") return send(res, 405, { error: "POST only" });
      if (/urlencoded/.test(req.headers["content-type"] || "")) {
        // The sync bookmark submits a form (a page navigation, which browsers allow), then lands on School.
        const raw = await new Promise((ok) => { let t = ""; req.on("data", (c) => { t += c; if (t.length > 5e6) req.destroy(); }); req.on("end", () => ok(t)); });
        let n = 0, err = "";
        try { n = await saveBlackbaudStatus(JSON.parse(new URLSearchParams(raw).get("payload") || "{}").items); } catch (e) { err = e.message; }
        res.writeHead(303, { location: err ? `/?syncError=${encodeURIComponent(err)}` : `/?synced=${n}` }); return res.end();
      }
      const b = await body(req);
      return send(res, 200, { ok: true, saved: await saveBlackbaudStatus(b.items) });
    }
    if (url.pathname === "/api/status") {
      const c = await getConfig();
      return send(res, 200, {
        google: c.googleIcal.filter((u) => !isTeamSnap(u) && !isSchoolFeed(u, c) && !isBlackbaudCalendar(u)).length, schoolSchedule: c.googleIcal.some((u) => isBlackbaudCalendar(u) && !isSchoolFeed(u, c)), blackbaud: Boolean(c.blackbaudIcal), teamsnap: c.googleIcal.some(isTeamSnap), teamsnapApi: { signedIn: Boolean(c.teamsnapToken), hasApp: Boolean(c.teamsnapApp.clientId && c.teamsnapApp.clientSecret), clientId: c.teamsnapApp.clientId, redirect: c.teamsnapApp.redirect || "urn:ietf:wg:oauth:2.0:oob" }, teams: c.teams, timezone: TZ,
        name: c.name, schoolHost: schoolHost(c), location: c.location?.name ?? "", claudeGoogle: { on: c.useClaudeGoogle, ok: Boolean(google.at) && !google.error, at: google.at, error: google.error, running: google.running },
      });
    }
    if (url.pathname === "/api/calendar") {
      const from = url.searchParams.get("from"), to = url.searchParams.get("to");
      return send(res, 200, await calendarEvents(new Date(from), new Date(to)));
    }
    if (url.pathname === "/api/assignments") return send(res, 200, await assignments());
    if (url.pathname === "/api/sports") return send(res, 200, await sports());
    if (url.pathname === "/api/teamsnap") return send(res, 200, await teamsnap());
    if (url.pathname === "/api/teamsnap/rsvp" && req.method === "POST") {
      const b = await body(req);
      return send(res, 200, { ok: true, status: await setRsvp(b.availabilityId, b.status) });
    }
    if (url.pathname === "/teamsnap/login") {
      const c = await getConfig();
      if (!c.teamsnapApp.clientId) return send(res, 400, "Add your TeamSnap Client ID first", "text/plain");
      const q = new URLSearchParams({ client_id: c.teamsnapApp.clientId, redirect_uri: c.teamsnapApp.redirect, response_type: "code", scope: "read write" });
      res.writeHead(302, { location: `${TS_AUTH}/oauth/authorize?${q}` }); return res.end();
    }
    if (url.pathname === "/teamsnap/callback") {
      const code = url.searchParams.get("code");
      try {
        if (!code) throw new Error(url.searchParams.get("error_description") || url.searchParams.get("error") || "No sign-in code came back");
        await teamsnapExchange(code);
        res.writeHead(302, { location: "/?connected=teamsnap" }); return res.end();
      } catch (e) { return send(res, 400, `<p style="font:16px system-ui;padding:40px">${String(e.message).replace(/</g, "&lt;")}</p><p style="font:16px system-ui;padding:0 40px"><a href="/">Back to the planner</a></p>`, "text/html"); }
    }
    if (url.pathname === "/api/teamsnap/code" && req.method === "POST") {
      const b = await body(req);
      let code = String(b.code || "").trim();
      try { const u = new URL(code); code = u.searchParams.get("code") || code; } catch { /* plain code */ }
      await teamsnapExchange(code);
      return send(res, 200, { ok: true });
    }
    if (url.pathname === "/api/weather") return send(res, 200, await weather());
    if (url.pathname === "/api/google") {
      if (req.method === "POST") { refreshGoogle(); return send(res, 200, { ok: true, running: true }); }
      return send(res, 200, { unread: google.unread, at: google.at, error: google.error, running: google.running });
    }
    if (url.pathname === "/api/store") {
      if (req.method === "PUT") { await writeJson(STORE, await body(req)); return send(res, 200, { ok: true }); }
      return send(res, 200, await readJson(STORE, {}));
    }
    if (url.pathname === "/api/settings" && req.method === "POST") {
      const b = await body(req), c = await getConfig();
      if (typeof b.addGoogleIcal === "string" && /^(https?|webcal):\/\//i.test(b.addGoogleIcal.trim())) {
        await fetchFeed(b.addGoogleIcal); // validate before saving
        c.googleIcal = [...new Set([...c.googleIcal, b.addGoogleIcal.trim()])];
      }
      if (b.clearGoogle) c.googleIcal = [];
      if (typeof b.blackbaudIcal === "string" && b.blackbaudIcal.trim()) { await fetchFeed(b.blackbaudIcal); c.blackbaudIcal = b.blackbaudIcal.trim(); }
      if (typeof b.city === "string" && b.city.trim()) {
        const g = await (await fetch(`https://geocoding-api.open-meteo.com/v1/search?count=1&name=${encodeURIComponent(b.city.trim())}`)).json();
        const hit = g.results?.[0];
        if (!hit) throw new Error(`Couldn't find "${b.city.trim()}"`);
        c.location = { name: hit.name, lat: hit.latitude, lon: hit.longitude };
        weatherCache.data = null;
      }
      if (b.teamsnapApp && typeof b.teamsnapApp === "object") {
        const a = b.teamsnapApp;
        c.teamsnapApp = {
          clientId: String(a.clientId ?? c.teamsnapApp.clientId).trim(),
          clientSecret: a.clientSecret ? String(a.clientSecret).trim() : c.teamsnapApp.clientSecret,
          redirect: String(a.redirect || c.teamsnapApp.redirect || "urn:ietf:wg:oauth:2.0:oob").trim(),
        };
      }
      if (b.teamsnapSignOut) { c.teamsnapToken = ""; tsCache.data = null; rsvpCache.map = null; }
      if (typeof b.name === "string") c.name = b.name.trim().slice(0, 40);
      if (Array.isArray(b.teams)) { c.teams = b.teams.map(String).map((s) => s.trim()).filter(Boolean); sportsCache.data = null; }
      await writeJson(CONFIG, c);
      return send(res, 200, { ok: true });
    }
    // static
    let p = path.normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, "");
    if (p === "/" || p === "\\") p = "/index.html";
    const file = path.join(HERE, "public", p);
    if (!file.startsWith(path.join(HERE, "public")) || !existsSync(file)) return send(res, 404, "Not found", "text/plain");
    return send(res, 200, await readFile(file), TYPES[path.extname(file)] || "application/octet-stream");
  } catch (e) {
    return send(res, 500, { error: e.message });
  }
};
// Only this computer can reach it: IPv4 and IPv6 loopback, never the network.
http.createServer(handler).listen(PORT, "127.0.0.1", () => console.log(`Daily Planner running at http://localhost:${PORT}`));
http.createServer(handler).listen(PORT, "::1").on("error", () => {});
