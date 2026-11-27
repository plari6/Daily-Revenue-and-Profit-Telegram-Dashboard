import { dateList, dayRange } from './time.js';

/**
 * Collects day rows for `dates` from every source, in parallel.
 * Finished days ("settled": ended more than CACHE_SETTLE_HOURS ago) come from the cache; only the
 * missing span is fetched. One failing source does not stop the report: its error is returned
 * and the report says that source is missing.
 */
export async function collectRows({ sources, dates, tz, cache, now = Date.now(), settleHours = 6, refresh = false, logger = console }) {
  const sorted = [...new Set(dates)].sort();
  const settled = (d) => dayRange(d, tz).end + settleHours * 3600000 <= now;

  const results = await Promise.allSettled(
    sources.map(async (src) => {
      const rows = [];
      const missing = [];
      for (const d of sorted) {
        const hit = src.cacheable && !refresh && cache ? await cache.get(src.name, d) : null;
        if (hit) rows.push(...hit);
        else missing.push(d);
      }
      let fetched = 0;
      if (missing.length) {
        // Fetch one contiguous span: one API pass is cheaper than one call per day.
        const span = dateList(missing[0], missing[missing.length - 1]);
        const t0 = Date.now();
        const got = await src.fetchDays({ dates: span, tz });
        logger.debug?.(`[${src.name}] fetched ${span.length} day(s) in ${Date.now() - t0} ms`);
        const want = new Set(missing);
        for (const r of got) if (want.has(r.date)) rows.push(r);
        if (src.cacheable && cache) {
          for (const d of span) {
            if (settled(d)) await cache.put(src.name, d, got.filter((r) => r.date === d));
          }
        }
        fetched = span.length;
      }
      return { source: src.name, rows, fetched };
    }),
  );

  const rows = [];
  const errors = [];
  const stats = [];
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') {
      rows.push(...r.value.rows);
      stats.push({ source: r.value.source, fetchedDays: r.value.fetched });
    } else {
      errors.push({ source: sources[i].name, message: r.reason?.message || String(r.reason) });
      logger.warn?.(`[${sources[i].name}] ${r.reason?.message || r.reason}`);
    }
  });
  if (cache) await cache.flush().catch((e) => logger.warn?.(`cache write failed: ${e.message}`));
  return { rows, errors, stats };
}
