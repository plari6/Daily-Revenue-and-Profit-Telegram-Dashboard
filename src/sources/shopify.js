import { defaultSleep, fetchJson, HttpError } from '../http.js';
import { dayRange, localDate } from '../time.js';
import { emptySalesRow, tidyRow } from './rows.js';

// Orders that were created OR refunded inside the window. Every order created before the window
// end and updated after its start qualifies (a refund updates the order). Sales are dated by
// order creation, refunds by refund creation, the same way Shopify's own sales reports do.
const ORDERS_QUERY = `
query DailyOrders($q: String!, $first: Int!, $after: String) {
  shop { currencyCode }
  orders(first: $first, after: $after, query: $q, sortKey: UPDATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id
      name
      createdAt
      test
      subtotalPriceSet { shopMoney { amount currencyCode } }
      totalShippingPriceSet { shopMoney { amount } }
      totalTaxSet { shopMoney { amount } }
      totalPriceSet { shopMoney { amount } }
      lineItems(first: 50) {
        pageInfo { hasNextPage }
        nodes {
          id
          quantity
          originalTotalSet { shopMoney { amount } }
          variant { inventoryItem { unitCost { amount } } }
        }
      }
      refunds(first: 5) {
        createdAt
        totalRefundedSet { shopMoney { amount } }
        refundLineItems(first: 20) {
          nodes {
            quantity
            restockType
            subtotalSet { shopMoney { amount } }
            totalTaxSet { shopMoney { amount } }
            lineItem { id }
          }
        }
      }
    }
  }
}`;

const amt = (set) => Number(set?.shopMoney?.amount ?? set?.amount ?? 0) || 0;

/**
 * Pure aggregation of Shopify orders into day rows (exported for tests).
 * `dates` must be the local dates to produce rows for; orders outside them are ignored.
 */
export function aggregateShopifyOrders(orders, { dates, tz, currency, warn = () => {} }) {
  const rows = new Map(dates.map((d) => [d, emptySalesRow(d, 'shopify', currency)]));

  for (const o of orders) {
    if (o.test) continue;
    const lines = o.lineItems?.nodes || [];
    if (o.lineItems?.pageInfo?.hasNextPage) warn(`Shopify order ${o.name} has more than 50 line items; extra lines are ignored`);

    // unit cost and discount ratio per line, needed later for refunds of older orders too
    const gross = lines.reduce((s, li) => s + amt(li.originalTotalSet), 0);
    const subtotal = amt(o.subtotalPriceSet);
    const netRatio = gross > 0 ? Math.min(1, subtotal / gross) : 1;
    const costOf = new Map(
      lines.map((li) => {
        const c = li.variant?.inventoryItem?.unitCost?.amount;
        return [li.id, c == null ? null : Number(c)];
      }),
    );

    const created = rows.get(localDate(o.createdAt, tz));
    if (created) {
      created.orders += 1;
      created.grossSales += gross;
      created.discounts += Math.max(0, gross - subtotal);
      created.shipping += amt(o.totalShippingPriceSet);
      created.taxes += amt(o.totalTaxSet);
      created.chargedTotal += amt(o.totalPriceSet);
      for (const li of lines) {
        created.units += li.quantity || 0;
        const cost = costOf.get(li.id);
        if (cost != null) created.cogs += cost * (li.quantity || 0);
        else created.uncostedSales += amt(li.originalTotalSet) * netRatio;
      }
    }

    for (const r of o.refunds || []) {
      const row = rows.get(localDate(r.createdAt, tz));
      if (!row) continue;
      const total = amt(r.totalRefundedSet);
      let products = 0;
      let tax = 0;
      for (const rli of r.refundLineItems?.nodes || []) {
        const sub = amt(rli.subtotalSet);
        products += sub;
        tax += amt(rli.totalTaxSet);
        // Restocked items go back to inventory, so their cost is no longer a cost of this sale.
        if (rli.restockType && rli.restockType !== 'NO_RESTOCK') {
          const cost = costOf.get(rli.lineItem?.id);
          if (cost != null) row.cogs -= cost * (rli.quantity || 0);
          else row.uncostedSales -= sub;
        }
      }
      row.refundCount += 1;
      row.refunds += total;
      row.returns += products;
      row.otherRefunds += Math.max(0, total - products - tax);
    }
  }
  return dates.map((d) => tidyRow(rows.get(d)));
}

export function createShopifySource(cfg, { fetchImpl = fetch, sleep = defaultSleep, logger = console } = {}) {
  const { domain, token, apiVersion } = cfg.shopify;
  const url = `https://${domain}/admin/api/${apiVersion}/graphql.json`;

  async function gql(query, variables) {
    for (let attempt = 0; attempt < 6; attempt++) {
      const data = await fetchJson(url, {
        method: 'POST',
        headers: { 'X-Shopify-Access-Token': token },
        body: { query, variables },
        fetchImpl,
        sleep,
        secrets: [token],
        label: 'Shopify',
        describeError: (b) => (typeof b?.errors === 'string' ? b.errors : b?.errors?.[0]?.message),
      });
      const errors = data.errors || [];
      const throttled = errors.find((e) => e.extensions?.code === 'THROTTLED');
      if (throttled) {
        const t = data.extensions?.cost?.throttleStatus;
        const need = data.extensions?.cost?.requestedQueryCost ?? 500;
        const wait = t ? Math.ceil(((need - t.currentlyAvailable) / (t.restoreRate || 50)) * 1000) + 250 : 2000;
        await sleep(Math.max(500, Math.min(wait, 20000)));
        continue;
      }
      if (errors.length) {
        const e = new HttpError(`Shopify GraphQL: ${errors.map((x) => x.message).join('; ')}`, { status: 200, body: data });
        e.code = errors[0]?.extensions?.code;
        throw e;
      }
      return data.data;
    }
    throw new HttpError('Shopify GraphQL: still throttled after 6 attempts', { retryable: true });
  }

  return {
    name: 'shopify',
    kind: 'sales',
    cacheable: true,
    async fetchDays({ dates, tz }) {
      const start = new Date(dayRange(dates[0], tz).start).toISOString();
      const end = new Date(dayRange(dates[dates.length - 1], tz).end).toISOString();
      const q = `updated_at:>='${start}' AND created_at:<'${end}'`;
      const orders = [];
      let currency = null;
      let after = null;
      let first = cfg.shopify.pageSize;
      for (let page = 0; page < 5000; page++) {
        let data;
        try {
          data = await gql(ORDERS_QUERY, { q, first, after });
        } catch (err) {
          if (err.code === 'MAX_COST_EXCEEDED' && first > 1) {
            first = Math.max(1, Math.floor(first / 2));
            continue;
          }
          throw err;
        }
        currency ||= data.shop?.currencyCode;
        orders.push(...data.orders.nodes);
        if (!data.orders.pageInfo.hasNextPage) break;
        after = data.orders.pageInfo.endCursor;
      }
      return aggregateShopifyOrders(orders, { dates, tz, currency: currency || cfg.currency, warn: (m) => logger.warn?.(m) });
    },
    async check() {
      const d = await gql('{ shop { name currencyCode ianaTimezone } }', {});
      return `${d.shop.name} (${d.shop.currencyCode}, ${d.shop.ianaTimezone})`;
    },
  };
}
