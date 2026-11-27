import { change, createMoneyFormatter, pct } from './money.js';
import { sourceLabel } from './sources/index.js';

export const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function toPlainText(html) {
  return String(html)
    .replace(/<\/?(b|i|u|code|pre|a)[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}

const BARS = '▁▂▃▄▅▆▇█';
export function sparkline(values) {
  if (!values.length) return '';
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (max === min) return BARS[3].repeat(values.length);
  return values.map((v) => BARS[Math.round(((v - min) / (max - min)) * (BARS.length - 1))]).join('');
}

/** "▲8% vs Tue". `upIsGood=false` for costs (shown the same; the reader knows costs going up is bad). */
export function delta(current, previous, label) {
  const d = change(current, previous);
  if (d == null) return '';
  if (Math.abs(d) < 0.005) return `= ${label}`;
  return `${d > 0 ? '▲' : '▼'}${pct(Math.abs(d), 0)} ${label}`;
}

const ICON = { alert: '🔴', warn: '🟡', good: '🟢', info: 'ℹ️' };

function table(rows) {
  const w = Math.max(...rows.map(([l]) => l.length)) + 2;
  const v = Math.max(...rows.map(([, val]) => val.length));
  return rows.map(([l, val]) => (l === '-' ? '─'.repeat(w + v) : l.padEnd(w) + val.padStart(v))).join('\n');
}

/**
 * Builds the Telegram HTML message.
 * ctx = { period, current, comparisons: { prev?, lastWeek? }, trend, mtd, sourceErrors, sources }
 */
export function formatReport({ ctx, insights = [], summary, cfg }) {
  const fmt = createMoneyFormatter(cfg.currency, cfg.locale);
  const m = ctx.current;
  const comps = Object.values(ctx.comparisons || {});
  const deltas = (pick) =>
    comps
      .map((c) => delta(pick(m), pick(c.metrics), c.label))
      .filter(Boolean)
      .join(' · ');
  const signed = (n) => (Math.abs(n) < 0.005 ? '0' : (n < 0 ? '-' : '') + fmt.plain(Math.abs(n)));
  const neg = (n) => (Math.abs(n) < 0.005 ? '0' : '-' + fmt.plain(Math.abs(n)));
  const L = [];

  L.push(`📊 <b>${esc(ctx.period.title)} · ${esc(cfg.storeName)}</b>${cfg.demo ? ' <i>(demo data)</i>' : ''}`);
  L.push(`<i>${esc(ctx.period.subtitle)}${ctx.period.partial ? ' · so far' : ''}</i>`);
  L.push('');

  const salesDelta = deltas((x) => x.sales.netSales);
  L.push(`💰 <b>Net sales ${esc(fmt.money(m.sales.netSales))}</b>${salesDelta ? '  ' + esc(salesDelta) : ''}`);
  const profitIcon = m.profit.netProfit >= 0 ? '✅' : '🔻';
  const margin = m.ratios.netMargin == null ? '' : ` · ${pct(m.ratios.netMargin)} margin`;
  const profitDelta = deltas((x) => x.profit.netProfit);
  L.push(`${profitIcon} <b>Net profit ${esc(fmt.money(m.profit.netProfit))}</b>${esc(margin)}${profitDelta ? '  ' + esc(profitDelta) : ''}`);
  L.push(`🧾 Orders ${fmt.plain(m.sales.orders)}${m.ratios.aov != null ? ` · AOV ${esc(fmt.full(m.ratios.aov))}` : ''}`);
  L.push(
    `↩️ Refunds ${esc(fmt.money(m.sales.refunds))}${m.sales.refundCount ? ` (${m.sales.refundCount})` : ''}${m.ratios.refundRate != null ? ` · ${pct(m.ratios.refundRate)} of sales` : ''}`,
  );
  if (m.costs.adSpend > 0 || Object.keys(m.ads).length) {
    const roas = m.ratios.mer != null ? ` · ROAS ${m.ratios.mer.toFixed(2)}` : '';
    const be = m.ratios.breakevenRoas != null ? ` (break-even ${m.ratios.breakevenRoas.toFixed(2)})` : '';
    L.push(`📣 Ad spend ${esc(fmt.money(m.costs.adSpend))}${roas}${be}`);
  }
  L.push('');

  const pl = [
    ['Gross sales', signed(m.sales.grossSales)],
    ['Discounts', neg(m.sales.discounts)],
    ['Returns', neg(m.sales.returns)],
    ['Net sales', signed(m.sales.netSales)],
  ];
  if (m.sales.shipping) pl.push(['Shipping charged', '+' + fmt.plain(m.sales.shipping)]);
  if (m.sales.otherRefunds) pl.push(['Other refunds', neg(m.sales.otherRefunds)]);
  if (m.sales.disputes) pl.push(['Chargebacks', neg(m.sales.disputes)]);
  pl.push(['COGS', neg(m.costs.cogs)]);
  pl.push([m.costs.feesEstimated > 0 ? 'Payment fees*' : 'Payment fees', neg(m.costs.fees)]);
  if (m.costs.shippingCosts) pl.push(['Shipping costs', neg(m.costs.shippingCosts)]);
  pl.push(['-', '']);
  pl.push(['Gross profit', signed(m.profit.grossProfit)]);
  pl.push(['Ad spend', neg(m.costs.adSpend)]);
  if (m.costs.fixed) pl.push(['Fixed costs', neg(m.costs.fixed)]);
  pl.push(['-', '']);
  pl.push(['Net profit', signed(m.profit.netProfit)]);
  if (m.sales.taxes) pl.push(['Tax collected', `(${fmt.plain(m.sales.taxes)})`]);
  L.push(`<b>P&amp;L</b> <i>(${esc(cfg.currency)})</i>`);
  L.push(`<pre>${esc(table(pl))}</pre>`);

  const srcs = Object.entries(m.bySource).filter(([, s]) => s.orders || s.netSales);
  if (srcs.length > 1 || (srcs.length === 1 && Object.keys(m.ads).length)) {
    L.push(`<b>Channels</b>  ${srcs.map(([k, s]) => `${esc(sourceLabel(k))} ${esc(fmt.compact(s.netSales))} (${s.orders})`).join(' · ')}`);
  }
  const ads = Object.entries(m.ads).filter(([, a]) => a.spend > 0);
  if (ads.length) {
    const parts = ads.map(([k, a]) => {
      const roas = a.purchaseValue > 0 ? ` · ROAS ${(a.purchaseValue / a.spend).toFixed(1)}*` : '';
      return `${esc(sourceLabel(k))} ${esc(fmt.compact(a.spend))}${roas}`;
    });
    L.push(`<b>Ads</b>  ${parts.join(' · ')}${ads.some(([, a]) => a.purchaseValue > 0) ? '  <i>*platform-reported</i>' : ''}`);
  }
  if (ctx.trend?.length >= 3) {
    L.push(
      `<b>7 days</b>  sales <code>${sparkline(ctx.trend.map((t) => t.netSales))}</code>  profit <code>${sparkline(ctx.trend.map((t) => t.netProfit))}</code>`,
    );
  }
  if (ctx.mtd) {
    const mm = ctx.mtd;
    L.push(
      `<b>Month to date</b>  ${esc(fmt.compact(mm.sales.netSales))} sales · ${esc(fmt.compact(mm.profit.netProfit))} profit${mm.ratios.netMargin != null ? ` · ${pct(mm.ratios.netMargin)}` : ''}`,
    );
  }

  if (insights.length) {
    L.push('');
    L.push('<b>Needs attention</b>');
    for (const i of insights.slice(0, 6)) L.push(`${ICON[i.level] || '•'} ${esc(i.text)}`);
  }

  if (summary?.summary) {
    L.push('');
    L.push(`💡 ${esc(summary.summary)}`);
    if (summary.action) L.push(`👉 <i>${esc(summary.action)}</i>`);
  }

  const notes = [];
  if (m.costs.feesEstimated > 0) notes.push('*Shopify fees estimated');
  if (ctx.sourceErrors?.length) notes.push(`missing: ${ctx.sourceErrors.map((e) => sourceLabel(e.source)).join(', ')}`);
  if (notes.length) L.push(`\n<i>${esc(notes.join(' · '))}</i>`);

  return L.join('\n');
}

/** Splits a long HTML message at line breaks, never inside a <pre> block. */
export function splitMessage(html, max = 4000) {
  if (html.length <= max) return [html];
  const blocks = html.split(/\n(?=<b>|💡|\n)/);
  const out = [];
  let cur = '';
  for (const b of blocks) {
    if (cur && cur.length + b.length + 1 > max) {
      out.push(cur);
      cur = b;
    } else cur = cur ? `${cur}\n${b}` : b;
  }
  if (cur) out.push(cur);
  return out.map((p) => (p.length > max ? p.slice(0, max - 1) + '…' : p));
}
