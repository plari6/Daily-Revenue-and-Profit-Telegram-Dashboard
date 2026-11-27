import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolvePeriod } from '../src/periods.js';
import { addDays, dateList, dayRange, localDate, zonedTimeUtc } from '../src/time.js';

const NY = 'America/New_York';

test('day range in New York winter is 05:00Z to 05:00Z', () => {
  const r = dayRange('2026-11-26', NY);
  assert.equal(new Date(r.start).toISOString(), '2026-11-26T05:00:00.000Z');
  assert.equal(new Date(r.end).toISOString(), '2026-11-27T05:00:00.000Z');
});

test('DST days are 23 and 25 hours long', () => {
  const spring = dayRange('2026-03-08', NY);
  const fall = dayRange('2026-11-01', NY);
  assert.equal((spring.end - spring.start) / 3600000, 23);
  assert.equal((fall.end - fall.start) / 3600000, 25);
});

test('localDate uses the report timezone, not UTC', () => {
  assert.equal(localDate(Date.parse('2026-11-27T03:00:00Z'), NY), '2026-11-26');
  assert.equal(localDate(Date.parse('2026-11-27T03:00:00Z'), 'Asia/Dubai'), '2026-11-27');
});

test('zonedTimeUtc and date arithmetic', () => {
  assert.equal(new Date(zonedTimeUtc('2026-07-01', NY, 8, 30)).toISOString(), '2026-07-01T12:30:00.000Z');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(addDays('2024-12-31', 1), '2025-01-01');
  assert.deepEqual(dateList('2026-11-29', '2026-12-02'), ['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02']);
  assert.throws(() => addDays('2026-02-30', 1), /Invalid date/);
});

const NOW = Date.parse('2026-11-27T15:00:00Z'); // Friday 27 Nov, 10:00 in New York

test('day period defaults to yesterday and compares with the day before and last week', () => {
  const p = resolvePeriod({ period: 'day', now: NOW, tz: NY });
  assert.deepEqual(p.days, ['2026-11-26']);
  assert.deepEqual(
    p.comparisons.map((c) => c.days[0]),
    ['2026-11-25', '2026-11-19'],
  );
  assert.equal(p.comparisons[1].label, 'vs last Thu');
  assert.equal(p.trendDays.length, 7);
  assert.equal(p.mtdDays[0], '2026-11-01');
  assert.equal(p.key, 'day:2026-11-26');
  assert.ok(p.allDates.includes('2026-11-19') && p.allDates.includes('2026-11-01'));
});

test('week, mtd, month and today periods', () => {
  const w = resolvePeriod({ period: 'week', now: NOW, tz: NY });
  assert.deepEqual([w.days[0], w.days.at(-1)], ['2026-11-20', '2026-11-26']);
  assert.deepEqual([w.comparisons[0].days[0], w.comparisons[0].days.at(-1)], ['2026-11-13', '2026-11-19']);

  const m = resolvePeriod({ period: 'mtd', date: '2026-03-31', now: NOW, tz: NY });
  assert.equal(m.days.length, 31);
  assert.equal(m.comparisons[0].days.at(-1), '2026-02-28'); // clamped to February's length

  const mo = resolvePeriod({ period: 'month', now: NOW, tz: NY });
  assert.deepEqual([mo.days[0], mo.days.at(-1)], ['2026-10-01', '2026-10-31']);
  assert.equal(mo.comparisons[0].days.length, 30);

  const t = resolvePeriod({ period: 'today', now: NOW, tz: NY });
  assert.deepEqual(t.days, ['2026-11-27']);
  assert.equal(t.partial, true);
  assert.equal(t.comparisons.length, 0);

  assert.throws(() => resolvePeriod({ period: 'year', now: NOW, tz: NY }), /Unknown period/);
});
