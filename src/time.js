// Timezone-aware calendar helpers without dependencies.
// A "date" here is always a local calendar day string "YYYY-MM-DD" in the report timezone.

const dtfCache = new Map();

function partsFormatter(tz) {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    dtfCache.set(tz, f);
  }
  return f;
}

export function isValidTimeZone(tz) {
  try {
    partsFormatter(tz).format(0);
    return true;
  } catch {
    return false;
  }
}

function zonedParts(ms, tz) {
  const out = {};
  for (const p of partsFormatter(tz).formatToParts(new Date(ms))) out[p.type] = p.value;
  return {
    year: Number(out.year),
    month: Number(out.month),
    day: Number(out.day),
    hour: Number(out.hour),
    minute: Number(out.minute),
    second: Number(out.second),
  };
}

/** Offset of `tz` from UTC at instant `ms`, in milliseconds (e.g. New York winter = -5h). */
export function tzOffsetMs(ms, tz) {
  const p = zonedParts(ms, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** Local calendar day of an instant. */
export function localDate(ms, tz) {
  const p = zonedParts(typeof ms === 'number' ? ms : Date.parse(ms), tz);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

export function parseDate(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
  if (!m) throw new Error(`Invalid date "${dateStr}" (expected YYYY-MM-DD)`);
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) throw new Error(`Invalid date "${dateStr}"`);
  return { y, m: mo, d };
}

/** UTC instant of local wall time `hh:mm` on `dateStr` in `tz` (DST-safe). */
export function zonedTimeUtc(dateStr, tz, hh = 0, mm = 0) {
  const { y, m, d } = parseDate(dateStr);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let ts = guess - tzOffsetMs(guess, tz);
  // Second pass corrects the guess when the offset changes between guess and result (DST day).
  ts = guess - tzOffsetMs(ts, tz);
  return ts;
}

export function addDays(dateStr, n) {
  const { y, m, d } = parseDate(dateStr);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

/** [start, end) UTC milliseconds of a local day. 23 or 25 hours long on DST days. */
export function dayRange(dateStr, tz) {
  return { start: zonedTimeUtc(dateStr, tz), end: zonedTimeUtc(addDays(dateStr, 1), tz) };
}

/** Inclusive list of dates from `from` to `to`. */
export function dateList(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    out.push(d);
    if (out.length > 1000) throw new Error('Date range too long');
  }
  return out;
}

export function weekdayIndex(dateStr) {
  const { y, m, d } = parseDate(dateStr);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = Sunday
}

export function formatDate(dateStr, locale = 'en-US', opts = { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) {
  const { y, m, d } = parseDate(dateStr);
  return new Intl.DateTimeFormat(locale, { ...opts, timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d)));
}

export function weekdayName(dateStr, locale = 'en-US', style = 'short') {
  return formatDate(dateStr, locale, { weekday: style });
}

export function daysInMonth(dateStr) {
  const { y, m } = parseDate(dateStr);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function monthStart(dateStr) {
  return dateStr.slice(0, 8) + '01';
}

export function systemTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}
