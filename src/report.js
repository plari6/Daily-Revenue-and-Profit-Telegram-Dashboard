import { collectRows } from './collector.js';
import { writeSummary } from './commentary.js';
import { formatReport } from './format.js';
import { buildInsights } from './insights.js';
import { computeMetrics, dailySeries } from './metrics.js';
import { resolvePeriod } from './periods.js';
import { appendReportLog } from './store.js';

/**
 * Builds one report: collect rows -> metrics for the period, its comparisons, the 7-day trend and
 * month to date -> rule insights -> AI (or rule) summary -> Telegram HTML.
 */
export async function buildReport({ cfg, sources, period = 'day', date, now = Date.now(), cache, ai, refresh = false, logger = console }) {
  const p = resolvePeriod({ period, date, now, tz: cfg.timezone, locale: cfg.locale });
  if (!sources.length) throw new Error('No data sources configured: set Shopify, Stripe, Meta or Google Ads credentials (or use --demo)');

  const { rows, errors, stats } = await collectRows({
    sources,
    dates: p.allDates,
    tz: cfg.timezone,
    cache,
    now,
    settleHours: cfg.cacheSettleHours,
    refresh,
    logger,
  });

  const comparisons = {};
  for (const c of p.comparisons) comparisons[c.key] = { label: c.label, days: c.days, metrics: computeMetrics(rows, c.days, cfg) };

  const trendBySource = {};
  for (const d of p.trendDays) {
    for (const r of rows) {
      if (r.date === d && r.kind === 'sales') {
        const s = (trendBySource[r.source] ||= Object.fromEntries(p.trendDays.map((x) => [x, 0])));
        s[d] += r.orders || 0;
      }
    }
  }

  const ctx = {
    period: p,
    current: computeMetrics(rows, p.days, cfg),
    comparisons,
    trend: dailySeries(rows, p.trendDays, cfg),
    trendBySource: Object.fromEntries(Object.entries(trendBySource).map(([k, v]) => [k, p.trendDays.map((d) => v[d])])),
    mtd: p.mtdDays.length > 1 ? computeMetrics(rows, p.mtdDays, cfg) : null,
    mtdSeries: p.mtdDays.length > 1 ? dailySeries(rows, p.mtdDays, cfg) : [],
    sourceErrors: errors,
    sources: sources.map((s) => s.name),
    stats,
  };
  const insights = buildInsights({ ctx, cfg });
  const summary = await writeSummary({ ctx, insights, cfg, ai, logger });
  const html = formatReport({ ctx, insights, summary, cfg });
  return { html, ctx, insights, summary, key: p.key };
}

/** Plain JSON for `--json`, webhooks and the reports log. */
export function reportToJson(r) {
  const c = r.ctx;
  return {
    key: r.key,
    period: { name: c.period.period, from: c.period.days[0], to: c.period.days.at(-1), partial: c.period.partial },
    metrics: c.current,
    comparisons: Object.fromEntries(Object.entries(c.comparisons).map(([k, v]) => [k, { label: v.label, metrics: v.metrics }])),
    trend: c.trend,
    monthToDate: c.mtd,
    insights: r.insights,
    summary: r.summary,
    sourceErrors: c.sourceErrors,
  };
}

/** Builds, sends and logs a report. Returns the build result plus delivery info. */
export async function runReport({ cfg, sources, notifier, period, date, now, cache, ai, refresh, logger = console, to }) {
  const r = await buildReport({ cfg, sources, period, date, now, cache, ai, refresh, logger });
  const delivery = await notifier.send(r.html, { to });
  if (!cfg.demo) {
    await appendReportLog(cfg.dataDir, { at: new Date().toISOString(), channel: delivery.channel, ...reportToJson(r) }).catch((e) =>
      logger.warn?.(`report log not written: ${e.message}`),
    );
  }
  return { ...r, delivery };
}
