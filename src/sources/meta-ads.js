import { defaultSleep, fetchJson } from '../http.js';
import { emptyAdsRow, tidyRow } from './rows.js';

const PURCHASE_TYPES = ['omni_purchase', 'purchase', 'offsite_conversion.fb_pixel_purchase'];

function pickAction(list) {
  if (!Array.isArray(list)) return 0;
  for (const type of PURCHASE_TYPES) {
    const hit = list.find((a) => a.action_type === type);
    if (hit) return Number(hit.value) || 0;
  }
  return 0;
}

/** Meta insights rows (time_increment=1) -> day rows. Dates are in the ad account's timezone. */
export function aggregateMetaInsights(insights, { dates, currency }) {
  const rows = new Map();
  for (const r of insights) {
    const date = r.date_start;
    if (!dates.includes(date)) continue;
    const cur = String(r.account_currency || currency).toUpperCase();
    const key = `${date}|${cur}`;
    if (!rows.has(key)) rows.set(key, emptyAdsRow(date, 'meta', cur));
    const row = rows.get(key);
    row.spend += Number(r.spend) || 0;
    row.impressions += Number(r.impressions) || 0;
    row.clicks += Number(r.clicks) || 0;
    row.purchases += pickAction(r.actions);
    row.purchaseValue += pickAction(r.action_values);
  }
  const out = [];
  for (const d of dates) {
    const forDay = [...rows.values()].filter((r) => r.date === d);
    out.push(...(forDay.length ? forDay : [emptyAdsRow(d, 'meta', currency)]).map(tidyRow));
  }
  return out;
}

export function createMetaAdsSource(cfg, { fetchImpl = fetch, sleep = defaultSleep } = {}) {
  const { token, accountIds, apiVersion } = cfg.meta;
  const base = `https://graph.facebook.com/${apiVersion}`;
  const get = (url) =>
    fetchJson(url, {
      headers: { Authorization: `Bearer ${token}` },
      fetchImpl,
      sleep,
      secrets: [token],
      label: 'Meta Ads',
      describeError: (b) => b?.error?.message,
    });

  return {
    name: 'meta',
    kind: 'ads',
    cacheable: true,
    async fetchDays({ dates }) {
      const insights = [];
      let currency = cfg.currency;
      for (const id of accountIds) {
        const qs = new URLSearchParams({
          level: 'account',
          fields: 'spend,impressions,clicks,actions,action_values,account_currency',
          time_range: JSON.stringify({ since: dates[0], until: dates[dates.length - 1] }),
          time_increment: '1',
          limit: '500',
        });
        let url = `${base}/act_${id}/insights?${qs}`;
        for (let page = 0; url && page < 50; page++) {
          const res = await get(url);
          insights.push(...(res.data || []));
          url = res.paging?.next || null;
        }
        if (insights[0]?.account_currency) currency = insights[0].account_currency;
      }
      return aggregateMetaInsights(insights, { dates, currency });
    },
    async check() {
      const names = [];
      for (const id of accountIds) {
        const a = await get(`${base}/act_${id}?fields=name,currency,timezone_name,account_status`);
        names.push(`${a.name} (${a.currency}, ${a.timezone_name}${a.account_status === 1 ? '' : ', status ' + a.account_status})`);
      }
      return names.join('; ');
    },
  };
}
