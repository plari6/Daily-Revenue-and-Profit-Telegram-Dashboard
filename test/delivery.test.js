import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { commandToRequest, createBot, parseCommand } from '../src/bot.js';
import { createScheduler, dueJobs } from '../src/scheduler.js';
import { createDemoSources } from '../src/sources/demo.js';
import { createTelegramNotifier } from '../src/telegram.js';
import { fakeFetch, memoryState, noSleep, silentLogger, testConfig } from './helpers.js';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Telegram notifier retries 429 using retry_after and fans out to all chats', async () => {
  const sleeps = [];
  let n = 0;
  const fetchImpl = fakeFetch((url, init) => {
    const body = JSON.parse(init.body);
    if (body.chat_id === '1' && n++ === 0) return { status: 429, body: { ok: false, description: 'Too Many Requests', parameters: { retry_after: 3 } } };
    if (body.chat_id === '2') return { status: 403, body: { ok: false, description: 'Forbidden: bot was blocked by the user' } };
    assert.equal(body.parse_mode, 'HTML');
    return { body: { ok: true, result: { message_id: 1 } } };
  });
  const notifier = createTelegramNotifier({ token: '123:ABC', chatIds: ['1', '2'], fetchImpl, sleep: async (ms) => sleeps.push(ms), logger: silentLogger });
  const r = await notifier.send('<b>hi</b>');
  assert.deepEqual(r.delivered, ['1']);
  assert.equal(r.failed[0].chatId, '2');
  assert.deepEqual(sleeps, [3000]);

  const allFail = createTelegramNotifier({ token: '123:ABC', chatIds: ['2'], fetchImpl, sleep: noSleep, logger: silentLogger });
  await assert.rejects(allFail.send('x'), /not delivered/);
});

function demoApp(env = {}) {
  const cfg = { ...testConfig({ REPORT_TIME: '08:00', WEEKLY_REPORT_DAY: 'mon', ...env }), aiSummary: false, fxRates: { EUR: 1.08 } };
  const sent = [];
  return {
    sent,
    app: {
      cfg,
      sources: createDemoSources(),
      cache: null,
      ai: null,
      logger: silentLogger,
      state: memoryState(),
      notifier: { name: 'fake', send: async (html, o) => (sent.push({ html, to: o?.to }), { channel: 'fake', delivered: ['x'], failed: [] }) },
    },
  };
}

test('due jobs: daily, weekly on the configured day, monthly on the 1st', () => {
  const { app } = demoApp();
  assert.deepEqual(dueJobs(app.cfg, '2026-11-27'), [{ period: 'day', date: '2026-11-26' }]);
  assert.deepEqual(
    dueJobs(app.cfg, '2026-11-30').map((j) => j.period),
    ['day', 'week'],
  );
  assert.deepEqual(
    dueJobs(app.cfg, '2026-12-01').map((j) => j.period),
    ['day', 'month'],
  );
});

test('scheduler sends once at REPORT_TIME, not before, and catches up after downtime', async () => {
  const { app, sent } = demoApp();
  let t = Date.parse('2026-11-27T12:59:00Z'); // 07:59 New York
  const s = createScheduler(app, { now: () => t });
  assert.deepEqual(await s.tick(), []);
  t = Date.parse('2026-11-27T13:00:30Z');
  assert.deepEqual(await s.tick(), ['day:2026-11-26']);
  t += 60000;
  assert.deepEqual(await s.tick(), []); // already sent
  assert.equal(sent.length, 1);

  // process was down until 11:00 local: still within CATCH_UP_HOURS=6
  const late = demoApp();
  const s2 = createScheduler(late.app, { now: () => Date.parse('2026-11-27T16:00:00Z') });
  assert.deepEqual(await s2.tick(), ['day:2026-11-26']);
  // too late (after 14:00 local): skipped
  const tooLate = demoApp();
  assert.deepEqual(await createScheduler(tooLate.app, { now: () => Date.parse('2026-11-27T20:00:00Z') }).tick(), []);
});

test('scheduler retries a failing source before sending with it flagged', async () => {
  const { app, sent } = demoApp();
  app.sources = [...app.sources, { name: 'stripe2', kind: 'sales', cacheable: false, fetchDays: async () => { throw new Error('timeout'); } }];
  let t = Date.parse('2026-11-27T13:01:00Z');
  const s = createScheduler(app, { now: () => t, retryDelayMs: 600000, maxSourceRetries: 2 });
  assert.deepEqual(await s.tick(), []);
  t += 60000;
  assert.deepEqual(await s.tick(), []); // waiting for retry
  t += 600000;
  assert.deepEqual(await s.tick(), []); // 2nd retry
  t += 600000;
  assert.deepEqual(await s.tick(), ['day:2026-11-26']);
  assert.ok(sent[0].html.includes('Stripe2 data missing'));
});

test('bot commands are parsed and routed per chat', async () => {
  assert.deepEqual(parseCommand('/date@RevBot 2026-11-20'), { cmd: 'date', arg: '2026-11-20' });
  assert.equal(parseCommand('hello'), null);
  assert.deepEqual(commandToRequest({ cmd: 'week', arg: '' }), { period: 'week' });
  assert.match(commandToRequest({ cmd: 'date', arg: 'yesterday' }).error, /YYYY-MM-DD/);

  const a = demoApp({ STORE_NAME: 'Store A', TELEGRAM_CHAT_IDS: '111' });
  const b = demoApp({ STORE_NAME: 'Store B', TELEGRAM_CHAT_IDS: '222,111' });
  const replies = [];
  const client = { call: async (method, body) => (method === 'sendMessage' && replies.push(body), true) };
  const bot = createBot({ apps: [a.app, b.app], client, state: memoryState(), logger: silentLogger });

  await bot.handle({ chat: { id: 999 }, text: '/today' });
  assert.match(replies.pop().text, /Not authorised\. Chat id: <code>999<\/code>/);

  await bot.handle({ chat: { id: 222 }, text: '/week' });
  assert.equal(a.sent.length, 0);
  assert.equal(b.sent.length, 1);
  assert.equal(b.sent[0].to, 222);
  assert.match(b.sent[0].html, /Weekly P&amp;L · Store B/);

  await bot.handle({ chat: { id: 111 }, text: '/yesterday' });
  assert.equal(a.sent.length, 1);
  assert.equal(b.sent.length, 2);
});

test('CLI: demo report prints without credentials, doctor reports missing sources', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'revpulse-cli-'));
  const env = { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, REVPULSE_SKIP_DOTENV: '1', DATA_DIR: dataDir, REPORT_TIMEZONE: 'UTC' };
  const run = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'bin/revpulse.js'), ...args], { env, encoding: 'utf8', timeout: 30000 });

  const r = run('--demo', '--dry-run', '--no-ai', 'report');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Daily P&L · Demo Store \(demo data\)/);
  assert.match(r.stdout, /Net profit/);

  const j = run('--demo', '--no-ai', 'report', '--json', '-p', 'week');
  assert.equal(j.status, 0, j.stderr);
  assert.equal(JSON.parse(j.stdout).period.name, 'week');

  const d = run('doctor');
  assert.equal(d.status, 1);
  assert.match(d.stdout, /no sources configured/);

  const bad = spawnSync(process.execPath, [path.join(ROOT, 'bin/revpulse.js'), 'report'], { env: { ...env, REPORT_TIMEZONE: 'Mars/Base' }, encoding: 'utf8' });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /not a valid IANA timezone/);
});
