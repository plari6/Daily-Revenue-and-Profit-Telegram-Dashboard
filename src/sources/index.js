import { createCsvAdsSource } from './csv-ads.js';
import { createDemoSources } from './demo.js';
import { createGoogleAdsSource } from './google-ads.js';
import { createMetaAdsSource } from './meta-ads.js';
import { createShopifySource } from './shopify.js';
import { createStripeSource } from './stripe.js';

export const SOURCE_LABELS = { shopify: 'Shopify', stripe: 'Stripe', meta: 'Meta', google: 'Google', csv: 'CSV', tiktok: 'TikTok' };

export function sourceLabel(name) {
  return SOURCE_LABELS[name] || name.charAt(0).toUpperCase() + name.slice(1);
}

/** Sources enabled by the config (credentials present). `deps` = { fetchImpl, sleep, logger } for tests. */
export function createSources(cfg, deps = {}) {
  if (cfg.demo) return createDemoSources();
  const out = [];
  if (cfg.shopify.enabled) out.push(createShopifySource(cfg, deps));
  if (cfg.stripe.enabled) out.push(createStripeSource(cfg, deps));
  if (cfg.meta.enabled) out.push(createMetaAdsSource(cfg, deps));
  if (cfg.googleAds.enabled) out.push(createGoogleAdsSource(cfg, deps));
  if (cfg.adsCsv) out.push(createCsvAdsSource(cfg, deps));
  return out;
}
