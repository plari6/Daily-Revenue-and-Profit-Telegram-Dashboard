import { readFile } from 'node:fs/promises';
import { emptyAdsRow, tidyRow } from './rows.js';

/** Minimal CSV parser: commas or semicolons, double-quoted fields, header row. */
export function parseCsv(text) {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#'));
  if (!lines.length) return [];
  const sep = lines[0].includes(';') && !lines[0].includes(',') ? ';' : ',';
  const split = (line) => {
    const out = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) {
        if (ch === '"' && line[i + 1] === '"') (cur += '"'), i++;
        else if (ch === '"') q = false;
        else cur += ch;
      } else if (ch === '"') q = true;
      else if (ch === sep) out.push(cur), (cur = '');
      else cur += ch;
    }
    out.push(cur);
    return out.map((s) => s.trim());
  };
  const header = split(lines[0]).map((h) => h.toLowerCase().replace(/[^a-z]+/g, '_').replace(/^_|_$/g, ''));
  return lines.slice(1).map((l) => Object.fromEntries(split(l).map((v, i) => [header[i], v])));
}

/**
 * Ad spend from a CSV file, for platforms without an API connection (TikTok, Pinterest,
 * Snapchat, influencers, agencies...). Columns: date, platform, spend, [currency],
 * [impressions], [clicks], [purchases], [purchase_value]. Several rows per day and platform are summed.
 */
export function createCsvAdsSource(cfg) {
  return {
    name: 'csv',
    kind: 'ads',
    cacheable: false, // the file is the source of truth and may be edited
    async fetchDays({ dates }) {
      const records = parseCsv(await readFile(cfg.adsCsv, 'utf8'));
      const wanted = new Set(dates);
      const rows = new Map();
      for (const r of records) {
        if (!wanted.has(r.date)) continue;
        const platform = (r.platform || r.channel || 'other').toLowerCase().replace(/[^a-z0-9]+/g, '-');
        const cur = (r.currency || cfg.currency).toUpperCase();
        const key = `${r.date}|${platform}|${cur}`;
        if (!rows.has(key)) rows.set(key, emptyAdsRow(r.date, platform, cur));
        const row = rows.get(key);
        const n = (v) => Number(String(v || '0').replace(/[^0-9.-]/g, '')) || 0;
        row.spend += n(r.spend || r.cost || r.amount);
        row.impressions += n(r.impressions);
        row.clicks += n(r.clicks);
        row.purchases += n(r.purchases || r.conversions);
        row.purchaseValue += n(r.purchase_value || r.conversion_value || r.revenue);
      }
      return [...rows.values()].map(tidyRow);
    },
    async check() {
      const records = parseCsv(await readFile(cfg.adsCsv, 'utf8'));
      const last = records.map((r) => r.date).filter(Boolean).sort().pop();
      return `${records.length} rows, latest ${last || 'none'}`;
    },
  };
}
