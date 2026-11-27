import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { createRouterFromEnv } from './ai/index.js';
import { demoConfig, loadConfig } from './config.js';
import { createSources } from './sources/index.js';
import { createDayCache, createState } from './store.js';
import { createConsoleNotifier, createTelegramNotifier } from './telegram.js';

export { buildReport, runReport, reportToJson } from './report.js';
export { computeMetrics } from './metrics.js';
export { loadConfig } from './config.js';

export function createLogger({ quiet = false, debug = false, stream = process.stderr } = {}) {
  const ts = () => new Date().toISOString().slice(11, 19);
  const w = (lvl) => (...a) => stream.write(`${ts()} ${lvl} ${a.join(' ')}\n`);
  return {
    info: quiet ? () => {} : w('INFO '),
    warn: w('WARN '),
    error: w('ERROR'),
    debug: debug ? w('DEBUG') : undefined,
  };
}

/** Env for one client: shared process env (bot token, AI keys) + the client's own .env file on top. */
export function loadEnv(file, base = process.env) {
  if (!file) return { ...base };
  const parsed = dotenv.parse(readFileSync(file));
  return { ...base, ...parsed };
}

/** Every *.env file in a folder = one client store. */
export function listClientEnvFiles(dir) {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.env') && !f.startsWith('.') && !f.includes('example'))
    .map((f) => path.join(dir, f));
}

/** Everything one store needs: config, sources, cache, state, AI router, notifier. */
export function createApp(env, { demo = false, dryRun = false, noAi = false, logger = createLogger(), fetchImpl = fetch, simulateOutage = [], cwd } = {}) {
  let cfg = loadConfig(env, { cwd });
  if (demo) cfg = demoConfig(cfg);
  if (noAi) cfg = { ...cfg, aiSummary: false };
  const sources = createSources(cfg, { fetchImpl, logger });
  const ai = cfg.aiSummary
    ? createRouterFromEnv(env, {
        fetchImpl,
        simulate: simulateOutage,
        onEvent: (e) => e.type === 'failure' && logger.debug?.(`[ai] ${e.target} ${e.kind} -> next model`),
      })
    : null;
  const canTelegram = cfg.telegram.token && cfg.telegram.chatIds.length;
  const notifier =
    dryRun || !canTelegram
      ? createConsoleNotifier()
      : createTelegramNotifier({ token: cfg.telegram.token, chatIds: cfg.telegram.chatIds, threadId: cfg.telegram.threadId, logger, fetchImpl });
  return {
    cfg,
    sources,
    ai,
    notifier,
    logger,
    cache: demo ? null : createDayCache(cfg.dataDir),
    state: createState(cfg.dataDir),
  };
}
