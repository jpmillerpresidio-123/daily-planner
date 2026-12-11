// Small iCalendar parser with recurring-event expansion (RRULE, EXDATE,
// RECURRENCE-ID overrides) and TZID support via Intl. Enough for Google
// Calendar secret-address feeds and Blackbaud assignment feeds.

const unescapeText = (s) => s
  .replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/ /g, " ").trim();

const SYS_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
const validTz = (tz) => { try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return tz; } catch { return SYS_TZ; } };

function tzOffset(ms, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - ms;
}
/** Wall-clock time in tz → epoch ms. */
function zoned(y, mo, d, h, mi, s, tz) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  let ms = guess - tzOffset(guess, tz);
  ms = guess - tzOffset(ms, tz);
  return ms;
}

/** Parses a DATE / DATE-TIME property into parts. */
function parseWhen(prop) {
  if (!prop) return null;
  const v = prop.value.trim();
  const tzid = prop.params.TZID?.replace(/^"|"$/g, "");
  let m = v.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) return { allDay: true, y: +m[1], mo: +m[2], d: +m[3], h: 0, mi: 0, s: 0 };
  m = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
  if (!m) return null;
  return { allDay: false, y: +m[1], mo: +m[2], d: +m[3], h: +m[4], mi: +m[5], s: +m[6], utc: Boolean(m[7]), tz: m[7] ? "UTC" : validTz(tzid || SYS_TZ) };
}
const instant = (p) => (p.allDay ? Date.UTC(p.y, p.mo - 1, p.d) : p.utc ? Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) : zoned(p.y, p.mo, p.d, p.h, p.mi, p.s, p.tz));
const ymd = (p) => `${p.y}-${String(p.mo).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;

function splitLine(line) {
  let q = false, i = 0;
  for (; i < line.length; i++) { if (line[i] === '"') q = !q; else if (line[i] === ":" && !q) break; }
  const [name, ...rawParams] = line.slice(0, i).split(";");
  const params = {};
  for (const p of rawParams) { const j = p.indexOf("="); if (j > 0) params[p.slice(0, j).toUpperCase()] = p.slice(j + 1); }
  return { name: name.toUpperCase(), params, value: line.slice(i + 1) };
}

export function parseIcs(text) {
  const lines = text.replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
  const cal = { name: "", events: [] };
  let cur = null, depth = 0;
  for (const line of lines) {
    if (!line) continue;
    if (line === "BEGIN:VEVENT") { cur = { props: {}, exdate: [] }; continue; }
    if (line === "END:VEVENT") { if (cur) cal.events.push(finish(cur)); cur = null; continue; }
    if (line.startsWith("BEGIN:")) { if (cur) depth++; continue; } // VALARM etc. inside an event
    if (line.startsWith("END:")) { if (cur) depth--; continue; }
    const p = splitLine(line);
    if (!cur) { if (p.name === "X-WR-CALNAME") cal.name = unescapeText(p.value); continue; }
    if (depth > 0) continue; // inside VALARM etc.
    if (p.name === "EXDATE") { for (const v of p.value.split(",")) cur.exdate.push({ params: p.params, value: v }); continue; }
    cur.props[p.name] = p;
  }
  cal.events = cal.events.filter((e) => e.startParts && e.status !== "CANCELLED");
  return cal;
}

function finish({ props: f, exdate }) {
  const sp = parseWhen(f.DTSTART);
  let ep = parseWhen(f.DTEND);
  const e = {
    uid: f.UID?.value ?? "", summary: unescapeText(f.SUMMARY?.value ?? "(No title)"), description: unescapeText(f.DESCRIPTION?.value ?? ""),
    location: unescapeText(f.LOCATION?.value ?? ""), status: (f.STATUS?.value ?? "").toUpperCase(), startParts: sp, endParts: ep,
    rrule: f.RRULE ? Object.fromEntries(f.RRULE.value.split(";").map((kv) => kv.split("=")).map(([k, v]) => [k.toUpperCase(), v])) : null,
    exdates: new Set(exdate.map((x) => parseWhen(x)).filter(Boolean).map(instant)),
    recurrenceId: f["RECURRENCE-ID"] ? instant(parseWhen(f["RECURRENCE-ID"])) : null,
  };
  if (!sp) return e;
  e.allDay = sp.allDay;
  const s = instant(sp);
  let end = ep ? instant(ep) : s + (sp.allDay ? 86_400_000 : 3600_000);
  if (!ep && f.DURATION) {
    const m = f.DURATION.value.match(/P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?/);
    if (m) end = s + ((+m[1] || 0) * 7 * 86400 + (+m[2] || 0) * 86400 + (+m[3] || 0) * 3600 + (+m[4] || 0) * 60) * 1000;
  }
  e.duration = Math.max(0, end - s);
  if (sp.allDay) { e.startDate = ymd(sp); e.endDate = ep ? ymd(ep) : null; }
  else { e.start = new Date(s).toISOString(); e.end = new Date(end).toISOString(); }
  return e;
}

const DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const addDays = (dt, n) => new Date(dt.getTime() + n * 86_400_000);
const dateOf = (p) => new Date(Date.UTC(p.y, p.mo - 1, p.d));

function occurrence(e, dt) {
  const p = { ...e.startParts, y: dt.getUTCFullYear(), mo: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
  return instant(p);
}

function out(e, startMs) {
  const base = { id: `${e.uid}|${startMs}`, title: e.summary, location: e.location, description: e.description, allDay: e.allDay };
  if (e.allDay) {
    const days = Math.max(1, Math.round(e.duration / 86_400_000));
    return { ...base, start: new Date(startMs).toISOString().slice(0, 10), end: new Date(startMs + days * 86_400_000).toISOString().slice(0, 10) };
  }
  return { ...base, start: new Date(startMs).toISOString(), end: new Date(startMs + e.duration).toISOString() };
}

/** Candidate dates for one rule period. */
function monthDays(y, m, r, startDay) {
  const dim = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  if (r.BYDAY) {
    const res = [];
    for (const tok of r.BYDAY.split(",")) {
      const mm = tok.match(/^([+-]?\d+)?([A-Z]{2})$/);
      if (!mm) continue;
      const wd = DAYS.indexOf(mm[2]);
      const all = [];
      for (let d = 1; d <= dim; d++) if (new Date(Date.UTC(y, m, d)).getUTCDay() === wd) all.push(d);
      if (mm[1]) { const n = +mm[1]; const pick = n > 0 ? all[n - 1] : all[all.length + n]; if (pick) res.push(pick); }
      else res.push(...all);
    }
    return res.sort((a, b) => a - b);
  }
  if (r.BYMONTHDAY) return r.BYMONTHDAY.split(",").map(Number).map((n) => (n < 0 ? dim + 1 + n : n)).filter((n) => n >= 1 && n <= dim).sort((a, b) => a - b);
  return startDay <= dim ? [startDay] : [];
}

function* candidates(e) {
  const r = e.rrule, start = dateOf(e.startParts), interval = Math.max(1, +r.INTERVAL || 1);
  const freq = r.FREQ;
  if (freq === "DAILY") {
    const by = r.BYDAY ? new Set(r.BYDAY.split(",").map((t) => DAYS.indexOf(t.slice(-2)))) : null;
    for (let dt = start; ; dt = addDays(dt, interval)) if (!by || by.has(dt.getUTCDay())) yield dt;
  } else if (freq === "WEEKLY") {
    const wd = (r.BYDAY ? r.BYDAY.split(",").map((t) => DAYS.indexOf(t.slice(-2))) : [start.getUTCDay()]).map((d) => (d + 6) % 7).sort((a, b) => a - b);
    const weekStart = addDays(start, -((start.getUTCDay() + 6) % 7));
    for (let w = 0; ; w += interval) for (const off of wd) { const dt = addDays(weekStart, w * 7 + off); if (dt >= start) yield dt; }
  } else if (freq === "MONTHLY") {
    for (let k = 0; ; k += interval) {
      const y = start.getUTCFullYear() + Math.floor((start.getUTCMonth() + k) / 12), m = (start.getUTCMonth() + k) % 12;
      for (const d of monthDays(y, m, r, start.getUTCDate())) { const dt = new Date(Date.UTC(y, m, d)); if (dt >= start) yield dt; }
    }
  } else if (freq === "YEARLY") {
    const months = r.BYMONTH ? r.BYMONTH.split(",").map((n) => +n - 1) : [start.getUTCMonth()];
    for (let k = 0; ; k += interval) {
      const y = start.getUTCFullYear() + k;
      for (const m of months) for (const d of (r.BYDAY || r.BYMONTHDAY ? monthDays(y, m, r, start.getUTCDate()) : monthDays(y, m, {}, start.getUTCDate()))) {
        const dt = new Date(Date.UTC(y, m, d)); if (dt >= start) yield dt;
      }
    }
  } else yield start;
}

/** Every event occurrence overlapping [from, to). */
export function expandEvents(cal, from, to) {
  const lo = from.getTime(), hi = to.getTime();
  const overrides = new Map();
  for (const e of cal.events) if (e.recurrenceId != null) (overrides.get(e.uid) ?? overrides.set(e.uid, new Set()).get(e.uid)).add(e.recurrenceId);
  const res = [];
  const inWindow = (s, dur) => s < hi && s + Math.max(dur, 1) > lo;
  for (const e of cal.events) {
    if (!e.rrule || e.recurrenceId != null) {
      const s = instant(e.startParts);
      if (inWindow(s, e.duration)) res.push(out(e, s));
      continue;
    }
    const until = e.rrule.UNTIL ? instant(parseWhen({ value: e.rrule.UNTIL, params: {} })) : Infinity;
    const count = e.rrule.COUNT ? +e.rrule.COUNT : Infinity;
    const skip = overrides.get(e.uid);
    let n = 0, guard = 0;
    for (const dt of candidates(e)) {
      if (++guard > 50_000) break;
      const s = occurrence(e, dt);
      if (s > until || n >= count || s >= hi) break;
      n++;
      if (e.exdates.has(s) || skip?.has(s)) continue;
      if (inWindow(s, e.duration)) res.push(out(e, s));
    }
  }
  return res.sort((a, b) => a.start.localeCompare(b.start));
}
