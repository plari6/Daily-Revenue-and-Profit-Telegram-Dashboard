import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeMetrics } from '../src/metrics.js';
import { emptyAdsRow, emptySalesRow } from '../src/sources/rows.js';
import { testConfig } from './helpers.js';

const D = '2026-11-26';

function shopifyRow(over = {}) {
  return {
    ...emptySalesRow(D, 'shopify', 'USD'),
    orders: 10,
    grossSales: 1000,
    discounts: 100,
    returns: 50,
    refunds: 60,
    otherRefunds: 5,
    shipping: 40,
    taxes: 70,
    chargedTotal: 1010,
    cogs: 250,
    uncostedSales: 100,
    ...over,
  };
}

test('profit waterfall with estimated Shopify fees, COGS fallback, shipping and fixed costs', () => {
  const cfg = testConfig({ COGS_PCT: '40', SHOPIFY_FEE_PCT: '2.9', SHOPIFY_FEE_FIXED: '0.30', SHIPPING_COST_PER_ORDER: '6', DAILY_FIXED_COSTS: '100' });
  const ads = { ...emptyAdsRow(D, 'meta', 'USD'), spend: 200, purchaseValue: 600 };
  const m = computeMetrics([shopifyRow(), ads], [D], cfg);

  assert.equal(m.sales.netSales, 850); // 1000 - 100 - 50
  assert.equal(m.profit.revenue, 885); // 850 + 40 shipping - 5 other refunds
  assert.equal(m.costs.cogs, 290); // 250 known + 40% of 100
  assert.equal(m.costs.fees, 32.29); // 2.9% of 1010 + 10 x 0.30
  assert.equal(m.costs.feesEstimated, 32.29);
  assert.equal(m.costs.shippingCosts, 60);
  assert.equal(m.profit.grossProfit, 502.71);
  assert.equal(m.profit.contribution, 302.71);
  assert.equal(m.profit.netProfit, 202.71);
  assert.equal(m.ratios.aov, 85);
  assert.equal(m.ratios.mer, 4.25);
  assert.ok(Math.abs(m.ratios.breakevenRoas - 850 / 502.71) < 1e-9);
  assert.ok(Math.abs(m.ratios.refundRate - 60 / 900) < 1e-9);
  assert.equal(m.ads.meta.spend, 200);
  assert.deepEqual(m.bySource.shopify, { netSales: 850, orders: 10, refunds: 60 });
});

test('Stripe rows use real fees and STRIPE_COGS_PCT; other currencies need FX_RATES', () => {
  const cfg = testConfig({ COGS_PCT: '40', STRIPE_COGS_PCT: '10', FX_RATES: 'EUR=1.10' });
  const stripe = { ...emptySalesRow(D, 'stripe', 'EUR'), orders: 2, grossSales: 100, chargedTotal: 100, uncostedSales: 100, fees: 3 };
  const gbp = { ...emptySalesRow(D, 'stripe', 'GBP'), orders: 1, grossSales: 500, fees: 1 };
  const m = computeMetrics([stripe, gbp], [D], cfg);
  assert.equal(m.sales.netSales, 110);
  assert.equal(m.costs.cogs, 11);
  assert.equal(m.costs.fees, 3.3);
  assert.equal(m.costs.feesEstimated, 0);
  assert.equal(m.sales.orders, 2);
  assert.match(m.warnings[0], /GBP=<rate> to FX_RATES/);
});

test('rows outside the requested days are ignored; empty period has null ratios', () => {
  const cfg = testConfig();
  const m = computeMetrics([shopifyRow({ date: '2026-11-25' })], [D], cfg);
  assert.equal(m.sales.netSales, 0);
  assert.equal(m.ratios.aov, null);
  assert.equal(m.ratios.mer, null);
  assert.equal(m.ratios.breakevenRoas, null);
});

test('fixed costs scale with the number of days; chargebacks reduce revenue', () => {
  const cfg = testConfig({ DAILY_FIXED_COSTS: '50' });
  const m = computeMetrics([shopifyRow({ disputes: 30 })], [D, '2026-11-27', '2026-11-28'], cfg);
  assert.equal(m.costs.fixed, 150);
  assert.equal(m.profit.revenue, 855);
});
