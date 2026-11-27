import path from 'node:path';
import { parseFxRates } from './money.js';
import { isValidTimeZone, systemTimeZone } from './time.js';

const list = (v) =>
  String(v || '')
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);

const bool = (v, dflt) => {
  if (v == null || v === '') return dflt;
  return !/^(0|false|no|off)$/i.test(String(v).trim());
};

function number(env, key, dflt, problems) {
  const v = env[key];
  if (v == null || String(v).trim() === '') return dflt;
  const n = Number(String(v).replace(/%$/, ''));
  if (!Number.isFinite(n)) {
    problems.push(`${key} must be a number (got "${v}")`);
    return dflt;
  }
  return n;
}

export function slugify(s) {
  return (
    String(s || 'store')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'store'
  );
}

const WEEKDAYS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

/**
 * Builds the config from an env object. Never throws for missing credentials: sources without
 * credentials are just disabled. `problems` lists real misconfiguration (bad numbers, bad timezone).
 */
export function loadConfig(env = process.env, { cwd = process.cwd() } = {}) {
  const problems = [];
  const storeName = env.STORE_NAME?.trim() || 'My Store';

  const timezone = env.REPORT_TIMEZONE?.trim() || systemTimeZone();
  if (!isValidTimeZone(timezone)) problems.push(`REPORT_TIMEZONE "${timezone}" is not a valid IANA timezone (e.g. America/New_York)`);

  const currency = (env.REPORT_CURRENCY || 'USD').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) problems.push(`REPORT_CURRENCY "${currency}" must be a 3-letter code`);

  let fxRates = {};
  try {
    fxRates = parseFxRates(env.FX_RATES);
  } catch (e) {
    problems.push(e.message);
  }

  const reportTime = (env.REPORT_TIME || '08:00').trim();
  const tm = /^(\d{1,2}):(\d{2})$/.exec(reportTime);
  if (!tm || Number(tm[1]) > 23 || Number(tm[2]) > 59) problems.push(`REPORT_TIME "${reportTime}" must be HH:MM`);

  const weeklyRaw = (env.WEEKLY_REPORT_DAY || 'mon').trim().toLowerCase().slice(0, 3);
  const weeklyDay = /^(off|no|non|fal|0)$/.test(weeklyRaw) ? null : WEEKDAYS[weeklyRaw];
  if (weeklyDay === undefined) problems.push(`WEEKLY_REPORT_DAY "${env.WEEKLY_REPORT_DAY}" must be mon..sun or off`);

  const shopDomain = env.SHOPIFY_STORE_DOMAIN?.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  const dataDir = path.resolve(cwd, env.DATA_DIR?.trim() || path.join('data', slugify(storeName)));

  const cfg = {
    storeName,
    timezone,
    currency,
    locale: env.LOCALE?.trim() || 'en-US',
    fxRates,
    dataDir,

    shopify: {
      enabled: Boolean(shopDomain && env.SHOPIFY_ACCESS_TOKEN),
      domain: shopDomain && !shopDomain.includes('.') ? `${shopDomain}.myshopify.com` : shopDomain,
      token: env.SHOPIFY_ACCESS_TOKEN?.trim(),
      apiVersion: env.SHOPIFY_API_VERSION?.trim() || '2026-07',
      pageSize: Math.max(1, Math.min(50, number(env, 'SHOPIFY_PAGE_SIZE', 10, problems))),
      feePct: number(env, 'SHOPIFY_FEE_PCT', 2.9, problems) / 100,
      feeFixed: number(env, 'SHOPIFY_FEE_FIXED', 0.3, problems),
    },
    stripe: {
      enabled: Boolean(env.STRIPE_SECRET_KEY),
      key: env.STRIPE_SECRET_KEY?.trim(),
      account: env.STRIPE_ACCOUNT?.trim() || null,
    },
    meta: {
      enabled: Boolean(env.META_ACCESS_TOKEN && env.META_AD_ACCOUNT_IDS),
      token: env.META_ACCESS_TOKEN?.trim(),
      accountIds: list(env.META_AD_ACCOUNT_IDS).map((id) => id.replace(/^act_/, '')),
      apiVersion: env.META_API_VERSION?.trim() || 'v24.0',
    },
    googleAds: {
      enabled: Boolean(env.GOOGLE_ADS_DEVELOPER_TOKEN && env.GOOGLE_ADS_REFRESH_TOKEN && env.GOOGLE_ADS_CUSTOMER_IDS),
      developerToken: env.GOOGLE_ADS_DEVELOPER_TOKEN?.trim(),
      clientId: env.GOOGLE_ADS_CLIENT_ID?.trim(),
      clientSecret: env.GOOGLE_ADS_CLIENT_SECRET?.trim(),
      refreshToken: env.GOOGLE_ADS_REFRESH_TOKEN?.trim(),
      customerIds: list(env.GOOGLE_ADS_CUSTOMER_IDS).map((id) => id.replace(/-/g, '')),
      loginCustomerId: env.GOOGLE_ADS_LOGIN_CUSTOMER_ID?.replace(/-/g, '').trim() || null,
      apiVersion: env.GOOGLE_ADS_API_VERSION?.trim() || 'v22',
    },
    adsCsv: env.ADS_CSV?.trim() ? path.resolve(cwd, env.ADS_CSV.trim()) : null,

    costs: {
      cogsPct: number(env, 'COGS_PCT', 0, problems) / 100,
      stripeCogsPct: env.STRIPE_COGS_PCT ? number(env, 'STRIPE_COGS_PCT', 0, problems) / 100 : null,
      shippingPerOrder: number(env, 'SHIPPING_COST_PER_ORDER', 0, problems),
      dailyFixed: number(env, 'DAILY_FIXED_COSTS', 0, problems),
    },

    alerts: {
      refundRate: number(env, 'REFUND_RATE_ALERT', 5, problems) / 100,
      salesDrop: number(env, 'SALES_DROP_ALERT', 25, problems) / 100,
      targetMargin: env.TARGET_MARGIN ? number(env, 'TARGET_MARGIN', 0, problems) / 100 : null,
    },

    telegram: {
      token: env.TELEGRAM_BOT_TOKEN?.trim(),
      chatIds: list(env.TELEGRAM_CHAT_IDS),
      threadId: env.TELEGRAM_THREAD_ID ? Number(env.TELEGRAM_THREAD_ID) : undefined,
    },

    schedule: {
      time: reportTime,
      hour: tm ? Number(tm[1]) : 8,
      minute: tm ? Number(tm[2]) : 0,
      weeklyDay: weeklyDay ?? null,
      monthly: bool(env.MONTHLY_REPORT, true),
      catchUpHours: number(env, 'CATCH_UP_HOURS', 6, problems),
    },

    cacheSettleHours: number(env, 'CACHE_SETTLE_HOURS', 6, problems),
    aiSummary: bool(env.AI_SUMMARY, true),
    env,
    problems,
  };
  return cfg;
}

/** Config preset used by `--demo`: no credentials needed. */
export function demoConfig(base) {
  return {
    ...base,
    storeName: base.env.STORE_NAME ? base.storeName : 'Demo Store',
    currency: 'USD',
    fxRates: { EUR: 1.08 },
    costs: { cogsPct: 0.35, stripeCogsPct: 0.1, shippingPerOrder: 6.5, dailyFixed: 450 },
    shopify: { ...base.shopify, feePct: 0.029, feeFixed: 0.3 },
    demo: true,
  };
}

export function secretsOf(cfg) {
  return [
    cfg.shopify.token,
    cfg.stripe.key,
    cfg.meta.token,
    cfg.googleAds.developerToken,
    cfg.googleAds.clientSecret,
    cfg.googleAds.refreshToken,
    cfg.telegram.token,
  ].filter(Boolean);
}
