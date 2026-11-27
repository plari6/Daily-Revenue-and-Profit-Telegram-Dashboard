import { defaultSleep, fetchJson } from '../http.js';
import { emptyAdsRow, tidyRow } from './rows.js';

/** searchStream batches -> day rows. Dates are in each Google Ads account's timezone. */
export function aggregateGoogleAds(batches, { dates, currency }) {
  const rows = new Map();
  for (const batch of batches) {
    for (const r of batch.results || []) {
      const date = r.segments?.date;
      if (!dates.includes(date)) continue;
      const cur = String(r.customer?.currencyCode || currency).toUpperCase();
      const key = `${date}|${cur}`;
      if (!rows.has(key)) rows.set(key, emptyAdsRow(date, 'google', cur));
      const row = rows.get(key);
      row.spend += Number(r.metrics?.costMicros || 0) / 1e6;
      row.impressions += Number(r.metrics?.impressions || 0);
      row.clicks += Number(r.metrics?.clicks || 0);
      row.purchases += Number(r.metrics?.conversions || 0);
      row.purchaseValue += Number(r.metrics?.conversionsValue || 0);
    }
  }
  const out = [];
  for (const d of dates) {
    const forDay = [...rows.values()].filter((r) => r.date === d);
    out.push(...(forDay.length ? forDay : [emptyAdsRow(d, 'google', currency)]).map(tidyRow));
  }
  return out;
}

export function createGoogleAdsSource(cfg, { fetchImpl = fetch, sleep = defaultSleep } = {}) {
  const g = cfg.googleAds;
  const secrets = [g.developerToken, g.clientSecret, g.refreshToken];
  let token = null;
  let tokenExp = 0;

  async function accessToken() {
    if (token && Date.now() < tokenExp - 60000) return token;
    const res = await fetchJson('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: g.clientId || '',
        client_secret: g.clientSecret || '',
        refresh_token: g.refreshToken,
        grant_type: 'refresh_token',
      }).toString(),
      fetchImpl,
      sleep,
      secrets,
      label: 'Google OAuth',
      describeError: (b) => b?.error_description || b?.error,
    });
    token = res.access_token;
    tokenExp = Date.now() + (res.expires_in || 3600) * 1000;
    return token;
  }

  async function search(customerId, query) {
    const headers = { Authorization: `Bearer ${await accessToken()}`, 'developer-token': g.developerToken };
    if (g.loginCustomerId) headers['login-customer-id'] = g.loginCustomerId;
    const res = await fetchJson(`https://googleads.googleapis.com/${g.apiVersion}/customers/${customerId}/googleAds:searchStream`, {
      method: 'POST',
      headers,
      body: { query },
      fetchImpl,
      sleep,
      secrets: [...secrets, token],
      label: 'Google Ads',
      describeError: (b) => {
        const e = Array.isArray(b) ? b[0]?.error : b?.error;
        const detail = e?.details?.[0]?.errors?.[0]?.message;
        return detail || e?.message;
      },
    });
    return Array.isArray(res) ? res : [res];
  }

  return {
    name: 'google',
    kind: 'ads',
    cacheable: true,
    async fetchDays({ dates }) {
      const query =
        'SELECT segments.date, customer.currency_code, metrics.cost_micros, metrics.impressions, metrics.clicks, ' +
        'metrics.conversions, metrics.conversions_value FROM customer ' +
        `WHERE segments.date BETWEEN '${dates[0]}' AND '${dates[dates.length - 1]}'`;
      const batches = [];
      for (const id of g.customerIds) batches.push(...(await search(id, query)));
      return aggregateGoogleAds(batches, { dates, currency: cfg.currency });
    },
    async check() {
      const out = [];
      for (const id of g.customerIds) {
        const b = await search(id, 'SELECT customer.descriptive_name, customer.currency_code, customer.time_zone FROM customer LIMIT 1');
        const c = b[0]?.results?.[0]?.customer || {};
        out.push(`${c.descriptiveName || id} (${c.currencyCode}, ${c.timeZone})`);
      }
      return out.join('; ');
    },
  };
}
