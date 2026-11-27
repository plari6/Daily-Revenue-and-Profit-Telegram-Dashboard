import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aggregateStripeTransactions, createStripeSource } from '../src/sources/stripe.js';
import { fakeFetch, noSleep, testConfig } from './helpers.js';

const NY = 'America/New_York';
const at = (iso) => Math.floor(Date.parse(iso) / 1000);

test('balance transactions map to sales, refunds, disputes and real fees', () => {
  const t = '2026-11-26T18:00:00Z';
  const txns = [
    { id: 'a', created: at(t), currency: 'usd', amount: 10000, fee: 320, reporting_category: 'charge' },
    { id: 'b', created: at(t), currency: 'usd', amount: 5000, fee: 175, reporting_category: 'charge' },
    { id: 'c', created: at(t), currency: 'usd', amount: -2000, fee: 0, reporting_category: 'refund' },
    { id: 'd', created: at(t), currency: 'usd', amount: -5000, fee: 1500, reporting_category: 'dispute' },
    { id: 'e', created: at(t), currency: 'usd', amount: -999, fee: 0, reporting_category: 'fee' },
    { id: 'f', created: at(t), currency: 'usd', amount: -100000, fee: 0, reporting_category: 'payout' },
    { id: 'g', created: at('2026-11-27T06:00:00Z'), currency: 'usd', amount: 777, fee: 1, reporting_category: 'charge' }, // next local day
  ];
  const [row] = aggregateStripeTransactions(txns, { dates: ['2026-11-26'], tz: NY, currency: 'USD' });
  assert.equal(row.orders, 2);
  assert.equal(row.grossSales, 150);
  assert.equal(row.refunds, 20);
  assert.equal(row.returns, 20);
  assert.equal(row.disputes, 50);
  assert.equal(row.fees, 29.94); // 3.20 + 1.75 + 15.00 dispute fee + 9.99 other Stripe fee
  assert.equal(row.uncostedSales, 130);
});

test('zero-decimal currencies and days without activity', () => {
  const rows = aggregateStripeTransactions(
    [{ created: at('2026-11-26T18:00:00Z'), currency: 'jpy', amount: 5000, fee: 180, reporting_category: 'charge' }],
    { dates: ['2026-11-25', '2026-11-26'], tz: NY, currency: 'JPY' },
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0].grossSales, 0);
  assert.equal(rows[0].fees, 0);
  assert.equal(rows[1].grossSales, 5000);
  assert.equal(rows[1].currency, 'JPY');
});

test('source paginates with starting_after and sends Stripe-Account', async () => {
  const cfg = testConfig({ STRIPE_SECRET_KEY: 'sk_test_abcdef', STRIPE_ACCOUNT: 'acct_123' });
  const fetchImpl = fakeFetch((url, init) => {
    assert.equal(init.headers.Authorization, 'Bearer sk_test_abcdef');
    assert.equal(init.headers['Stripe-Account'], 'acct_123');
    if (url.includes('/balance?') || url.endsWith('/balance')) return { body: { available: [{ currency: 'usd' }] } };
    const u = new URL(url);
    assert.equal(u.searchParams.get('created[gte]'), String(at('2026-11-26T05:00:00Z')));
    if (!u.searchParams.get('starting_after')) {
      return { body: { has_more: true, data: [{ id: 'txn_1', created: at('2026-11-26T18:00:00Z'), currency: 'usd', amount: 1000, fee: 59, reporting_category: 'charge' }] } };
    }
    assert.equal(u.searchParams.get('starting_after'), 'txn_1');
    return { body: { has_more: false, data: [{ id: 'txn_2', created: at('2026-11-26T19:00:00Z'), currency: 'usd', amount: 2000, fee: 88, reporting_category: 'charge' }] } };
  });
  const rows = await createStripeSource(cfg, { fetchImpl, sleep: noSleep }).fetchDays({ dates: ['2026-11-26'], tz: NY });
  assert.equal(rows[0].orders, 2);
  assert.equal(rows[0].grossSales, 30);
});

test('Stripe 429 is retried, 401 is not', async () => {
  const cfg = testConfig({ STRIPE_SECRET_KEY: 'sk_live_abcdef' });
  let n = 0;
  const flaky = fakeFetch((url) => {
    if (url.endsWith('/balance')) return { body: { available: [{ currency: 'usd' }] } };
    n++;
    return n === 1 ? { status: 429, headers: { 'retry-after': '1' }, body: { error: { message: 'Too many requests' } } } : { body: { has_more: false, data: [] } };
  });
  await createStripeSource(cfg, { fetchImpl: flaky, sleep: noSleep }).fetchDays({ dates: ['2026-11-26'], tz: NY });
  assert.equal(n, 2);

  const denied = fakeFetch(() => ({ status: 401, body: { error: { message: 'Invalid API Key provided: sk_live_abcdef' } } }));
  await assert.rejects(
    createStripeSource(cfg, { fetchImpl: denied, sleep: noSleep }).fetchDays({ dates: ['2026-11-26'], tz: NY }),
    (e) => e.message.startsWith('Stripe 401') && !e.message.includes('sk_live_abcdef'),
  );
  assert.equal(denied.calls.length, 1);
});
