import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLLMRouter } from '../src/ai/index.js';
import { collectRows } from '../src/collector.js';
import { buildFacts, isGrounded, ruleSummary, writeSummary } from '../src/commentary.js';
import { esc, formatReport, sparkline, splitMessage, toPlainText } from '../src/format.js';
import { buildInsights } from '../src/insights.js';
import { buildReport } from '../src/report.js';
import { createDemoSources } from '../src/sources/demo.js';
import { emptyAdsRow, emptySalesRow } from '../src/sources/rows.js';
import { memoryCache, silentLogger, testConfig } from './helpers.js';

const NOW = Date.parse('2026-11-27T15:00:00Z');
const NY = 'America/New_York';

function fakeSource(name, { kind = 'sales', perDay = () => ({}), fail = false, cacheable = true } = {}) {
  const calls = [];
  return {
    name,
    kind,
    cacheable,
    calls,
    async fetchDays({ dates }) {
      calls.push(dates);
      if (fail) throw new Error(`${name} 401: bad token`);
      return dates.map((d) =>
        kind === 'ads' ? { ...emptyAdsRow(d, name, 'USD'), spend: 100, ...perDay(d) } : { ...emptySalesRow(d, name, 'USD'), orders: 10, grossSales: 1000, chargedTotal: 1000, ...perDay(d) },
      );
    },
  };
}

test('collector: settled days are cached, today is not, a failing source is isolated', async () => {
  const cache = memoryCache();
  const shop = fakeSource('shopify');
  const bad = fakeSource('stripe', { fail: true });
  const dates = ['2026-11-25', '2026-11-26', '2026-11-27'];
  const r1 = await collectRows({ sources: [shop, bad], dates, tz: NY, cache, now: NOW, settleHours: 6, logger: silentLogger });
  assert.equal(r1.rows.length, 3);
  assert.deepEqual(r1.errors, [{ source: 'stripe', message: 'stripe 401: bad token' }]);
  assert.ok(cache.m.has('shopify|2026-11-25'));
  assert.ok(!cache.m.has('shopify|2026-11-27')); // today: still changing

  // 26th ended 05:00Z on the 27th; at 15:00Z that is 10 h ago > 6 h settle -> cached
  assert.ok(cache.m.has('shopify|2026-11-26'));
  await collectRows({ sources: [shop], dates, tz: NY, cache, now: NOW, logger: silentLogger });
  assert.deepEqual(shop.calls[1], ['2026-11-27']); // only the missing day is fetched again

  await collectRows({ sources: [shop], dates, tz: NY, cache, now: NOW, refresh: true, logger: silentLogger });
  assert.equal(shop.calls[2].length, 3);
});

test('insights flag losses, unprofitable ads, refunds, outages and sales drops', async () => {
  const cfg = testConfig({ COGS_PCT: '60', REFUND_RATE_ALERT: '5' });
  const shop = fakeSource('shopify', {
    perDay: (d) => (d === '2026-11-26' ? { orders: 0, grossSales: 0, chargedTotal: 0, uncostedSales: 0 } : { uncostedSales: 1000 }),
  });
  const stripe = fakeSource('stripe', {
    perDay: (d) => ({ fees: 30, uncostedSales: 1000, refunds: d === '2026-11-26' ? 200 : 0, returns: d === '2026-11-26' ? 200 : 0 }),
  });
  const meta = fakeSource('meta', { kind: 'ads', perDay: (d) => ({ spend: d === '2026-11-26' ? 900 : 100 }) });
  const r = await buildReport({ cfg: { ...cfg, aiSummary: false }, sources: [shop, stripe, meta], now: NOW, logger: silentLogger });
  const texts = r.insights.map((i) => `${i.level}: ${i.text}`);
  assert.ok(texts.some((t) => /^alert: Lost \$/.test(t)), texts.join('\n'));
  assert.ok(texts.some((t) => /^alert: Ads are not paying back/.test(t)) || texts.some((t) => /Gross profit is zero/.test(t)));
  assert.ok(texts.some((t) => /^alert: Shopify reported 0 orders \(usually ~10\/day\)/.test(t)));
  assert.ok(texts.some((t) => /^warn: Refund rate 20%/.test(t)));
  assert.ok(texts.some((t) => /^warn: Net sales down 60% vs last Thu/.test(t)));
  assert.ok(texts.some((t) => /^warn: Ad spend up 800%/.test(t)));
  assert.equal(r.insights[0].level, 'alert');
});

test('demo report renders a complete Telegram message', async () => {
  const cfg = { ...testConfig(), costs: { cogsPct: 0.35, stripeCogsPct: 0.1, shippingPerOrder: 6.5, dailyFixed: 450 }, fxRates: { EUR: 1.08 }, aiSummary: false, demo: true };
  const r = await buildReport({ cfg, sources: createDemoSources(), now: NOW, logger: silentLogger });
  for (const part of ['Daily P&amp;L', 'Net sales', 'Net profit', 'Refunds', 'Ad spend', '<pre>', 'Month to date', '7 days', 'Channels', '💡']) {
    assert.ok(r.html.includes(part), `missing ${part}`);
  }
  assert.ok(r.html.length < 4096);
  assert.equal(r.summary.source, 'rules');
  // same date -> same numbers (deterministic demo)
  const again = await buildReport({ cfg, sources: createDemoSources(), now: NOW, logger: silentLogger });
  assert.equal(again.html, r.html);
});

test('format helpers: escaping, sparkline, splitting', () => {
  assert.equal(esc('<b>&'), '&lt;b&gt;&amp;');
  assert.equal(toPlainText('<b>P&amp;L</b> &lt;x&gt;'), 'P&L <x>');
  assert.equal(sparkline([1, 2, 3, 4, 5, 6, 7, 8]), '▁▂▃▄▅▆▇█');
  assert.equal(sparkline([5, 5]), '▄▄');
  const big = Array.from({ length: 50 }, (_, i) => `<b>Section ${i}</b>\n${'x'.repeat(150)}`).join('\n');
  const parts = splitMessage(big, 1000);
  assert.ok(parts.length > 5 && parts.every((p) => p.length <= 1000));
});

test('store names and source errors are HTML-escaped', async () => {
  const cfg = { ...testConfig({ STORE_NAME: 'Tom & <Jerry>' }), aiSummary: false };
  const r = await buildReport({ cfg, sources: [fakeSource('shopify'), fakeSource('stripe', { fail: true })], now: NOW, logger: silentLogger });
  assert.ok(r.html.includes('Tom &amp; &lt;Jerry&gt;'));
  assert.ok(r.html.includes('Stripe data missing'));
  assert.ok(r.html.includes('missing: Stripe'));
});

// ---- AI summary over the fallback router (fake providers, no network) ----

async function ctxForAi() {
  const cfg = { ...testConfig({ GEMINI_API_KEY: 'x' }), aiSummary: true };
  const r = await buildReport({ cfg: { ...cfg, aiSummary: false }, sources: [fakeSource('shopify'), fakeSource('meta', { kind: 'ads' })], now: NOW, logger: silentLogger });
  return { cfg, ctx: r.ctx, insights: r.insights };
}

function routerWith(responses) {
  const providers = {};
  const chain = responses.map((resp, i) => {
    providers[`p${i}`] = {
      configured: true,
      async complete() {
        if (resp instanceof Error) throw resp;
        return { text: resp };
      },
    };
    return { provider: `p${i}`, model: 'm' };
  });
  return createLLMRouter({ chain, providers, hedgeAfterMs: 0 });
}

test('AI summary: grounded answer is used', async () => {
  const { cfg, ctx, insights } = await ctxForAi();
  const facts = buildFacts(ctx, insights, cfg);
  const good = JSON.stringify({ summary: `Net sales were ${facts.netSales} and net profit ${facts.netProfit}, steady versus last week.`, action: 'Keep ad budgets as they are.' });
  const s = await writeSummary({ ctx, insights, cfg, ai: routerWith([good]), logger: silentLogger });
  assert.equal(s.source, 'p0:m');
  assert.match(s.summary, /Net sales were \$1,000/);
});

test('AI summary: invented numbers move to the next model, total failure falls back to rules', async () => {
  const { cfg, ctx, insights } = await ctxForAi();
  const invented = JSON.stringify({ summary: 'Net sales hit $98,765 thanks to a 37.5% conversion jump on mobile.', action: 'x' });
  const facts = buildFacts(ctx, insights, cfg);
  assert.equal(isGrounded(JSON.parse(invented).summary, facts), false);
  const good = JSON.stringify({ summary: `Net profit came in at ${facts.netProfit} on ${facts.netSales} of net sales.`, action: 'Check ads.' });

  const s1 = await writeSummary({ ctx, insights, cfg, ai: routerWith([invented, good]), logger: silentLogger });
  assert.equal(s1.source, 'p1:m');

  const s2 = await writeSummary({ ctx, insights, cfg, ai: routerWith([invented, new Error('503 overloaded'), 'not json']), logger: silentLogger });
  assert.equal(s2.source, 'rules');
  assert.deepEqual(s2, ruleSummary(ctx, insights, cfg));
});

test('formatReport includes the AI action line', async () => {
  const { cfg, ctx, insights } = await ctxForAi();
  const html = formatReport({ ctx, insights, summary: { summary: 'All good today, nothing unusual.', action: 'Raise the Meta budget' }, cfg });
  assert.ok(html.includes('👉 <i>Raise the Meta budget</i>'));
  assert.ok(buildInsights({ ctx, cfg }).every((i) => typeof i.text === 'string'));
});
