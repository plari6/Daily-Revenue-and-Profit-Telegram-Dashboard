import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createCsvAdsSource, parseCsv } from '../src/sources/csv-ads.js';
import { aggregateGoogleAds, createGoogleAdsSource } from '../src/sources/google-ads.js';
import { aggregateMetaInsights, createMetaAdsSource } from '../src/sources/meta-ads.js';
import { fakeFetch, noSleep, testConfig } from './helpers.js';

test('Meta insights: spend per day, purchases prefer omni_purchase', () => {
  const rows = aggregateMetaInsights(
    [
      {
        date_start: '2026-11-26',
        spend: '120.50',
        impressions: '5000',
        clicks: '80',
        account_currency: 'USD',
        actions: [{ action_type: 'purchase', value: '3' }, { action_type: 'omni_purchase', value: '4' }],
        action_values: [{ action_type: 'omni_purchase', value: '410.00' }],
      },
    ],
    { dates: ['2026-11-25', '2026-11-26'], currency: 'USD' },
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0].spend, 0);
  assert.deepEqual([rows[1].spend, rows[1].purchases, rows[1].purchaseValue], [120.5, 4, 410]);
});

test('Meta source follows paging and uses a bearer header (token not in URL)', async () => {
  const cfg = testConfig({ META_ACCESS_TOKEN: 'EAAtoken123', META_AD_ACCOUNT_IDS: 'act_111' });
  const fetchImpl = fakeFetch((url, init) => {
    assert.ok(!url.includes('EAAtoken123'));
    assert.equal(init.headers.Authorization, 'Bearer EAAtoken123');
    if (url.includes('/act_111/insights?')) {
      assert.match(decodeURIComponent(url), /"since":"2026-11-25","until":"2026-11-26"/);
      return { body: { data: [{ date_start: '2026-11-25', spend: '10', account_currency: 'EUR' }], paging: { next: 'https://graph.facebook.com/next-page' } } };
    }
    return { body: { data: [{ date_start: '2026-11-26', spend: '20', account_currency: 'EUR' }] } };
  });
  const rows = await createMetaAdsSource(cfg, { fetchImpl, sleep: noSleep }).fetchDays({ dates: ['2026-11-25', '2026-11-26'] });
  assert.deepEqual(rows.map((r) => [r.date, r.spend, r.currency]), [['2026-11-25', 10, 'EUR'], ['2026-11-26', 20, 'EUR']]);
});

test('Google Ads: refresh token -> searchStream, cost micros to money', async () => {
  const cfg = testConfig({
    GOOGLE_ADS_DEVELOPER_TOKEN: 'devtoken1',
    GOOGLE_ADS_CLIENT_ID: 'cid',
    GOOGLE_ADS_CLIENT_SECRET: 'csecret',
    GOOGLE_ADS_REFRESH_TOKEN: 'rtoken1',
    GOOGLE_ADS_CUSTOMER_IDS: '123-456-7890',
    GOOGLE_ADS_LOGIN_CUSTOMER_ID: '999-000-1111',
  });
  const fetchImpl = fakeFetch((url, init) => {
    if (url.includes('oauth2')) {
      assert.match(init.body, /grant_type=refresh_token/);
      return { body: { access_token: 'ya29.x', expires_in: 3600 } };
    }
    assert.match(url, /customers\/1234567890\/googleAds:searchStream/);
    assert.equal(init.headers['login-customer-id'], '9990001111');
    assert.equal(init.headers['developer-token'], 'devtoken1');
    return {
      body: [
        {
          results: [
            { segments: { date: '2026-11-26' }, customer: { currencyCode: 'USD' }, metrics: { costMicros: '45670000', clicks: '12', impressions: '900', conversions: 2.5, conversionsValue: 300 } },
          ],
        },
      ],
    };
  });
  const rows = await createGoogleAdsSource(cfg, { fetchImpl, sleep: noSleep }).fetchDays({ dates: ['2026-11-26'] });
  assert.deepEqual([rows[0].spend, rows[0].clicks, rows[0].purchases, rows[0].purchaseValue], [45.67, 12, 2.5, 300]);
  assert.equal(aggregateGoogleAds([], { dates: ['2026-11-26'], currency: 'USD' })[0].spend, 0);
});

test('CSV ad spend: quoted fields, semicolons, several platforms', async () => {
  assert.deepEqual(parseCsv('date;platform;spend\n2026-11-26;TikTok;"1,200.50"'), [{ date: '2026-11-26', platform: 'TikTok', spend: '1,200.50' }]);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'revpulse-'));
  const file = path.join(dir, 'ads.csv');
  await writeFile(file, 'date,platform,spend,currency\n2026-11-26,TikTok,100,USD\n2026-11-26,TikTok,50,USD\n2026-11-26,Influencer,300,EUR\n2026-11-20,TikTok,999,USD\n');
  const cfg = { ...testConfig(), adsCsv: file };
  const rows = await createCsvAdsSource(cfg).fetchDays({ dates: ['2026-11-26'] });
  assert.deepEqual(
    rows.map((r) => [r.source, r.spend, r.currency]),
    [['tiktok', 150, 'USD'], ['influencer', 300, 'EUR']],
  );
});
