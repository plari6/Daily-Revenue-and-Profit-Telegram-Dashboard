import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** Small JSON file store with atomic writes (temp file + rename). */
export function createJsonFile(file, initial) {
  let data = null;
  return {
    file,
    async load() {
      if (data) return data;
      try {
        data = JSON.parse(await readFile(file, 'utf8'));
      } catch (e) {
        if (e.code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e;
        data = structuredClone(initial);
      }
      return data;
    },
    async save() {
      await mkdir(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(data, null, 1));
      await rename(tmp, file);
    },
  };
}

/** Cache of finished days per source: past days don't change, so they are fetched once. */
export function createDayCache(dataDir, { maxEntries = 6000 } = {}) {
  const f = createJsonFile(path.join(dataDir, 'day-cache.json'), { version: 1, entries: {} });
  return {
    async get(source, date) {
      const d = await f.load();
      return d.entries[`${source}|${date}`]?.rows || null;
    },
    async put(source, date, rows) {
      const d = await f.load();
      d.entries[`${source}|${date}`] = { rows, savedAt: new Date().toISOString() };
    },
    async flush() {
      const d = await f.load();
      const keys = Object.keys(d.entries);
      if (keys.length > maxEntries) {
        keys.sort((a, b) => a.split('|')[1].localeCompare(b.split('|')[1]));
        for (const k of keys.slice(0, keys.length - maxEntries)) delete d.entries[k];
      }
      await f.save();
    },
  };
}

/** Run state: what was already sent (dedupe for the scheduler) and the Telegram update offset. */
export function createState(dataDir) {
  const f = createJsonFile(path.join(dataDir, 'state.json'), { sent: {}, telegramOffset: 0 });
  return {
    async wasSent(key) {
      return Boolean((await f.load()).sent[key]);
    },
    async markSent(key) {
      const d = await f.load();
      d.sent[key] = new Date().toISOString();
      const keys = Object.keys(d.sent).sort((a, b) => d.sent[a].localeCompare(d.sent[b]));
      for (const k of keys.slice(0, Math.max(0, keys.length - 500))) delete d.sent[k];
      await f.save();
    },
    async getOffset() {
      return (await f.load()).telegramOffset || 0;
    },
    async setOffset(n) {
      (await f.load()).telegramOffset = n;
      await f.save();
    },
  };
}

export async function appendReportLog(dataDir, entry) {
  await mkdir(dataDir, { recursive: true });
  await appendFile(path.join(dataDir, 'reports.jsonl'), JSON.stringify(entry) + '\n');
}
