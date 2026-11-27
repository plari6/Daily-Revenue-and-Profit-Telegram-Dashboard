import { createConverter, round2 } from './money.js';
import { sourceLabel } from './sources/index.js';

const SALES_FIELDS = [
  'orders',
  'units',
  'grossSales',
  'discounts',
  'returns',
  'refunds',
  'otherRefunds',
  'refundCount',
  'shipping',
  'taxes',
  'chargedTotal',
  'disputes',
];
const MONEY = new Set(['grossSales', 'discounts', 'returns', 'refunds', 'otherRefunds', 'shipping', 'taxes', 'chargedTotal', 'disputes']);

const div = (a, b) => (b ? a / b : null);

/**
 * Profit model (all amounts converted to the report currency):
 *
 *   Net sales        = gross sales - discounts - returns
 *   Revenue          = net sales + shipping charged - other refunds (shipping/goodwill) - chargebacks
 *   COGS             = known unit costs (Shopify) + COGS_PCT x sales without a cost (STRIPE_COGS_PCT for Stripe)
 *   Payment fees     = real Stripe fees + estimated Shopify fees (SHOPIFY_FEE_PCT x charged + SHOPIFY_FEE_FIXED per order)
 *   Gross profit     = revenue - COGS - payment fees - shipping costs (SHIPPING_COST_PER_ORDER x Shopify orders)
 *   Contribution     = gross profit - ad spend
 *   Net profit       = contribution - fixed costs (DAILY_FIXED_COSTS x days)
 *
 * Taxes are collected for the government, so they are shown but never counted as revenue.
 * MER (blended ROAS) = net sales / ad spend; break-even ROAS = net sales / gross profit.
 */
export function computeMetrics(rows, days, cfg) {
  const fx = createConverter(cfg.currency, cfg.fxRates);
  const daySet = new Set(days);
  const warnings = new Set();
  const sales = Object.fromEntries(SALES_FIELDS.map((k) => [k, 0]));
  const costs = { cogs: 0, fees: 0, feesEstimated: 0, shippingCosts: 0, adSpend: 0, fixed: cfg.costs.dailyFixed * days.length };
  const bySource = {};
  const ads = {};

  for (const r of rows) {
    if (!daySet.has(r.date)) continue;
    if (!fx.canConvert(r.currency)) {
      warnings.add(`${sourceLabel(r.source)} reports in ${r.currency}: add ${r.currency}=<rate> to FX_RATES (left out)`);
      continue;
    }
    const c = (v) => fx.convert(v || 0, r.currency);

    if (r.kind === 'ads') {
      const a = (ads[r.source] ||= { spend: 0, impressions: 0, clicks: 0, purchases: 0, purchaseValue: 0 });
      a.spend += c(r.spend);
      a.impressions += r.impressions || 0;
      a.clicks += r.clicks || 0;
      a.purchases += r.purchases || 0;
      a.purchaseValue += c(r.purchaseValue);
      costs.adSpend += c(r.spend);
      continue;
    }

    for (const k of SALES_FIELDS) sales[k] += MONEY.has(k) ? c(r[k]) : r[k] || 0;

    const cogsPct = r.source === 'stripe' && cfg.costs.stripeCogsPct != null ? cfg.costs.stripeCogsPct : cfg.costs.cogsPct;
    costs.cogs += c(r.cogs) + c(r.uncostedSales) * cogsPct;

    if (r.fees == null) {
      const est = c(r.chargedTotal) * cfg.shopify.feePct + (r.orders || 0) * cfg.shopify.feeFixed;
      costs.fees += est;
      costs.feesEstimated += est;
    } else {
      costs.fees += c(r.fees);
    }
    if (r.source === 'shopify') costs.shippingCosts += (r.orders || 0) * cfg.costs.shippingPerOrder;

    const s = (bySource[r.source] ||= { netSales: 0, orders: 0, refunds: 0 });
    s.netSales += c(r.grossSales) - c(r.discounts) - c(r.returns);
    s.orders += r.orders || 0;
    s.refunds += c(r.refunds);
  }

  const netSales = sales.grossSales - sales.discounts - sales.returns;
  const revenue = netSales + sales.shipping - sales.otherRefunds - sales.disputes;
  const grossProfit = revenue - costs.cogs - costs.fees - costs.shippingCosts;
  const contribution = grossProfit - costs.adSpend;
  const netProfit = contribution - costs.fixed;

  const roundAll = (o) => {
    for (const k of Object.keys(o)) if (typeof o[k] === 'number' && !['orders', 'units', 'refundCount', 'impressions', 'clicks'].includes(k)) o[k] = round2(o[k]);
    return o;
  };
  Object.values(ads).forEach(roundAll);
  Object.values(bySource).forEach(roundAll);

  return {
    days: days.length,
    from: days[0],
    to: days[days.length - 1],
    currency: cfg.currency,
    sales: roundAll({ ...sales, netSales }),
    costs: roundAll(costs),
    profit: roundAll({ revenue, grossProfit, contribution, netProfit }),
    ratios: {
      aov: div(netSales, sales.orders),
      refundRate: div(sales.refunds, sales.grossSales - sales.discounts),
      grossMargin: div(grossProfit, netSales),
      netMargin: div(netProfit, netSales),
      mer: div(netSales, costs.adSpend),
      breakevenRoas: grossProfit > 0 ? netSales / grossProfit : null,
      costPerOrder: div(costs.adSpend, sales.orders),
      adShare: div(costs.adSpend, netSales),
    },
    bySource,
    ads,
    warnings: [...warnings],
  };
}

/** Per-day series for sparklines and best-day checks. */
export function dailySeries(rows, days, cfg) {
  return days.map((d) => {
    const m = computeMetrics(rows, [d], cfg);
    return { date: d, netSales: m.sales.netSales, netProfit: m.profit.netProfit, orders: m.sales.orders, adSpend: m.costs.adSpend };
  });
}
