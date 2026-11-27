import { change, createMoneyFormatter, pct } from './money.js';
import { sourceLabel } from './sources/index.js';

const ORDER = { alert: 0, warn: 1, good: 2, info: 3 };

/**
 * Rule-based findings, most urgent first. They work without AI and also feed the AI summary.
 * levels: alert (money is being lost / something is broken), warn, good, info.
 */
export function buildInsights({ ctx, cfg }) {
  const { current: m, comparisons = {}, trend = [], mtdSeries = [], period, sourceErrors = [] } = ctx;
  const fmt = createMoneyFormatter(cfg.currency, cfg.locale);
  const out = [];
  const add = (level, text) => out.push({ level, text });
  const single = period.days.length === 1;
  const ref = comparisons.lastWeek || comparisons.prev;

  for (const e of sourceErrors) add('alert', `${sourceLabel(e.source)} data missing: ${e.message.slice(0, 140)}`);

  if ((m.sales.netSales > 0 || m.costs.adSpend > 0) && m.profit.netProfit < 0) {
    add('alert', `Lost ${fmt.money(-m.profit.netProfit)} after all costs${single ? ' this day' : ''}`);
  }

  if (m.costs.adSpend > 0 && m.ratios.breakevenRoas != null && m.ratios.mer != null && m.ratios.mer < m.ratios.breakevenRoas) {
    add('alert', `Ads are not paying back: ROAS ${m.ratios.mer.toFixed(2)} is below break-even ${m.ratios.breakevenRoas.toFixed(2)}`);
  } else if (m.costs.adSpend > 0 && m.ratios.grossMargin != null && m.ratios.grossMargin <= 0) {
    add('alert', 'Gross profit is zero or negative before ads: check prices, discounts and COGS');
  }

  if (m.sales.disputes > 0) add('alert', `Chargebacks: ${fmt.money(m.sales.disputes)} lost to disputes`);

  if (m.ratios.refundRate != null && m.ratios.refundRate > cfg.alerts.refundRate && m.sales.refunds > 0) {
    add('warn', `Refund rate ${pct(m.ratios.refundRate)} is above the ${pct(cfg.alerts.refundRate)} limit (${fmt.money(m.sales.refunds)} refunded)`);
  }

  // Integration or checkout outage: a sales source that normally has orders reports none.
  if (single && !period.partial && trend.length >= 4) {
    for (const [src, avg] of Object.entries(averageOrdersBySource(ctx.trendBySource || {}))) {
      const now = m.bySource[src]?.orders || 0;
      if (avg >= 5 && now === 0 && !sourceErrors.some((e) => e.source === src)) {
        add('alert', `${sourceLabel(src)} reported 0 orders (usually ~${Math.round(avg)}/day): check checkout, payments and the API token`);
      }
    }
  }

  if (ref) {
    const d = change(m.sales.netSales, ref.metrics.sales.netSales);
    if (d != null && d <= -cfg.alerts.salesDrop) add('warn', `Net sales down ${pct(-d, 0)} ${ref.label}`);
    else if (d != null && d >= cfg.alerts.salesDrop) add('good', `Net sales up ${pct(d, 0)} ${ref.label}`);

    const ad = change(m.costs.adSpend, ref.metrics.costs.adSpend);
    if (ad != null && ad >= 0.3 && (d == null || d < ad / 2)) {
      add('warn', `Ad spend up ${pct(ad, 0)} ${ref.label} while net sales moved ${d == null ? '–' : (d >= 0 ? '+' : '') + pct(d, 0)}`);
    }

    const aov = change(m.ratios.aov || 0, ref.metrics.ratios.aov || 0);
    if (aov != null && Math.abs(aov) >= 0.15 && m.sales.orders >= 10) {
      add('info', `Average order value ${aov > 0 ? 'up' : 'down'} ${pct(Math.abs(aov), 0)} to ${fmt.money(m.ratios.aov)}`);
    }
  }

  if (single && mtdSeries.length >= 5) {
    const best = Math.max(...mtdSeries.map((s) => s.netSales));
    if (m.sales.netSales > 0 && m.sales.netSales >= best) add('good', 'Best day of the month for net sales');
  }

  if (cfg.alerts.targetMargin != null && m.ratios.netMargin != null && m.sales.netSales > 0) {
    if (m.ratios.netMargin >= cfg.alerts.targetMargin) add('good', `Net margin ${pct(m.ratios.netMargin)} meets the ${pct(cfg.alerts.targetMargin)} target`);
    else add('warn', `Net margin ${pct(m.ratios.netMargin)} is under the ${pct(cfg.alerts.targetMargin)} target`);
  }

  if (m.costs.feesEstimated > 0 && m.costs.feesEstimated >= m.costs.fees * 0.5 && period.period !== 'day' && period.period !== 'today') {
    add('info', 'Shopify payment fees are estimated from SHOPIFY_FEE_PCT / SHOPIFY_FEE_FIXED');
  }

  for (const w of m.warnings) add('warn', w);

  return out.sort((a, b) => ORDER[a.level] - ORDER[b.level]);
}

function averageOrdersBySource(trendBySource) {
  const out = {};
  for (const [src, series] of Object.entries(trendBySource)) {
    const prior = series.slice(0, -1);
    if (prior.length) out[src] = prior.reduce((s, x) => s + x, 0) / prior.length;
  }
  return out;
}
