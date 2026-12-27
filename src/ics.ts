// A calendar's iCal (.ics) text read into events, for an agent's Calendar tool (N6 of the 27 Nov agents plan): the
// secret iCal address Google, Outlook and Apple give is fetched by TOMLIN, never by the model, and only the events of
// the next few days are handed on, as plain lines. Read-only: nothing here writes to a calendar or answers an invite.
// Read: VEVENT's DTSTART, DTEND (or DURATION), SUMMARY, LOCATION, all-day dates, and RRULE for daily, weekly, monthly
// and yearly repeats (INTERVAL, COUNT, UNTIL, weekly BYDAY and WKST, monthly BYMONTH), with EXDATE, and a meeting of a
// series moved or cancelled (a VEVENT with its UID and RECURRENCE-ID). Any other repeat gives its first date only,
// and says so. Times are shown on this PC's clock: a UTC time ("Z") and a time with a TZID that Intl knows are turned
// into this PC's time, as are Outlook's Windows names and the old "/mozilla.org/.../Europe/London" form; a TZID it does
// not know but the calendar's own VTIMEZONE defines is read on that VTIMEZONE's clock; one it does not know at all
// is taken as this PC's own time, and its line says so. A repeat is
// walked on the clock it was written in (its TZID, or UTC), so a weekly call made in New York keeps its New York day and
// hour across either place's summer time. Plain parts, tested in test/ics.test.ts.

import { createHash } from 'node:crypto';

export interface CalEvent {
  /** Start and end in ms (an all-day event: local midnight to midnight). */
  start: number;
  end: number;
  allDay: boolean;
  summary: string;
  location: string;
  /** A repeat this reader does not follow (only its first date is given). */
  odd?: boolean;
  /** wkst: the day weeks start on (0 Sunday to 6 Saturday; iCal's default is Monday). byMonth: months 0-11, for MONTHLY. */
  rule?: { freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY'; interval: number; count?: number; until?: number; byDay?: number[]; wkst?: number; byMonth?: number[] };
  except: number[];
  /** Days cancelled by a date EXDATE on a timed series ("y-m-d" on the series' clock, month 0-11): that day's meeting. */
  exceptDays?: string[];
  /** A TZID nothing here knows: its start is taken as this PC's own time, and its line says so. */
  unknownZone?: string;
  /** The clock its start was written on: 'UTC', a TZID Intl knows, or none (this PC's own clock). */
  zone?: string;
}

/** The text's lines with folded lines joined (a line that starts with a space or tab carries on the one above). */
export function unfold(text: string): string[] {
  return text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n');
}

/** A property line as name, parameters and value: "DTSTART;TZID=Europe/London:20261127T090000". */
export function propOf(line: string): { name: string; params: Record<string, string>; value: string } | null {
  // The value starts at the first ":" not inside a quoted parameter.
  let q = false;
  let at = -1;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') q = !q;
    else if (line[i] === ':' && !q) { at = i; break; }
  }
  if (at < 0) return null;
  const [name, ...ps] = line.slice(0, at).split(';');
  const params: Record<string, string> = {};
  for (const p of ps) {
    const e = p.indexOf('=');
    if (e > 0) params[p.slice(0, e).toUpperCase()] = p.slice(e + 1).replace(/^"|"$/g, '');
  }
  return { name: name.toUpperCase(), params, value: line.slice(at + 1) };
}

/** iCal's escapes: \n, \, \; \\ . */
export const unescapeText = (s: string): string => s.replace(/\\([nN,;\\])/g, (_, c: string) => (c === 'n' || c === 'N' ? ' ' : c)).replace(/\s+/g, ' ').trim();

/** One formatter per zone (null: Intl does not know it), made once: making one costs far more than using it (IC1). */
const fmts = new Map<string, Intl.DateTimeFormat | null>();
function fmtOf(tz: string): Intl.DateTimeFormat | null {
  let f = fmts.get(tz);
  if (f === undefined) {
    try {
      f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch {
      f = null;
    }
    // A file made to hold the app with a new name on every line cannot grow this without end.
    if (fmts.size >= 500) fmts.clear();
    fmts.set(tz, f);
  }
  return f;
}

/** The offset in ms of time zone `tz` at UTC time `utc` (local = utc + offset), or null when Intl does not know it. */
function offsetOf(tz: string, utc: number): number | null {
  const own = ownZones.get(tz);
  if (own) return ownOffset(own, utc);
  const f = fmtOf(tz);
  if (!f) return null;
  const p: Record<string, string> = {};
  for (const x of f.formatToParts(new Date(utc))) p[x.type] = x.value;
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour) % 24, Number(p.minute), Number(p.second));
  return asUtc - Math.floor(utc / 1000) * 1000;
}

/**
 * A zone that only a calendar's own VTIMEZONE defines (Outlook's "Customized Time Zone", a made-up name): each of its
 * STANDARD and DAYLIGHT parts, the offset it brings in (`to`, ms) at its wall time on the clock before (`from`), once or
 * each year (a yearly RRULE with BYMONTH and BYDAY such as -1SU, or BYMONTHDAY). Kept by a mark of its definition.
 */
interface OwnPart { to: number; from: number; y: number; mo: number; d: number; h: number; mi: number; s: number; yearly: boolean; month?: number; nth?: number; dow?: number; monthDay?: number; until?: number }
const ownZones = new Map<string, OwnPart[]>();

/** "+0100", "-0500", "+053000" as ms, or null. */
function offsetMs(v: string | undefined): number | null {
  const m = /^([+-])(\d{2})(\d{2})(\d{2})?$/.exec((v ?? '').trim());
  if (!m || Number(m[2]) > 23 || Number(m[3]) > 59) return null;
  const ms = ((Number(m[2]) * 60 + Number(m[3])) * 60 + Number(m[4] ?? 0)) * 1000;
  return m[1] === '-' ? -ms : ms;
}

/** The day of month of the `nth` weekday `dow` of month `mo` (-1: the last), or null when there is none. */
function nthDay(y: number, mo: number, nth: number, dow: number): number | null {
  const last = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
  const d = nth > 0
    ? 1 + ((dow - new Date(Date.UTC(y, mo, 1)).getUTCDay() + 7) % 7) + (nth - 1) * 7
    : last - ((new Date(Date.UTC(y, mo, last)).getUTCDay() - dow + 7) % 7) + (nth + 1) * 7;
  return d >= 1 && d <= last ? d : null;
}

/** The offset of an own zone at UTC time `utc`: that of its last change at or before it. */
function ownOffset(parts: OwnPart[], utc: number): number {
  const year = new Date(utc).getUTCFullYear();
  let best: { at: number; to: number } | null = null;
  let first: { at: number; from: number } | null = null;
  for (const p of parts) {
    const ats: number[] = [];
    if (!p.yearly) ats.push(Date.UTC(p.y, p.mo, p.d, p.h, p.mi, p.s) - p.from);
    else for (let y = Math.max(p.y, year - 1); y <= year + 1; y++) {
      const mo = p.month ?? p.mo;
      const d = p.nth !== undefined && p.dow !== undefined ? nthDay(y, mo, p.nth, p.dow) : p.monthDay ?? p.d;
      if (d === null || new Date(Date.UTC(y, mo, d)).getUTCDate() !== d) continue;
      const at = Date.UTC(y, mo, d, p.h, p.mi, p.s) - p.from;
      if (p.until === undefined || at <= p.until) ats.push(at);
    }
    for (const at of ats) {
      if (at <= utc && (!best || at > best.at)) best = { at, to: p.to };
      if (!first || at < first.at) first = { at, from: p.from };
    }
  }
  return best?.to ?? first?.from ?? parts[0].to;
}

/** A VTIMEZONE's parts read (each as its properties), kept as an own zone; its mark, or null when none can be read. */
function ownZoneOf(id: string, raw: Props[]): string | null {
  const parts: OwnPart[] = [];
  for (const c of raw.slice(0, 50)) {
    const to = offsetMs(c.TZOFFSETTO?.[0]?.value);
    const from = offsetMs(c.TZOFFSETFROM?.[0]?.value) ?? to;
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?)?$/.exec(c.DTSTART?.[0]?.value.trim() ?? '16010101T000000');
    if (to === null || from === null || !m) continue;
    const p: OwnPart = { to, from, y: Number(m[1]), mo: Number(m[2]) - 1, d: Number(m[3]), h: Number(m[4] ?? 0), mi: Number(m[5] ?? 0), s: Number(m[6] ?? 0), yearly: false };
    const rr = c.RRULE?.[0]?.value;
    if (rr) {
      const r = Object.fromEntries(rr.split(';').map(kv => kv.split('=')).map(([k, v]) => [k.toUpperCase(), (v ?? '').toUpperCase()]));
      if (r.FREQ !== 'YEARLY') continue;
      p.yearly = true;
      if (r.BYMONTH && Number(r.BYMONTH) >= 1 && Number(r.BYMONTH) <= 12) p.month = Number(r.BYMONTH) - 1;
      const bd = /^([+-]?[1-5])(SU|MO|TU|WE|TH|FR|SA)$/.exec(r.BYDAY ?? '');
      if (bd) { p.nth = Number(bd[1]); p.dow = DAYS[bd[2]]; }
      else if (r.BYMONTHDAY && Number(r.BYMONTHDAY) >= 1 && Number(r.BYMONTHDAY) <= 31) p.monthDay = Number(r.BYMONTHDAY);
      const u = r.UNTIL ? /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?)?/.exec(r.UNTIL) : null;
      if (u) p.until = Date.UTC(Number(u[1]), Number(u[2]) - 1, Number(u[3]), Number(u[4] ?? 23), Number(u[5] ?? 59), Number(u[6] ?? 59));
    }
    parts.push(p);
  }
  if (!parts.length) return null;
  const key = `VTIMEZONE ${createHash('sha256').update(JSON.stringify([id, parts])).digest('hex').slice(0, 16)}`;
  // A file made to hold the app with a new zone on every line cannot grow this without end.
  if (ownZones.size >= 500 && !ownZones.has(key)) ownZones.clear();
  ownZones.set(key, parts);
  return key;
}

/** Windows' own zone names, as Outlook and Exchange write them in TZID, with the zone each stands for (IC5). */
const WINDOWS: Record<string, string> = {
  'dateline standard time': 'Etc/GMT+12',
  'utc-11': 'Etc/GMT+11',
  'aleutian standard time': 'America/Adak',
  'hawaiian standard time': 'Pacific/Honolulu',
  'marquesas standard time': 'Pacific/Marquesas',
  'alaskan standard time': 'America/Anchorage',
  'utc-09': 'Etc/GMT+9',
  'pacific standard time (mexico)': 'America/Tijuana',
  'utc-08': 'Etc/GMT+8',
  'pacific standard time': 'America/Los_Angeles',
  'us mountain standard time': 'America/Phoenix',
  'mountain standard time (mexico)': 'America/Mazatlan',
  'mountain standard time': 'America/Denver',
  'yukon standard time': 'America/Whitehorse',
  'central america standard time': 'America/Guatemala',
  'central standard time': 'America/Chicago',
  'easter island standard time': 'Pacific/Easter',
  'central standard time (mexico)': 'America/Mexico_City',
  'canada central standard time': 'America/Regina',
  'sa pacific standard time': 'America/Bogota',
  'eastern standard time (mexico)': 'America/Cancun',
  'eastern standard time': 'America/New_York',
  'haiti standard time': 'America/Port-au-Prince',
  'cuba standard time': 'America/Havana',
  'us eastern standard time': 'America/Indiana/Indianapolis',
  'turks and caicos standard time': 'America/Grand_Turk',
  'paraguay standard time': 'America/Asuncion',
  'atlantic standard time': 'America/Halifax',
  'venezuela standard time': 'America/Caracas',
  'central brazilian standard time': 'America/Cuiaba',
  'sa western standard time': 'America/La_Paz',
  'pacific sa standard time': 'America/Santiago',
  'newfoundland standard time': 'America/St_Johns',
  'tocantins standard time': 'America/Araguaina',
  'e. south america standard time': 'America/Sao_Paulo',
  'sa eastern standard time': 'America/Cayenne',
  'argentina standard time': 'America/Buenos_Aires',
  'greenland standard time': 'America/Godthab',
  'montevideo standard time': 'America/Montevideo',
  'magallanes standard time': 'America/Punta_Arenas',
  'saint pierre standard time': 'America/Miquelon',
  'bahia standard time': 'America/Bahia',
  'utc-02': 'Etc/GMT+2',
  'mid-atlantic standard time': 'Etc/GMT+2',
  'azores standard time': 'Atlantic/Azores',
  'cape verde standard time': 'Atlantic/Cape_Verde',
  'utc': 'Etc/UTC',
  'gmt standard time': 'Europe/London',
  'greenwich standard time': 'Atlantic/Reykjavik',
  'sao tome standard time': 'Africa/Sao_Tome',
  'morocco standard time': 'Africa/Casablanca',
  'w. europe standard time': 'Europe/Berlin',
  'central europe standard time': 'Europe/Budapest',
  'romance standard time': 'Europe/Paris',
  'central european standard time': 'Europe/Warsaw',
  'w. central africa standard time': 'Africa/Lagos',
  'jordan standard time': 'Asia/Amman',
  'gtb standard time': 'Europe/Bucharest',
  'middle east standard time': 'Asia/Beirut',
  'egypt standard time': 'Africa/Cairo',
  'e. europe standard time': 'Europe/Chisinau',
  'syria standard time': 'Asia/Damascus',
  'west bank standard time': 'Asia/Hebron',
  'south africa standard time': 'Africa/Johannesburg',
  'fle standard time': 'Europe/Kiev',
  'israel standard time': 'Asia/Jerusalem',
  'south sudan standard time': 'Africa/Juba',
  'kaliningrad standard time': 'Europe/Kaliningrad',
  'sudan standard time': 'Africa/Khartoum',
  'libya standard time': 'Africa/Tripoli',
  'namibia standard time': 'Africa/Windhoek',
  'arabic standard time': 'Asia/Baghdad',
  'turkey standard time': 'Europe/Istanbul',
  'arab standard time': 'Asia/Riyadh',
  'belarus standard time': 'Europe/Minsk',
  'russian standard time': 'Europe/Moscow',
  'e. africa standard time': 'Africa/Nairobi',
  'volgograd standard time': 'Europe/Volgograd',
  'iran standard time': 'Asia/Tehran',
  'arabian standard time': 'Asia/Dubai',
  'astrakhan standard time': 'Europe/Astrakhan',
  'azerbaijan standard time': 'Asia/Baku',
  'russia time zone 3': 'Europe/Samara',
  'mauritius standard time': 'Indian/Mauritius',
  'saratov standard time': 'Europe/Saratov',
  'georgian standard time': 'Asia/Tbilisi',
  'caucasus standard time': 'Asia/Yerevan',
  'afghanistan standard time': 'Asia/Kabul',
  'west asia standard time': 'Asia/Tashkent',
  'ekaterinburg standard time': 'Asia/Yekaterinburg',
  'pakistan standard time': 'Asia/Karachi',
  'qyzylorda standard time': 'Asia/Qyzylorda',
  'india standard time': 'Asia/Kolkata',
  'sri lanka standard time': 'Asia/Colombo',
  'nepal standard time': 'Asia/Kathmandu',
  'central asia standard time': 'Asia/Almaty',
  'bangladesh standard time': 'Asia/Dhaka',
  'omsk standard time': 'Asia/Omsk',
  'myanmar standard time': 'Asia/Rangoon',
  'se asia standard time': 'Asia/Bangkok',
  'altai standard time': 'Asia/Barnaul',
  'w. mongolia standard time': 'Asia/Hovd',
  'north asia standard time': 'Asia/Krasnoyarsk',
  'n. central asia standard time': 'Asia/Novosibirsk',
  'tomsk standard time': 'Asia/Tomsk',
  'china standard time': 'Asia/Shanghai',
  'north asia east standard time': 'Asia/Irkutsk',
  'singapore standard time': 'Asia/Singapore',
  'w. australia standard time': 'Australia/Perth',
  'taipei standard time': 'Asia/Taipei',
  'ulaanbaatar standard time': 'Asia/Ulaanbaatar',
  'aus central w. standard time': 'Australia/Eucla',
  'transbaikal standard time': 'Asia/Chita',
  'tokyo standard time': 'Asia/Tokyo',
  'north korea standard time': 'Asia/Pyongyang',
  'korea standard time': 'Asia/Seoul',
  'yakutsk standard time': 'Asia/Yakutsk',
  'cen. australia standard time': 'Australia/Adelaide',
  'aus central standard time': 'Australia/Darwin',
  'e. australia standard time': 'Australia/Brisbane',
  'aus eastern standard time': 'Australia/Sydney',
  'west pacific standard time': 'Pacific/Port_Moresby',
  'tasmania standard time': 'Australia/Hobart',
  'vladivostok standard time': 'Asia/Vladivostok',
  'lord howe standard time': 'Australia/Lord_Howe',
  'bougainville standard time': 'Pacific/Bougainville',
  'russia time zone 10': 'Asia/Srednekolymsk',
  'magadan standard time': 'Asia/Magadan',
  'norfolk standard time': 'Pacific/Norfolk',
  'sakhalin standard time': 'Asia/Sakhalin',
  'central pacific standard time': 'Pacific/Guadalcanal',
  'russia time zone 11': 'Asia/Kamchatka',
  'new zealand standard time': 'Pacific/Auckland',
  'utc+12': 'Etc/GMT-12',
  'fiji standard time': 'Pacific/Fiji',
  'chatham islands standard time': 'Pacific/Chatham',
  'utc+13': 'Etc/GMT-13',
  'tonga standard time': 'Pacific/Tongatapu',
  'samoa standard time': 'Pacific/Apia',
  'line islands standard time': 'Pacific/Kiritimati',
};

/**
 * The zone a TZID names, as Intl knows it, or null: an Intl name, a Windows name, or an old form with a path in front
 * ("/mozilla.org/20070129_1/Europe/London", "/softwarestudio.org/Olson_20011030_5/America/New_York").
 */
export function zoneOf(tz: string): string | null {
  const t = tz.trim().replace(/^"|"$/g, '');
  if (!t || t.length > 120) return null;
  if (ownZones.has(t)) return t;
  if (!t.startsWith('/') && fmtOf(t)) return t;
  const w = WINDOWS[t.toLowerCase()];
  if (w && fmtOf(w)) return w;
  const parts = t.split('/').filter(Boolean);
  for (let k = Math.min(3, parts.length - 1); k >= 1; k--) {
    const name = parts.slice(-k - 1).join('/');
    if (/^[A-Za-z]/.test(name) && fmtOf(name)) return name;
  }
  return null;
}

/** A date-time value read: "20261127T090000Z" (UTC), "20261127T090000" with a TZID or none, "20261127" (a date). */
export function timeOf(value: string, tz?: string, own?: Map<string, string>): { ms: number; date: boolean; zone?: string; unknown?: string } | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value.trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])];
  if (m[4] === undefined) return { ms: new Date(y, mo, d).getTime(), date: true };
  const [h, mi, s] = [Number(m[4]), Number(m[5]), Number(m[6] ?? 0)];
  if (m[7]) return { ms: Date.UTC(y, mo, d, h, mi, s), date: false, zone: 'UTC' };
  // A name Intl knows is read on Intl's clock; one only the calendar's own VTIMEZONE defines, on that (`own`: by TZID).
  const z = tz ? zoneOf(tz) ?? own?.get(tz.trim().replace(/^"|"$/g, '')) ?? null : null;
  if (z) return { ms: msOn(z, y, mo, d, h, mi, s), date: false, zone: z };
  // A name nothing here knows: this PC's own clock, and the event says so (IC5).
  return { ms: new Date(y, mo, d, h, mi, s).getTime(), date: false, ...(tz?.trim() ? { unknown: tz.trim() } : {}) };
}

/** A wall time on a clock ('UTC', a TZID Intl knows, or undefined for this PC's) as ms. Days and months may overflow. */
function msOn(zone: string | undefined, y: number, mo: number, d: number, h: number, mi: number, s: number): number {
  if (!zone) return new Date(y, mo, d, h, mi, s).getTime();
  const wall = Date.UTC(y, mo, d, h, mi, s);
  if (zone === 'UTC') return wall;
  // Guess the wall time as UTC, then take the zone's offset off (twice, for a change of offset).
  const o1 = offsetOf(zone, wall);
  if (o1 === null) return new Date(y, mo, d, h, mi, s).getTime();
  return wall - (offsetOf(zone, wall - o1) ?? o1);
}

/** The wall time of `ms` on a clock: year, month, day, weekday, hours, minutes, seconds. */
function wallOn(zone: string | undefined, ms: number): { y: number; mo: number; d: number; dow: number; h: number; mi: number; s: number } {
  if (!zone) { const t = new Date(ms); return { y: t.getFullYear(), mo: t.getMonth(), d: t.getDate(), dow: t.getDay(), h: t.getHours(), mi: t.getMinutes(), s: t.getSeconds() }; }
  const t = new Date(ms + (zone === 'UTC' ? 0 : offsetOf(zone, ms) ?? 0));
  return { y: t.getUTCFullYear(), mo: t.getUTCMonth(), d: t.getUTCDate(), dow: t.getUTCDay(), h: t.getUTCHours(), mi: t.getUTCMinutes(), s: t.getUTCSeconds() };
}

/** "PT1H30M", "P1D", "-PT15M" as ms, or null. */
export function durationOf(v: string): number | null {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v.trim());
  if (!m) return null;
  const n = (x?: string) => Number(x ?? 0);
  const ms = (((n(m[2]) * 7 + n(m[3])) * 24 + n(m[4])) * 60 + n(m[5])) * 60_000 + n(m[6]) * 1000;
  return m[1] === '-' ? -ms : ms;
}

const DAYS: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

type Props = Record<string, { params: Record<string, string>; value: string }[]>;

/**
 * The events in a calendar's text (at most `most`). Never throws: a VEVENT it cannot read is left out. A meeting of a
 * series that was moved or cancelled comes as a VEVENT of its own, with the series' UID and a RECURRENCE-ID naming the
 * time it stands for (Google, Outlook and Apple all send them): that time is taken out of the series, and the moved
 * meeting is its own event at its new time; a cancelled one (STATUS:CANCELLED) is not shown at all (third audit R08).
 */
export function readIcs(text: string, most = 5000): CalEvent[] {
  const raw: Props[] = [];
  let cur: Props | null = null;
  // The calendar's own zones (VTIMEZONE), by TZID: the parts of the one being read, and the part being read.
  const own = new Map<string, string>();
  let zone: { id: string; parts: Props[] } | null = null;
  let part: Props | null = null;
  for (const line of unfold(text)) {
    const t = line.trim();
    if (!cur) {
      if (/^BEGIN:VTIMEZONE$/i.test(t)) { zone = { id: '', parts: [] }; part = null; continue; }
      if (zone) {
        if (/^END:VTIMEZONE$/i.test(t)) {
          const key = zone.id && own.size < 200 ? ownZoneOf(zone.id, zone.parts) : null;
          if (key) own.set(zone.id, key);
          zone = part = null;
        } else if (/^BEGIN:(?:STANDARD|DAYLIGHT)$/i.test(t)) part = {};
        else if (/^END:(?:STANDARD|DAYLIGHT)$/i.test(t)) { if (part && zone.parts.length < 50) zone.parts.push(part); part = null; }
        else {
          const p = propOf(line);
          if (p && part) (part[p.name] ??= []).push({ params: p.params, value: p.value });
          else if (p?.name === 'TZID') zone.id = p.value.trim().replace(/^"|"$/g, '');
        }
        continue;
      }
    }
    if (/^BEGIN:VEVENT$/i.test(t)) { cur = {}; continue; }
    if (/^END:VEVENT$/i.test(t)) {
      if (cur) raw.push(cur);
      if (raw.length >= most) break;
      cur = null;
      continue;
    }
    if (!cur) continue;
    const p = propOf(line);
    if (p) (cur[p.name] ??= []).push({ params: p.params, value: p.value });
  }
  // Each series' times that another VEVENT stands for, by UID; a date one ("RECURRENCE-ID;VALUE=DATE:20260608") also by
  // its day, which on a timed series stands for that day's meeting, whatever its hour (as a date EXDATE does).
  const replaced = new Map<string, { ms: number; day?: string }[]>();
  for (const c of raw) {
    const rid = c['RECURRENCE-ID']?.[0];
    const uid = c.UID?.[0]?.value.trim();
    const at = rid && uid ? timeOf(rid.value, rid.params.TZID, own) : null;
    const v = rid?.value.trim() ?? '';
    if (at && uid) replaced.set(uid, [...(replaced.get(uid) ?? []), { ms: at.ms, ...(at.date ? { day: `${Number(v.slice(0, 4))}-${Number(v.slice(4, 6)) - 1}-${Number(v.slice(6, 8))}` } : {}) }]);
  }
  const out: CalEvent[] = [];
  for (const c of raw) {
    const e = eventOf(c, own);
    if (!e) continue;
    if (c['RECURRENCE-ID']?.[0]) {
      // The one meeting it stands for, never a series of its own.
      delete e.rule;
      delete e.odd;
    } else {
      const uid = c.UID?.[0]?.value.trim();
      const gone = uid ? replaced.get(uid) : undefined;
      for (const g of gone ?? []) {
        if (g.day && !e.allDay) (e.exceptDays ??= []).push(g.day);
        else e.except.push(g.ms);
      }
    }
    out.push(e);
  }
  return out;
}

function eventOf(c: Props, own: Map<string, string>): CalEvent | null {
  const ds = c.DTSTART?.[0];
  if (!ds) return null;
  if (/^cancelled$/i.test(c.STATUS?.[0]?.value ?? '')) return null;
  const start = timeOf(ds.value, ds.params.TZID, own);
  if (!start) return null;
  const allDay = start.date || ds.params.VALUE === 'DATE';
  const de = c.DTEND?.[0];
  const endT = de ? timeOf(de.value, de.params.TZID, own) : null;
  const dur = c.DURATION?.[0] ? durationOf(c.DURATION[0].value) : null;
  const end = endT?.ms ?? (dur !== null ? start.ms + dur : allDay ? new Date(start.ms).setDate(new Date(start.ms).getDate() + 1) : start.ms);
  const except: number[] = [];
  const exceptDays: string[] = [];
  for (const x of c.EXDATE ?? []) for (const v of x.value.split(',')) {
    const t = timeOf(v, x.params.TZID, own);
    // A date (EXDATE;VALUE=DATE) on a timed series cancels that day's meeting, whatever its hour (IC2).
    if (t?.date && !allDay) exceptDays.push(`${Number(v.slice(0, 4))}-${Number(v.slice(4, 6)) - 1}-${Number(v.slice(6, 8))}`);
    else if (t) except.push(t.ms);
  }
  const e: CalEvent = { start: start.ms, end: Math.max(end, start.ms), allDay, summary: unescapeText(c.SUMMARY?.[0]?.value ?? '') || '(no title)', location: unescapeText(c.LOCATION?.[0]?.value ?? ''), except, ...(exceptDays.length ? { exceptDays } : {}), ...(start.zone && !allDay ? { zone: start.zone } : {}), ...(start.unknown && !allDay ? { unknownZone: start.unknown.replace(/["\[\]\s]+/g, ' ').trim().slice(0, 60) } : {}) };
  const rr = c.RRULE?.[0]?.value;
  if (rr) {
    const parts = Object.fromEntries(rr.split(';').map(kv => kv.split('=')).map(([k, v]) => [k.toUpperCase(), v ?? '']));
    const freq = parts.FREQ?.toUpperCase();
    // BYDAY on a monthly rule ("the second Tuesday"), BYMONTHDAY lists, BYSETPOS and the like are not followed.
    const w = wallOn(e.zone, start.ms);
    // BYMONTH on a monthly rule ("each month, in June and July only") is followed: only those months (third audit R10).
    const byMonth = freq === 'MONTHLY' && parts.BYMONTH ? parts.BYMONTH.split(',').map(m => Number(m) - 1) : undefined;
    const plainMonthly = freq === 'MONTHLY' && !parts.BYDAY && !parts.BYSETPOS && (!parts.BYMONTHDAY || Number(parts.BYMONTHDAY) === w.d) && (!byMonth || byMonth.every(m => Number.isInteger(m) && m >= 0 && m <= 11));
    // A yearly one on its own date (a birthday): BYMONTH and BYMONTHDAY only when they are the start's own.
    const plainYearly = freq === 'YEARLY' && !parts.BYDAY && !parts.BYSETPOS && !parts.BYWEEKNO && !parts.BYYEARDAY && (!parts.BYMONTH || Number(parts.BYMONTH) === w.mo + 1) && (!parts.BYMONTHDAY || Number(parts.BYMONTHDAY) === w.d);
    if ((freq === 'DAILY' && !parts.BYDAY && !parts.BYMONTH) || (freq === 'WEEKLY' && !parts.BYSETPOS) || plainMonthly || plainYearly) {
      const byDay = freq === 'WEEKLY' && parts.BYDAY ? parts.BYDAY.split(',').map(d => DAYS[d.replace(/^[+-]?\d+/, '').toUpperCase()]).filter(d => d !== undefined) : undefined;
      // UNTIL as a date takes in that whole day on the series' own clock, not this PC's (IC3).
      const u = parts.UNTIL ? timeOf(parts.UNTIL, e.zone) : null;
      const ud = u?.date ? /^(\d{4})(\d{2})(\d{2})/.exec(parts.UNTIL.trim()) : null;
      const until = ud ? msOn(e.zone, Number(ud[1]), Number(ud[2]) - 1, Number(ud[3]) + 1, 0, 0, 0) - 1 : u ? (allDay ? u.ms + 86_399_999 : u.ms) : undefined;
      // The day weeks start on, for a weekly rule every second week or more (iCal's default is Monday: third audit R09).
      const wkst = DAYS[(parts.WKST ?? 'MO').toUpperCase()] ?? 1;
      e.rule = { freq: freq as 'DAILY', interval: Math.max(1, Math.min(1000, Number(parts.INTERVAL) || 1)), ...(parts.COUNT ? { count: Math.max(1, Math.min(10_000, Number(parts.COUNT) || 1)) } : {}), ...(until !== undefined ? { until } : {}), ...(byDay?.length ? { byDay } : {}), ...(freq === 'WEEKLY' ? { wkst } : {}), ...(byMonth?.length ? { byMonth: [...new Set(byMonth)] } : {}) };
    } else e.odd = true;
  }
  return e;
}

/** Local midnight `days` days on from `ms`'s day (by the calendar, not by 24 hours). */
const DAY = 86_400_000;
const dayAt = (ms: number, days = 0): number => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime(); };

/** Each time an event happens that overlaps [from, to), in order, at most `most`. */
export function occurrences(e: CalEvent, from: number, to: number, most = 200): { start: number; end: number }[] {
  const len = e.end - e.start;
  const out: { start: number; end: number }[] = [];
  const gone = (s: number) => { if (!e.exceptDays) return false; const t = wallOn(e.zone, s); return e.exceptDays.includes(`${t.y}-${t.mo}-${t.d}`); };
  const add = (s: number) => {
    if (s + Math.max(len, 1) > from && s < to && !e.except.includes(s) && !gone(s)) out.push({ start: s, end: s + len });
  };
  if (!e.rule) {
    add(e.start);
    return out;
  }
  const r = e.rule;
  const w = wallOn(e.zone, e.start);
  const at = (mo: number, d: number) => msOn(e.zone, w.y, mo, d, w.h, w.mi, w.s);
  // A 31st in a month without one, or 29 February in a year without one, is not there (iCal's rule).
  const real = (y: number, mo: number, d: number) => new Date(Date.UTC(y, mo, d)).getUTCDate() === d;
  // A weekly rule's days by their place in its week, which starts on WKST (Monday unless the rule says).
  const wkst = r.wkst ?? 1;
  const place = (d: number) => (d - wkst + 7) % 7;
  const days = r.freq === 'WEEKLY' ? [...new Set(r.byDay ?? [w.dow])].sort((a, b) => place(a) - place(b)) : [];
  // Each step is a day, a week, a month or a year after the first. Walked from a little before `from`, never through
  // every step since it began (an old daily repeat, or a feed made to hold the app): with COUNT, the ones skipped are
  // counted without being made, which is exact where every step holds the same number of them.
  const stepDays = r.freq === 'DAILY' ? r.interval : r.freq === 'WEEKLY' ? 7 * r.interval : r.freq === 'MONTHLY' ? 31 * r.interval : 366 * r.interval;
  const even = r.freq === 'DAILY' || r.freq === 'WEEKLY' || (r.freq === 'MONTHLY' && w.d <= 28 && !r.byMonth) || (r.freq === 'YEARLY' && !(w.mo === 1 && w.d === 29));
  // The first date is always the first meeting (RFC 5545), even on a day the rule does not name (IC4).
  const extra = r.freq === 'WEEKLY' && !days.includes(w.dow) ? 1 : 0;
  const weekOne = r.freq === 'WEEKLY' ? extra + days.filter(d => place(d) >= place(w.dow)).length : 1;
  const perStep = r.freq === 'WEEKLY' ? days.length : 1;
  // Steps skipped: every one whose times all end before `from`, however long each time lasts (a seven-day event that
  // repeats daily still runs on from six steps back: third audit R11). One more step is kept for a week's spread.
  const skip = Math.max(0, Math.floor((from - e.start - len) / (stepDays * 86_400_000)) - 1);
  const first = r.count === undefined || even ? skip : 0;
  let n = first === 0 ? 0 : weekOne + (first - 1) * perStep;
  for (let i = first; i < first + 20_000 && out.length < most; i++) {
    // A step's times read as UTC are within a day of the real ones (no zone is a day off UTC): a step well before
    // `from` and UNTIL is only counted, and a step well after `to` ends the walk, without the zone's sums (IC1).
    let starts: number[] = [];
    let rough = 0;
    if (r.freq === 'DAILY') rough = Date.UTC(w.y, w.mo, w.d + i * r.interval, w.h, w.mi, w.s);
    else if (r.freq === 'MONTHLY') rough = Date.UTC(w.y, w.mo + i * r.interval, Math.min(w.d, 28), w.h, w.mi, w.s);
    else if (r.freq === 'YEARLY') rough = Date.UTC(w.y + i * r.interval, w.mo, Math.min(w.d, 28), w.h, w.mi, w.s);
    else rough = Date.UTC(w.y, w.mo, w.d - place(w.dow) + i * 7 * r.interval, w.h, w.mi, w.s);
    if (rough - 2 * DAY >= to && rough - 2 * DAY > e.start) break;
    const early = rough + (r.freq === 'WEEKLY' ? 9 : r.freq === 'DAILY' ? 2 : 6) * DAY + Math.max(len, 1) < from && (r.until === undefined || rough + 9 * DAY < r.until);
    if (r.freq === 'DAILY') starts = early ? [0] : [at(w.mo, w.d + i * r.interval)];
    else if (r.freq === 'MONTHLY') {
      const k = w.mo + i * r.interval;
      starts = real(w.y, k, w.d) && (!r.byMonth || r.byMonth.includes(((k % 12) + 12) % 12)) ? [early ? 0 : at(k, w.d)] : [];
    } else if (r.freq === 'YEARLY') {
      const y = w.y + i * r.interval;
      starts = real(y, w.mo, w.d) ? [early ? 0 : msOn(e.zone, y, w.mo, w.d, w.h, w.mi, w.s)] : [];
    } else {
      const weekStart = w.d - place(w.dow) + i * 7 * r.interval;
      starts = early && i > 0 ? days.map(() => 0) : [...(i === 0 && extra ? [e.start] : []), ...days.map(d => at(w.mo, weekStart + place(d))).filter(s => s >= e.start)];
    }
    if (early && i > 0) {
      // Only counted: all of them start before UNTIL and end before `from`.
      if (r.count !== undefined && n + starts.length >= r.count) break;
      n += starts.length;
      continue;
    }
    let past = false;
    for (const s of starts) {
      if (r.until !== undefined && s > r.until) { past = true; break; }
      if (r.count !== undefined && n >= r.count) { past = true; break; }
      n++;
      add(s);
      if (s >= to) { past = true; break; }
    }
    if (past) break;
  }
  return out;
}

const two = (n: number) => String(n).padStart(2, '0');
const hm = (ms: number) => { const d = new Date(ms); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
const dayWords = (ms: number) => new Date(ms).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });

/**
 * The events from the start of today for `days` days (1-7), as lines on this PC's clock, at most `most`:
 * "Fri 27 Nov 09:00-10:00 Dentist (Main St)"; "Sat 28 Nov all day Market". A repeat it does not follow is marked.
 */
export function calendarLines(events: CalEvent[], now: number, days: number, most = 60): { lines: string[]; more: number } {
  const from = dayAt(now);
  const to = dayAt(now, Math.max(1, Math.min(7, Math.round(days) || 1)));
  const all: { start: number; end: number; e: CalEvent }[] = [];
  for (const e of events) for (const o of occurrences(e, from, to)) all.push({ ...o, e });
  all.sort((a, b) => a.start - b.start || Number(b.e.allDay) - Number(a.e.allDay));
  const lines = all.slice(0, most).map(({ start, end, e }) => {
    const when = e.allDay ? `${dayWords(start)} all day` : `${dayWords(start)} ${hm(start)}-${dayAt(end - 1) !== dayAt(start) ? `${dayWords(end)} ` : ''}${hm(end)}`;
    return `${when} ${e.summary.slice(0, 160)}${e.location ? ` (${e.location.slice(0, 80)})` : ''}${e.odd ? ' [it repeats in a way TOMLIN does not follow: only its first date is shown]' : ''}${e.unknownZone ? ` [its time zone "${e.unknownZone}" is not known: shown as if on this PC's clock]` : ''}`;
  });
  return { lines, more: Math.max(0, all.length - most) };
}

/** A calendar address as typed: webcal:// read as https://; https only. '' when it is not one. */
export function cleanCalendarUrl(raw: unknown): string {
  const t = typeof raw === 'string' ? raw.trim().replace(/^webcals?:\/\//i, 'https://') : '';
  try {
    const u = new URL(t);
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : '';
  } catch {
    return '';
  }
}

/** A short mark of a secret address, sent with the shown list so Take it off names one address (no secret in it). */
export const calendarKey = (url: string): string => createHash('sha256').update(url).digest('hex').slice(0, 12);

/**
 * The addresses with the one at place `i` taken off, only when it is still the one the page showed (its masked address
 * and its mark); null when another window or a second press changed the list first (third audit CR16).
 */
export function dropCalendarAt(list: string[], i: unknown, shown: unknown, key: unknown): string[] | null {
  const at = typeof i === 'number' && Number.isInteger(i) ? list[i] : undefined;
  if (at === undefined || maskCalendar(at) !== shown || calendarKey(at) !== key) return null;
  return list.filter((_, n) => n !== i);
}

/** A secret address shown masked: its site and the end of it ("calendar.google.com/…ics"). */
export function maskCalendar(url: string): string {
  try {
    const u = new URL(url);
    return `${u.hostname}/…${u.pathname.slice(-4)}`;
  } catch {
    return '…';
  }
}
