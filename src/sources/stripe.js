import { defaultSleep, fetchJson } from '../http.js';
import { fromMinor } from '../money.js';
import { dayRange, localDate } from '../time.js';
import { emptySalesRow, tidyRow } from './rows.js';

const API = 'https://api.stripe.com/v1';

/**
 * Pure aggregation of Stripe balance transactions into day rows (exported for tests).
 * Balance transactions are in the balance (settlement) currency and carry the real Stripe fee,
 * so fees are exact, not estimated. Grouped by `reporting_category`:
 *   charge / partial_capture_reversal -> sales, refund / refund_failure -> refunds,
 *   dispute / dispute_reversal -> chargebacks, fee -> other Stripe fees (Billing, Radar, ...).
 */
export function aggregateStripeTransactions(txns, { dates, tz, currency }) {
  const rows = new Map();
  const rowFor = (date, cur) => {
    const key = `${date}|${cur}`;
    if (!rows.has(key)) rows.set(key, { ...emptySalesRow(date, 'stripe', cur), fees: 0 });
    return rows.get(key);
  };
  const wanted = new Set(dates);

  for (const t of txns) {
    const date = localDate(t.created * 1000, tz);
    if (!wanted.has(date)) continue;
    const cur = String(t.currency || currency).toUpperCase();
    const row = rowFor(date, cur);
    const amount = fromMinor(t.amount, cur);
    const fee = fromMinor(t.fee, cur);
    switch (t.reporting_category) {
      case 'charge':
        row.orders += 1;
        row.grossSales += amount;
        row.chargedTotal += amount;
        row.fees += fee;
        break;
      case 'partial_capture_reversal':
        row.grossSales += amount; // negative
        row.chargedTotal += amount;
        break;
      case 'refund':
        row.refundCount += 1;
        row.refunds += -amount;
        row.returns += -amount;
        row.fees += fee;
        break;
      case 'refund_failure':
        row.refunds -= amount;
        row.returns -= amount;
        break;
      case 'dispute':
        row.disputes += -amount;
        row.fees += fee;
        break;
      case 'dispute_reversal':
        row.disputes -= amount;
        row.fees += fee;
        break;
      case 'fee':
        row.fees += -amount;
        break;
      default:
        // payouts, transfers, top-ups, connect reserves... are money movement, not P&L
        break;
    }
  }

  const out = [];
  for (const d of dates) {
    const forDay = [...rows.values()].filter((r) => r.date === d);
    if (!forDay.length) forDay.push({ ...emptySalesRow(d, 'stripe', currency), fees: 0 });
    for (const r of forDay) {
      r.uncostedSales = r.grossSales - r.returns;
      out.push(tidyRow(r));
    }
  }
  return out;
}

export function createStripeSource(cfg, { fetchImpl = fetch, sleep = defaultSleep } = {}) {
  const { key, account } = cfg.stripe;
  const headers = { Authorization: `Bearer ${key}` };
  if (account) headers['Stripe-Account'] = account;
  const call = (path) =>
    fetchJson(`${API}${path}`, { headers, fetchImpl, sleep, secrets: [key], label: 'Stripe', describeError: (b) => b?.error?.message });

  let defaultCurrency;
  async function balanceCurrency() {
    if (!defaultCurrency) {
      const bal = await call('/balance');
      defaultCurrency = String(bal.available?.[0]?.currency || cfg.currency).toUpperCase();
    }
    return defaultCurrency;
  }

  return {
    name: 'stripe',
    kind: 'sales',
    cacheable: true,
    async fetchDays({ dates, tz }) {
      const gte = Math.floor(dayRange(dates[0], tz).start / 1000);
      const lt = Math.floor(dayRange(dates[dates.length - 1], tz).end / 1000);
      const txns = [];
      let startingAfter = null;
      for (let page = 0; page < 2000; page++) {
        const qs = new URLSearchParams({ limit: '100', 'created[gte]': String(gte), 'created[lt]': String(lt) });
        if (startingAfter) qs.set('starting_after', startingAfter);
        const res = await call(`/balance_transactions?${qs}`);
        txns.push(...res.data);
        if (!res.has_more || !res.data.length) break;
        startingAfter = res.data[res.data.length - 1].id;
      }
      return aggregateStripeTransactions(txns, { dates, tz, currency: await balanceCurrency() });
    },
    async check() {
      const acct = await call('/account').catch(() => null);
      const cur = await balanceCurrency();
      const mode = key.includes('_test_') ? 'test mode' : 'live mode';
      return `${acct?.settings?.dashboard?.display_name || acct?.business_profile?.name || 'account'} (${cur}, ${mode})`;
    },
  };
}
