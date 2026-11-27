#!/usr/bin/env node
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command, Option } from 'commander';
import dotenv from 'dotenv';
import { createBot } from '../src/bot.js';
import { collectRows } from '../src/collector.js';
import { computeMetrics } from '../src/metrics.js';
import { createApp, createLogger, listClientEnvFiles, loadEnv } from '../src/index.js';
import { PERIODS } from '../src/periods.js';
import { buildReport, reportToJson, runReport } from '../src/report.js';
import { createScheduler } from '../src/scheduler.js';
import { sourceLabel } from '../src/sources/index.js';
import { createTelegramClient } from '../src/telegram.js';
import { addDays, dateList, localDate } from '../src/time.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

if (!process.env.REVPULSE_SKIP_DOTENV) {
  dotenv.config({ path: path.resolve('.env'), quiet: true });
  dotenv.config({ path: path.join(ROOT, '.env'), quiet: true });
}

const program = new Command();
program
  .name('revpulse')
  .description('Daily revenue & profit dashboard in Telegram (Shopify, Stripe, Meta Ads, Google Ads)')
  .version('1.0.0')
  .option('-e, --env <file>', 'client .env file (overrides the shared .env)')
  .option('--demo', 'use built-in demo data (no API keys needed)')
  .option('--dry-run', 'print to the console instead of sending to Telegram')
  .option('--no-ai', 'rule-based summary only')
  .option('--debug', 'verbose logs')
  .option('-q, --quiet', 'only warnings and errors');

function appFromOpts(extra = {}) {
  const o = program.opts();
  const logger = createLogger({ quiet: o.quiet, debug: o.debug });
  const env = loadEnv(extra.envFile ?? o.env);
  const app = createApp(env, { demo: o.demo, dryRun: o.dryRun, noAi: o.ai === false, logger, simulateOutage: extra.simulate || [] });
  if (app.cfg.problems.length) {
    for (const p of app.cfg.problems) logger.error(`config: ${p}`);
    process.exit(2);
  }
  return app;
}

function appsFromOpts(clientsDir) {
  if (!clientsDir) return [appFromOpts()];
  const files = listClientEnvFiles(clientsDir);
  if (!files.length) throw new Error(`No *.env files in ${clientsDir}`);
  return files.map((f) => appFromOpts({ envFile: f }));
}

const fail = (err) => {
  process.stderr.write(`Error: ${err.message}\n`);
  process.exit(1);
};

program
  .command('report')
  .description('build and send one report (default: yesterday)')
  .addOption(new Option('-p, --period <period>', 'report period').choices(PERIODS).default('day'))
  .option('-d, --date <YYYY-MM-DD>', 'day to report (or last day of the period)')
  .option('--json', 'print the report as JSON instead of sending')
  .option('--refresh', 'ignore cached days and fetch everything again')
  .option('--simulate-outage <providers>', 'make these AI providers fail (demo of the fallback), e.g. gemini,groq')
  .action(async (opts) => {
    const app = appFromOpts({ simulate: opts.simulateOutage ? opts.simulateOutage.split(',') : [] });
    if (app.notifier.name === 'console' && !program.opts().dryRun && !opts.json) {
      app.logger.warn('Telegram is not configured (TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_IDS): printing instead');
    }
    if (opts.json) {
      const r = await buildReport({ ...app, period: opts.period, date: opts.date, refresh: opts.refresh });
      process.stdout.write(JSON.stringify(reportToJson(r), null, 2) + '\n');
      return;
    }
    const r = await runReport({ ...app, period: opts.period, date: opts.date, refresh: opts.refresh });
    app.logger.info(`summary by ${r.summary.source}; delivered to ${r.delivery.delivered.join(', ')}`);
    if (r.ctx.sourceErrors.length) process.exitCode = 3;
  });

program
  .command('schedule')
  .description('run forever: daily report at REPORT_TIME, weekly + monthly summaries')
  .option('-c, --clients <dir>', 'folder of client .env files (one store per file)')
  .option('--with-bot', 'also answer /today /week ... commands in Telegram')
  .option('--once', 'check once and exit (for cron / Task Scheduler)')
  .action(async (opts) => {
    const apps = appsFromOpts(opts.clients);
    const schedulers = apps.map((a) => createScheduler(a));
    if (opts.once) {
      for (const s of schedulers) await s.tick();
      return;
    }
    schedulers.forEach((s) => s.start());
    if (opts.withBot) startBots(apps);
    const stop = () => {
      schedulers.forEach((s) => s.stop());
      process.exit(0);
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  });

function startBots(apps) {
  const byToken = new Map();
  for (const a of apps) {
    if (!a.cfg.telegram.token) continue;
    if (!byToken.has(a.cfg.telegram.token)) byToken.set(a.cfg.telegram.token, []);
    byToken.get(a.cfg.telegram.token).push(a);
  }
  if (!byToken.size) throw new Error('TELEGRAM_BOT_TOKEN is not set');
  for (const [token, group] of byToken) {
    const bot = createBot({ apps: group, client: createTelegramClient({ token }), state: group[0].state, logger: group[0].logger });
    bot.start();
  }
}

program
  .command('bot')
  .description('answer Telegram commands (/yesterday /today /week /mtd /month /date)')
  .option('-c, --clients <dir>', 'folder of client .env files')
  .action((opts) => startBots(appsFromOpts(opts.clients)));

program
  .command('doctor')
  .description('check config, data sources, Telegram and AI')
  .option('--ping', 'also send one tiny prompt to each AI provider')
  .action(async (opts) => {
    const app = appFromOpts();
    const { cfg } = app;
    let bad = 0;
    const ok = (m) => console.log(`  ✓ ${m}`);
    const no = (m) => (bad++, console.log(`  ✗ ${m}`));
    const skip = (m) => console.log(`  - ${m}`);
    console.log(`${cfg.storeName}${cfg.demo ? ' (demo)' : ''}: ${cfg.timezone}, ${cfg.currency}, report at ${cfg.schedule.time}, data in ${cfg.dataDir}`);
    console.log('Data sources');
    if (!app.sources.length) no('no sources configured (Shopify, Stripe, Meta, Google Ads or ADS_CSV)');
    for (const s of app.sources) {
      try {
        ok(`${sourceLabel(s.name)}: ${await s.check()}`);
      } catch (e) {
        no(`${sourceLabel(s.name)}: ${e.message}`);
      }
    }
    for (const [name, on] of [
      ['Shopify', cfg.shopify.enabled],
      ['Stripe', cfg.stripe.enabled],
      ['Meta Ads', cfg.meta.enabled],
      ['Google Ads', cfg.googleAds.enabled],
    ]) {
      if (!on && !cfg.demo) skip(`${name}: not configured`);
    }
    console.log('Costs');
    console.log(
      `  COGS fallback ${cfg.costs.cogsPct * 100}%${cfg.costs.stripeCogsPct != null ? `, Stripe ${cfg.costs.stripeCogsPct * 100}%` : ''}, ` +
        `Shopify fees ${(cfg.shopify.feePct * 100).toFixed(2)}% + ${cfg.shopify.feeFixed}, shipping/order ${cfg.costs.shippingPerOrder}, fixed/day ${cfg.costs.dailyFixed}`,
    );
    console.log('Telegram');
    if (!cfg.telegram.token) no('TELEGRAM_BOT_TOKEN not set');
    else {
      try {
        const me = await createTelegramClient({ token: cfg.telegram.token }).getMe();
        ok(`bot @${me.username}`);
        if (!cfg.telegram.chatIds.length) no('TELEGRAM_CHAT_IDS empty: message the bot, then run `revpulse chat-id`');
        else ok(`chats: ${cfg.telegram.chatIds.join(', ')}`);
      } catch (e) {
        no(e.message);
      }
    }
    console.log('AI summary');
    if (!app.ai) skip('off (rule-based summary)');
    else if (!app.ai.enabledCount) skip('no AI keys: rule-based summary (add GEMINI_API_KEY / GROQ_API_KEY ...)');
    else {
      const ready = app.ai.status().filter((t) => t.enabled);
      ok(`${ready.length} model(s) in the fallback chain: ${ready.map((t) => t.id).join(', ')}`);
      if (opts.ping) {
        const seen = new Set();
        for (const t of ready) {
          if (seen.has(t.provider)) continue;
          seen.add(t.provider);
          try {
            const r = await app.ai.generate({ only: t.id, messages: [{ role: 'user', content: 'Reply with OK' }], maxTokens: 1024, timeoutMs: 15000 });
            ok(`${t.id}: ${r.ms} ms`);
          } catch (e) {
            no(`${t.id}: ${e.message}`);
          }
        }
      }
    }
    if (bad) process.exitCode = 1;
  });

program
  .command('chat-id')
  .description('list chats that messaged the bot (to fill TELEGRAM_CHAT_IDS)')
  .action(async () => {
    const app = appFromOpts();
    if (!app.cfg.telegram.token) throw new Error('TELEGRAM_BOT_TOKEN is not set');
    const updates = await createTelegramClient({ token: app.cfg.telegram.token }).getUpdates();
    const chats = new Map();
    for (const u of updates) {
      const c = u.message?.chat || u.my_chat_member?.chat || u.channel_post?.chat;
      if (c) chats.set(c.id, c.title || [c.first_name, c.last_name].filter(Boolean).join(' ') || c.username);
    }
    if (!chats.size) console.log('No messages yet. Send any message to the bot (or add it to a group), then run this again.');
    for (const [id, name] of chats) console.log(`${id}\t${name}`);
  });

program
  .command('test-telegram')
  .description('send a test message')
  .action(async () => {
    const app = appFromOpts();
    const r = await app.notifier.send(`✅ <b>Revenue Pulse</b> is connected for ${app.cfg.storeName}.`);
    console.log(`Delivered to ${r.delivered.join(', ')}${r.failed.length ? `; failed: ${r.failed.map((f) => f.chatId).join(', ')}` : ''}`);
  });

program
  .command('history')
  .description('day-by-day table of the last N days (cached days are not fetched again)')
  .option('--days <n>', 'number of days', '14')
  .option('--csv <file>', 'also write a CSV file')
  .option('--refresh', 'ignore cache')
  .action(async (opts) => {
    const app = appFromOpts();
    const { cfg } = app;
    const end = addDays(localDate(Date.now(), cfg.timezone), -1);
    const days = dateList(addDays(end, -(Math.max(1, Number(opts.days)) - 1)), end);
    const { rows, errors } = await collectRows({ ...app, sources: app.sources, dates: days, tz: cfg.timezone, settleHours: cfg.cacheSettleHours, refresh: opts.refresh });
    for (const e of errors) app.logger.warn(`${e.source}: ${e.message}`);
    const cols = ['date', 'orders', 'gross_sales', 'discounts', 'returns', 'net_sales', 'refunds', 'cogs', 'fees', 'ad_spend', 'gross_profit', 'net_profit', 'net_margin', 'roas'];
    const table = days.map((d) => {
      const m = computeMetrics(rows, [d], cfg);
      return [d, m.sales.orders, m.sales.grossSales, m.sales.discounts, m.sales.returns, m.sales.netSales, m.sales.refunds, m.costs.cogs, m.costs.fees, m.costs.adSpend, m.profit.grossProfit, m.profit.netProfit, m.ratios.netMargin == null ? '' : (m.ratios.netMargin * 100).toFixed(1) + '%', m.ratios.mer == null ? '' : m.ratios.mer.toFixed(2)];
    });
    const fmtCell = (v) => (typeof v === 'number' ? (Number.isInteger(v) ? String(v) : v.toFixed(2)) : String(v));
    const widths = cols.map((c, i) => Math.max(c.length, ...table.map((r) => fmtCell(r[i]).length)));
    console.log(cols.map((c, i) => c.padStart(widths[i])).join('  '));
    for (const r of table) console.log(r.map((v, i) => fmtCell(v).padStart(widths[i])).join('  '));
    if (opts.csv) {
      await writeFile(opts.csv, [cols.join(','), ...table.map((r) => r.map(fmtCell).join(','))].join('\n') + '\n');
      console.log(`\nWrote ${opts.csv}`);
    }
  });

program.parseAsync().catch(fail);
