// Currency helpers: minor units, FX conversion to the report currency, formatting.

// Stripe's zero-decimal and three-decimal currencies (https://docs.stripe.com/currencies).
const ZERO_DECIMAL = new Set(['BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF']);
const THREE_DECIMAL = new Set(['BHD', 'JOD', 'KWD', 'OMR', 'TND']);

export function minorUnitDigits(currency) {
  const c = String(currency || '').toUpperCase();
  if (ZERO_DECIMAL.has(c)) return 0;
  if (THREE_DECIMAL.has(c)) return 3;
  return 2;
}

export function fromMinor(amount, currency) {
  return Number(amount || 0) / 10 ** minorUnitDigits(currency);
}

export function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

export function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** "EUR=1.08, GBP:1.27" -> { EUR: 1.08, GBP: 1.27 }  (1 unit of key = value report currency) */
export function parseFxRates(spec) {
  const out = {};
  for (const part of String(spec || '').split(/[,;\s]+/).filter(Boolean)) {
    const m = /^([A-Za-z]{3})[=:]([0-9.]+)$/.exec(part);
    if (!m) throw new Error(`Invalid FX_RATES entry "${part}" (expected EUR=1.08)`);
    out[m[1].toUpperCase()] = Number(m[2]);
  }
  return out;
}

export function createConverter(reportCurrency, rates = {}) {
  const target = reportCurrency.toUpperCase();
  return {
    target,
    canConvert: (from) => !from || from.toUpperCase() === target || rates[from.toUpperCase()] > 0,
    convert(amount, from) {
      const f = (from || target).toUpperCase();
      if (f === target) return amount;
      const r = rates[f];
      if (!(r > 0)) throw new Error(`No FX rate for ${f} -> ${target} (add ${f}=<rate> to FX_RATES)`);
      return amount * r;
    },
  };
}

export function createMoneyFormatter(currency, locale = 'en-US') {
  const full = new Intl.NumberFormat(locale, { style: 'currency', currency, maximumFractionDigits: 2, minimumFractionDigits: 2 });
  const whole = new Intl.NumberFormat(locale, { style: 'currency', currency, maximumFractionDigits: 0 });
  const compact = new Intl.NumberFormat(locale, { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1 });
  const plain = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  return {
    /** $1,234 for large amounts, $12.34 below 100 */
    money: (n) => (Math.abs(n) >= 100 ? whole.format(n) : full.format(n)),
    full: (n) => full.format(n),
    compact: (n) => (Math.abs(n) >= 10000 ? compact.format(n) : whole.format(n)),
    plain: (n) => plain.format(n),
  };
}

export function pct(n, digits = 1) {
  if (n == null || !Number.isFinite(n)) return '–';
  return `${(n * 100).toFixed(digits).replace(/\.0+$/, '')}%`;
}

/** Relative change; null when the base is zero. */
export function change(current, previous) {
  if (!previous) return null;
  return (current - previous) / Math.abs(previous);
}
