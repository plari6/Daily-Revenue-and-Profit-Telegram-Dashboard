// One row per source per local day. Sales sources and ad sources share this shape so rows can be
// cached, summed and converted to the report currency the same way.
//
// Sales fields (in the source currency, major units):
//   orders, units      count of orders / items created that day
//   grossSales         product price x quantity before discounts
//   discounts          product discounts
//   returns            refunded product value (refunds dated that day)
//   refunds            all cash refunded that day (products + shipping + tax + goodwill)
//   otherRefunds       refunded shipping and goodwill amounts (not products, not tax)
//   refundCount        number of refunds issued that day
//   shipping, taxes    charged to customers on that day's orders
//   chargedTotal       what customers paid on that day's orders (basis for fee estimates)
//   disputes           chargebacks lost (net of won-back disputes)
//   cogs               known product cost of goods sold, net of restocked returns
//   uncostedSales      net product value with no known unit cost (COGS_PCT is applied to it)
//   fees               actual payment fees, or null when unknown (then estimated from config)
// Ad fields: spend, impressions, clicks, purchases, purchaseValue (platform-reported conversions)

export function emptySalesRow(date, source, currency) {
  return {
    date,
    source,
    kind: 'sales',
    currency,
    orders: 0,
    units: 0,
    grossSales: 0,
    discounts: 0,
    returns: 0,
    refunds: 0,
    otherRefunds: 0,
    refundCount: 0,
    shipping: 0,
    taxes: 0,
    chargedTotal: 0,
    disputes: 0,
    cogs: 0,
    uncostedSales: 0,
    fees: null,
  };
}

export function emptyAdsRow(date, source, currency) {
  return { date, source, kind: 'ads', currency, spend: 0, impressions: 0, clicks: 0, purchases: 0, purchaseValue: 0 };
}

const MONEY_FIELDS = [
  'grossSales',
  'discounts',
  'returns',
  'refunds',
  'otherRefunds',
  'shipping',
  'taxes',
  'chargedTotal',
  'disputes',
  'cogs',
  'uncostedSales',
  'fees',
  'spend',
  'purchaseValue',
];

/** Round money fields to cents so cached JSON stays readable and sums stay stable. */
export function tidyRow(row) {
  for (const k of MONEY_FIELDS) {
    if (typeof row[k] === 'number') row[k] = Math.round(row[k] * 100) / 100;
  }
  return row;
}
