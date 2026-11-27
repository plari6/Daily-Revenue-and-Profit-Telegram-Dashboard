import { parseDate, weekdayIndex } from '../time.js';
import { emptyAdsRow, emptySalesRow, tidyRow } from './rows.js';

// Deterministic fake data so `--demo` works without any credentials and gives the same
// numbers for the same date on every run (useful for screenshots and sales calls).

function seeded(str) {
  let h = 2166136261;
  for (const ch of str) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}

const WEEKDAY_FACTOR = [1.15, 0.92, 0.95, 1.0, 1.05, 1.12, 1.2]; // Sun..Sat

function growth(date) {
  const { y, m, d } = parseDate(date);
  const daysSince = (Date.UTC(y, m - 1, d) - Date.UTC(2026, 0, 1)) / 86400000;
  return 1 + daysSince * 0.0008;
}

function shopifyDay(date) {
  const rnd = seeded(`shopify:${date}`);
  const f = WEEKDAY_FACTOR[weekdayIndex(date)] * growth(date) * (0.85 + rnd() * 0.3);
  const row = emptySalesRow(date, 'shopify', 'USD');
  row.orders = Math.round(118 * f);
  row.units = Math.round(row.orders * (1.6 + rnd() * 0.3));
  const aov = 78 + rnd() * 14;
  row.grossSales = row.orders * aov;
  row.discounts = row.grossSales * (0.06 + rnd() * 0.04);
  const net = row.grossSales - row.discounts;
  row.shipping = row.orders * 4.2;
  row.taxes = net * 0.07;
  row.chargedTotal = net + row.shipping + row.taxes;
  row.refundCount = Math.round(row.orders * (0.02 + rnd() * 0.03));
  row.returns = row.refundCount * aov * 0.9;
  row.otherRefunds = row.refundCount * 3;
  row.refunds = row.returns * 1.07 + row.otherRefunds;
  row.cogs = net * 0.3; // most variants have a unit cost in Shopify
  row.uncostedSales = net * 0.12; // the rest falls back to COGS_PCT
  if (rnd() < 0.08) row.disputes = 80 + rnd() * 120;
  return tidyRow(row);
}

function stripeDay(date) {
  const rnd = seeded(`stripe:${date}`);
  const row = emptySalesRow(date, 'stripe', 'EUR');
  row.orders = Math.round((22 + rnd() * 10) * growth(date));
  row.grossSales = row.orders * (49 + rnd() * 6);
  row.chargedTotal = row.grossSales;
  row.refundCount = rnd() < 0.5 ? 1 : 0;
  row.returns = row.refundCount * 49;
  row.refunds = row.returns;
  row.uncostedSales = row.grossSales - row.returns;
  row.fees = row.grossSales * 0.015 + row.orders * 0.25;
  return tidyRow(row);
}

function metaDay(date) {
  const rnd = seeded(`meta:${date}`);
  const row = emptyAdsRow(date, 'meta', 'USD');
  row.spend = 1850 * growth(date) * (0.9 + rnd() * 0.25);
  row.impressions = Math.round(row.spend * 55);
  row.clicks = Math.round(row.impressions * 0.012);
  row.purchases = Math.round(row.spend / 32);
  row.purchaseValue = row.purchases * 84;
  return tidyRow(row);
}

function googleDay(date) {
  const rnd = seeded(`google:${date}`);
  const row = emptyAdsRow(date, 'google', 'USD');
  row.spend = 640 * growth(date) * (0.9 + rnd() * 0.2);
  row.impressions = Math.round(row.spend * 40);
  row.clicks = Math.round(row.impressions * 0.03);
  row.purchases = Math.round(row.spend / 26);
  row.purchaseValue = row.purchases * 88;
  return tidyRow(row);
}

export function createDemoSources() {
  const make = (name, kind, fn) => ({
    name,
    kind,
    cacheable: false,
    demo: true,
    async fetchDays({ dates }) {
      return dates.map(fn);
    },
    async check() {
      return 'demo data';
    },
  });
  return [make('shopify', 'sales', shopifyDay), make('stripe', 'sales', stripeDay), make('meta', 'ads', metaDay), make('google', 'ads', googleDay)];
}
