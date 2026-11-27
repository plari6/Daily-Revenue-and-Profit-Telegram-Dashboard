import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';

export function testConfig(env = {}) {
  return loadConfig(
    {
      STORE_NAME: 'Test Store',
      REPORT_TIMEZONE: 'America/New_York',
      REPORT_CURRENCY: 'USD',
      DATA_DIR: path.join(os.tmpdir(), 'revpulse-test-data'),
      ...env,
    },
    { cwd: process.cwd() },
  );
}

/** fetch stub: `handler(url, init)` returns { status?, body, headers? } or throws. Records calls. */
export function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), init, body: init.body ? safeJson(init.body) : undefined });
    const r = await handler(String(url), init, calls.length);
    const status = r.status ?? 200;
    const text = typeof r.body === 'string' ? r.body : JSON.stringify(r.body ?? {});
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers(r.headers || {}),
      text: async () => text,
      json: async () => JSON.parse(text),
    };
  };
  fn.calls = calls;
  return fn;
}

function safeJson(b) {
  try {
    return JSON.parse(b);
  } catch {
    return b;
  }
}

export const noSleep = async () => {};

export const silentLogger = { info() {}, warn() {}, error() {}, debug: undefined };

export function memoryCache() {
  const m = new Map();
  return {
    m,
    async get(s, d) {
      return m.get(`${s}|${d}`) || null;
    },
    async put(s, d, rows) {
      m.set(`${s}|${d}`, rows);
    },
    async flush() {},
  };
}

export function memoryState() {
  const sent = new Map();
  let offset = 0;
  return {
    sent,
    wasSent: async (k) => sent.has(k),
    markSent: async (k) => void sent.set(k, true),
    getOffset: async () => offset,
    setOffset: async (n) => void (offset = n),
  };
}
