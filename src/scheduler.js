import { resolvePeriod } from './periods.js';
import { buildReport, reportToJson } from './report.js';
import { appendReportLog } from './store.js';
import { addDays, localDate, weekdayIndex, zonedTimeUtc } from './time.js';

/** Reports due on a given local day: the daily one, plus weekly (WEEKLY_REPORT_DAY) and monthly (1st). */
export function dueJobs(cfg, today) {
  const jobs = [{ period: 'day', date: addDays(today, -1) }];
  if (cfg.schedule.weeklyDay != null && weekdayIndex(today) === cfg.schedule.weeklyDay) jobs.push({ period: 'week', date: addDays(today, -1) });
  if (cfg.schedule.monthly && today.endsWith('-01')) jobs.push({ period: 'month', date: today });
  return jobs;
}

/**
 * Runs every minute. At REPORT_TIME (report timezone) it sends the jobs due today, once each
 * (dedupe in state.json survives restarts). If the process was down at REPORT_TIME it catches up
 * within CATCH_UP_HOURS. When a data source fails it retries twice, 10 minutes apart, then sends
 * the report anyway with the missing source flagged.
 */
export function createScheduler(app, { now = () => Date.now(), intervalMs = 60000, retryDelayMs = 10 * 60000, maxSourceRetries = 2 } = {}) {
  const { cfg, logger } = app;
  const attempts = new Map(); // key -> { count, nextAt }
  let timer = null;
  let running = false;

  async function runJob(job, key, t) {
    if (await app.state.wasSent(key)) return null;
    const r0 = await buildReport({ ...app, period: job.period, date: job.date, now: t });
    const a = attempts.get(key) || { count: 0, nextAt: 0 };
    if (r0.ctx.sourceErrors.length && a.count < maxSourceRetries) {
      attempts.set(key, { count: a.count + 1, nextAt: t + retryDelayMs });
      logger.warn(`[${cfg.storeName}] ${r0.key}: ${r0.ctx.sourceErrors.map((e) => e.source).join(', ')} failed, retrying in ${retryDelayMs / 60000} min`);
      return null;
    }
    const delivery = await app.notifier.send(r0.html);
    await app.state.markSent(key);
    attempts.delete(key);
    await appendReportLog(cfg.dataDir, { at: new Date(t).toISOString(), channel: delivery.channel, ...reportToJson(r0) }).catch(() => {});
    logger.info(`[${cfg.storeName}] sent ${r0.key} to ${delivery.delivered.length} chat(s)`);
    return r0.key;
  }

  async function tick() {
    if (running) return [];
    running = true;
    const sent = [];
    try {
      const t = now();
      const today = localDate(t, cfg.timezone);
      const runAt = zonedTimeUtc(today, cfg.timezone, cfg.schedule.hour, cfg.schedule.minute);
      if (t < runAt || t - runAt > cfg.schedule.catchUpHours * 3600000) return sent;
      for (const job of dueJobs(cfg, today)) {
        const key = resolvePeriod({ period: job.period, date: job.date, now: t, tz: cfg.timezone }).key;
        const a = attempts.get(key);
        if (a && t < a.nextAt) continue;
        try {
          const k = await runJob(job, key, t);
          if (k) sent.push(k);
        } catch (err) {
          const prev = attempts.get(key)?.count || 0;
          attempts.set(key, { count: prev + 1, nextAt: t + Math.min(60, 5 * 2 ** prev) * 60000 });
          logger.error(`[${cfg.storeName}] ${job.period} report failed: ${err.message}`);
        }
      }
    } finally {
      running = false;
    }
    return sent;
  }

  return {
    tick,
    start() {
      logger.info(
        `[${cfg.storeName}] daily report at ${cfg.schedule.time} ${cfg.timezone}` +
          `${cfg.schedule.weeklyDay != null ? ', weekly on ' + ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][cfg.schedule.weeklyDay] : ''}` +
          `${cfg.schedule.monthly ? ', monthly on the 1st' : ''}`,
      );
      tick();
      timer = setInterval(tick, intervalMs);
      return this;
    },
    stop() {
      clearInterval(timer);
    },
  };
}
