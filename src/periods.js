import { addDays, dateList, daysInMonth, formatDate, localDate, monthStart, parseDate, weekdayName } from './time.js';

export const PERIODS = ['day', 'today', 'week', 'mtd', 'month'];

function sameDayLastMonth(dateStr) {
  const { y, m, d } = parseDate(dateStr);
  const py = m === 1 ? y - 1 : y;
  const pm = m === 1 ? 12 : m - 1;
  const first = `${py}-${String(pm).padStart(2, '0')}-01`;
  const day = Math.min(d, daysInMonth(first));
  return `${first.slice(0, 8)}${String(day).padStart(2, '0')}`;
}

/**
 * Turns a period name into the dates to report, the dates to compare with and extra context
 * dates (7-day trend, month to date).
 *
 *  day   : one complete day (default yesterday), compared with the day before and the same weekday last week
 *  today : today so far (partial, never cached), compared with nothing
 *  week  : 7 complete days ending on `date` (default yesterday), compared with the 7 days before
 *  mtd   : 1st of the month to `date` (default yesterday), compared with the same days last month
 *  month : the full calendar month before `date`'s month (default: last month), compared with the month before
 */
export function resolvePeriod({ period = 'day', date, now = Date.now(), tz, locale = 'en-US' }) {
  if (!PERIODS.includes(period)) throw new Error(`Unknown period "${period}" (use ${PERIODS.join(', ')})`);
  const today = localDate(now, tz);
  const yesterday = addDays(today, -1);
  if (date) parseDate(date);

  let days;
  let comparisons = [];
  let title;
  let subtitle;
  let partial = false;

  if (period === 'today') {
    days = [today];
    partial = true;
    title = 'Today so far';
    subtitle = formatDate(today, locale);
  } else if (period === 'day') {
    const d = date || yesterday;
    days = [d];
    partial = d >= today;
    comparisons = [
      { key: 'prev', label: `vs ${weekdayName(addDays(d, -1), locale)}`, days: [addDays(d, -1)] },
      { key: 'lastWeek', label: `vs last ${weekdayName(d, locale)}`, days: [addDays(d, -7)] },
    ];
    title = 'Daily P&L';
    subtitle = formatDate(d, locale);
  } else if (period === 'week') {
    const end = date || yesterday;
    const start = addDays(end, -6);
    days = dateList(start, end);
    comparisons = [{ key: 'prev', label: 'vs prior 7 days', days: dateList(addDays(start, -7), addDays(start, -1)) }];
    title = 'Weekly P&L';
    subtitle = `${formatDate(start, locale, { day: 'numeric', month: 'short' })} – ${formatDate(end, locale)}`;
  } else if (period === 'mtd') {
    const end = date || yesterday;
    const start = monthStart(end);
    days = dateList(start, end);
    comparisons = [
      { key: 'prev', label: 'vs same days last month', days: dateList(monthStart(sameDayLastMonth(end)), sameDayLastMonth(end)) },
    ];
    title = 'Month to date';
    subtitle = `${formatDate(start, locale, { day: 'numeric', month: 'short' })} – ${formatDate(end, locale)}`;
  } else {
    // month: the full month before the month that contains `date` (or today)
    const ref = date ? monthStart(date) : monthStart(today);
    const end = addDays(ref, -1);
    const start = monthStart(end);
    days = dateList(start, end);
    const prevEnd = addDays(start, -1);
    comparisons = [{ key: 'prev', label: 'vs month before', days: dateList(monthStart(prevEnd), prevEnd) }];
    title = 'Monthly P&L';
    subtitle = formatDate(start, locale, { month: 'long', year: 'numeric' });
  }

  const end = days[days.length - 1];
  // Context for single-day reports: a 7-day sparkline and the month so far.
  const trendDays = period === 'day' || period === 'today' ? dateList(addDays(end, -6), end) : [];
  const mtdDays = period === 'day' && end.slice(8) !== '01' ? dateList(monthStart(end), end) : [];

  const all = new Set([...days, ...trendDays, ...mtdDays, ...comparisons.flatMap((c) => c.days)]);
  return {
    period,
    title,
    subtitle,
    partial,
    days,
    comparisons,
    trendDays,
    mtdDays,
    allDates: [...all].sort(),
    key: `${period}:${days[0]}${days.length > 1 ? '..' + end : ''}`,
  };
}
