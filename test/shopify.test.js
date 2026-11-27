import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aggregateShopifyOrders, createShopifySource } from '../src/sources/shopify.js';
import { fakeFetch, noSleep, silentLogger, testConfig } from './helpers.js';

const NY = 'America/New_York';
const money = (amount) => ({ shopMoney: { amount: String(amount), currencyCode: 'USD' } });

function order({ name = '#1001', createdAt = '2026-11-26T15:00:00Z', lines, subtotal, shipping = 5, tax = 8, total, refunds = [], test = false }) {
  return {
    id: `gid://shopify/Order/${name}`,
    name,
    createdAt,
    test,
    subtotalPriceSet: money(subtotal),
    totalShippingPriceSet: money(shipping),
    totalTaxSet: money(tax),
    totalPriceSet: money(total ?? subtotal + shipping + tax),
    lineItems: {
      pageInfo: { hasNextPage: false },
      nodes: lines.map((l, i) => ({
        id: `li${name}${i}`,
        quantity: l.qty,
        originalTotalSet: money(l.price * l.qty),
        variant: { inventoryItem: { unitCost: l.cost == null ? null : { amount: String(l.cost) } } },
      })),
    },
    refunds,
  };
}

test('sales are dated by order creation, refunds by refund date, test orders skipped', () => {
  const o1 = order({ lines: [{ price: 50, qty: 2, cost: 20 }, { price: 30, qty: 1, cost: null }], subtotal: 117 }); // 130 gross, 13 discount
  const o2 = order({
    name: '#900',
    createdAt: '2026-11-20T15:00:00Z', // older order refunded on the 26th
    lines: [{ price: 40, qty: 1, cost: 15 }],
    subtotal: 40,
    refunds: [
      {
        createdAt: '2026-11-26T20:00:00Z',
        totalRefundedSet: money(48.2), // 40 product + 3.2 tax + 5 shipping
        refundLineItems: {
          nodes: [{ quantity: 1, restockType: 'RETURN', subtotalSet: money(40), totalTaxSet: money(3.2), lineItem: { id: 'li#9000' } }],
        },
      },
    ],
  });
  const t = order({ name: '#T', lines: [{ price: 999, qty: 1, cost: 1 }], subtotal: 999, test: true });
  // created 01:00 local on the 27th in UTC terms is still the 26th in New York
  const late = order({ name: '#1002', createdAt: '2026-11-27T04:30:00Z', lines: [{ price: 10, qty: 1, cost: 4 }], subtotal: 10, shipping: 0, tax: 0 });

  const [row] = aggregateShopifyOrders([o1, o2, t, late], { dates: ['2026-11-26'], tz: NY, currency: 'USD' });
  assert.equal(row.orders, 2);
  assert.equal(row.units, 4);
  assert.equal(row.grossSales, 140);
  assert.equal(row.discounts, 13);
  assert.equal(row.shipping, 5);
  assert.equal(row.taxes, 8);
  assert.equal(row.returns, 40);
  assert.equal(row.refunds, 48.2);
  assert.equal(row.otherRefunds, 5);
  assert.equal(row.refundCount, 1);
  // COGS: 2x20 + 4 sold, minus 15 for the restocked return
  assert.equal(row.cogs, 29);
  // uncosted line 30 x (117/130) discount ratio
  assert.equal(row.uncostedSales, 27);
  assert.equal(row.fees, null);
});

test('NO_RESTOCK refunds keep COGS (the goods are lost)', () => {
  const o = order({
    lines: [{ price: 40, qty: 1, cost: 15 }],
    subtotal: 40,
    refunds: [
      {
        createdAt: '2026-11-26T20:00:00Z',
        totalRefundedSet: money(40),
        refundLineItems: { nodes: [{ quantity: 1, restockType: 'NO_RESTOCK', subtotalSet: money(40), totalTaxSet: money(0), lineItem: { id: 'li#10010' } }] },
      },
    ],
  });
  const [row] = aggregateShopifyOrders([o], { dates: ['2026-11-26'], tz: NY, currency: 'USD' });
  assert.equal(row.cogs, 15);
  assert.equal(row.returns, 40);
});

test('source pages through orders, waits when throttled and halves page size on MAX_COST_EXCEEDED', async () => {
  const cfg = testConfig({ SHOPIFY_STORE_DOMAIN: 'acme', SHOPIFY_ACCESS_TOKEN: 'shpat_secret_123' });
  assert.equal(cfg.shopify.domain, 'acme.myshopify.com');
  const sleeps = [];
  const fetchImpl = fakeFetch((url, init, n) => {
    assert.match(url, /acme\.myshopify\.com\/admin\/api\/2026-07\/graphql\.json/);
    assert.equal(init.headers['X-Shopify-Access-Token'], 'shpat_secret_123');
    const vars = JSON.parse(init.body).variables;
    if (n === 1) return { body: { errors: [{ message: 'Query cost is 1500', extensions: { code: 'MAX_COST_EXCEEDED' } }] } };
    if (n === 2) {
      assert.equal(vars.first, 5);
      return { body: { errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }], extensions: { cost: { requestedQueryCost: 300, throttleStatus: { currentlyAvailable: 100, restoreRate: 50 } } } } };
    }
    if (n === 3) {
      assert.match(vars.q, /updated_at:>='2026-11-26T05:00:00.000Z' AND created_at:<'2026-11-27T05:00:00.000Z'/);
      return { body: { data: { shop: { currencyCode: 'USD' }, orders: { pageInfo: { hasNextPage: true, endCursor: 'c1' }, nodes: [order({ lines: [{ price: 10, qty: 1, cost: 2 }], subtotal: 10 })] } } } };
    }
    assert.equal(vars.after, 'c1');
    return { body: { data: { shop: { currencyCode: 'USD' }, orders: { pageInfo: { hasNextPage: false }, nodes: [order({ name: '#2', lines: [{ price: 20, qty: 1, cost: 5 }], subtotal: 20 })] } } } };
  });
  const src = createShopifySource(cfg, { fetchImpl, sleep: async (ms) => sleeps.push(ms), logger: silentLogger });
  const rows = await src.fetchDays({ dates: ['2026-11-26'], tz: NY });
  assert.equal(rows[0].orders, 2);
  assert.equal(rows[0].grossSales, 30);
  assert.equal(fetchImpl.calls.length, 4);
  assert.equal(sleeps[0], 4250); // (300-100)/50 s + 250 ms
});

test('Shopify auth errors are readable and never contain the token', async () => {
  const cfg = testConfig({ SHOPIFY_STORE_DOMAIN: 'acme.myshopify.com', SHOPIFY_ACCESS_TOKEN: 'shpat_secret_123' });
  const fetchImpl = fakeFetch(() => ({ status: 401, body: { errors: '[API] Invalid API key or access token (unrecognized login or wrong password) shpat_secret_123' } }));
  const src = createShopifySource(cfg, { fetchImpl, sleep: noSleep });
  await assert.rejects(src.fetchDays({ dates: ['2026-11-26'], tz: NY }), (e) => /Shopify 401: \[API\] Invalid API key/.test(e.message) && !e.message.includes('shpat_secret_123'));
});
