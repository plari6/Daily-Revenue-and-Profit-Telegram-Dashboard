import { splitMessage, toPlainText } from './format.js';

const API = 'https://api.telegram.org';

export class TelegramError extends Error {
  constructor(message, { status, retryable = false } = {}) {
    super(message);
    this.name = 'TelegramError';
    this.status = status;
    this.retryable = retryable;
  }
}

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Telegram Bot API client with retry on 429 (honours retry_after) and 5xx / network errors. */
export function createTelegramClient({ token, fetchImpl = fetch, sleep = defaultSleep, maxAttempts = 4, timeoutMs = 15000 }) {
  const redact = (s) => String(s).split(token).join('<token>');

  async function call(method, body, { timeout = timeoutMs } = {}) {
    let lastErr;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const res = await fetchImpl(`${API}/bot${token}/${method}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body || {}),
          signal: AbortSignal.timeout(timeout),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok) return data.result;

        const desc = data.description || `HTTP ${res.status}`;
        if (res.status === 429) {
          const wait = Math.min(Number(data.parameters?.retry_after) || 1, 30) * 1000;
          lastErr = new TelegramError(`Telegram rate limit: ${desc}`, { status: 429, retryable: true });
          if (attempt < maxAttempts) await sleep(wait);
          continue;
        }
        if (res.status >= 500) {
          lastErr = new TelegramError(`Telegram server error: ${desc}`, { status: res.status, retryable: true });
          if (attempt < maxAttempts) await sleep(500 * 2 ** (attempt - 1));
          continue;
        }
        throw new TelegramError(`Telegram ${method} failed: ${desc}`, { status: res.status });
      } catch (err) {
        if (err instanceof TelegramError && !err.retryable) throw err;
        if (!(err instanceof TelegramError)) {
          lastErr = new TelegramError(`Telegram network error: ${redact(err.message)}`, { retryable: true });
          if (attempt < maxAttempts) await sleep(500 * 2 ** (attempt - 1));
        }
      }
    }
    throw lastErr;
  }

  return {
    call,
    getMe: () => call('getMe'),
    getUpdates: ({ offset = 0, timeout = 0 } = {}) =>
      call('getUpdates', { offset, timeout, limit: 100, allowed_updates: ['message'] }, { timeout: (timeout + 10) * 1000 }),
  };
}

/** Sends to every chat; succeeds if at least one chat got the message. */
export function createTelegramNotifier({ token, chatIds, threadId, logger, ...clientOpts }) {
  const client = createTelegramClient({ token, ...clientOpts });
  return {
    name: 'telegram',
    client,
    async send(html, { to } = {}) {
      const targets = to ? [to] : chatIds;
      if (!targets.length) throw new TelegramError('No TELEGRAM_CHAT_IDS configured');
      const parts = splitMessage(html);
      const delivered = [];
      const failed = [];
      await Promise.all(
        targets.map(async (chat_id) => {
          try {
            for (const text of parts) {
              const body = { chat_id, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true } };
              if (threadId && !to) body.message_thread_id = threadId;
              await client.call('sendMessage', body);
            }
            delivered.push(chat_id);
          } catch (err) {
            failed.push({ chatId: chat_id, error: err.message });
            logger?.warn?.(`Telegram delivery to ${chat_id} failed: ${err.message}`);
          }
        }),
      );
      if (!delivered.length) throw new TelegramError(`Report not delivered: ${failed.map((f) => f.error).join('; ')}`);
      return { channel: 'telegram', delivered, failed };
    },
  };
}

/** Prints reports to stdout instead of sending them (`--dry-run`). */
export function createConsoleNotifier({ stream = process.stdout } = {}) {
  return {
    name: 'console',
    async send(html) {
      const bar = '─'.repeat(56);
      stream.write(`${bar}\n${toPlainText(html)}\n${bar}\n`);
      return { channel: 'console', delivered: ['stdout'], failed: [] };
    },
  };
}
