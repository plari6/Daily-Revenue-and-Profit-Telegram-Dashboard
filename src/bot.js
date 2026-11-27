import { esc } from './format.js';
import { buildReport } from './report.js';

export const COMMANDS = [
  { command: 'yesterday', description: 'Yesterday: sales, refunds, ads, profit' },
  { command: 'today', description: 'Today so far' },
  { command: 'week', description: 'Last 7 days' },
  { command: 'mtd', description: 'Month to date' },
  { command: 'month', description: 'Last full month' },
  { command: 'date', description: 'One day: /date 2026-11-20' },
  { command: 'chatid', description: 'Show this chat id' },
  { command: 'help', description: 'What this bot does' },
];

/** "/date@MyBot 2026-11-20" -> { cmd: 'date', arg: '2026-11-20' } */
export function parseCommand(text) {
  const m = /^\/([a-z_]+)(?:@\w+)?(?:\s+(.*))?$/i.exec(String(text || '').trim());
  return m ? { cmd: m[1].toLowerCase(), arg: (m[2] || '').trim() } : null;
}

export function commandToRequest({ cmd, arg }) {
  switch (cmd) {
    case 'yesterday':
    case 'day':
    case 'report':
      return { period: 'day' };
    case 'today':
      return { period: 'today' };
    case 'week':
      return { period: 'week' };
    case 'mtd':
      return { period: 'mtd' };
    case 'month':
      return { period: 'month' };
    case 'date':
      if (!/^\d{4}-\d{2}-\d{2}$/.test(arg)) return { error: 'Use /date YYYY-MM-DD, e.g. /date 2026-11-20' };
      return { period: 'day', date: arg };
    default:
      return null;
  }
}

const HELP = (stores) =>
  [
    '📊 <b>Revenue Pulse</b>',
    'Daily net sales, refunds, ad spend and real profit, from your store and ad accounts.',
    '',
    '/yesterday · /today · /week · /mtd · /month',
    '/date 2026-11-20 · /chatid',
    stores.length > 1 ? `\nStores in this chat: ${stores.map(esc).join(', ')}` : '',
  ].join('\n');

/**
 * Long-polling command bot. `apps` share one bot token (agency setup); each chat id is routed to
 * the store(s) whose TELEGRAM_CHAT_IDS contain it. Unknown chats only get their chat id back.
 */
export function createBot({ apps, client, state, logger = console, pollTimeout = 50, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  let stopped = false;

  const appsFor = (chatId) => apps.filter((a) => a.cfg.telegram.chatIds.includes(String(chatId)));

  async function reply(chatId, html) {
    await client.call('sendMessage', { chat_id: chatId, text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
  }

  async function handle(msg) {
    const chatId = msg.chat?.id;
    const parsed = parseCommand(msg.text);
    if (!chatId || !parsed) return;
    const mine = appsFor(chatId);

    if (parsed.cmd === 'chatid' || (parsed.cmd === 'start' && !mine.length)) {
      return reply(
        chatId,
        `Chat id: <code>${chatId}</code>${mine.length ? '' : '\nAdd it to TELEGRAM_CHAT_IDS to receive reports here.'}`,
      );
    }
    if (!mine.length) return reply(chatId, `Not authorised. Chat id: <code>${chatId}</code>`);
    if (parsed.cmd === 'help' || parsed.cmd === 'start') return reply(chatId, HELP(mine.map((a) => a.cfg.storeName)));

    const req = commandToRequest(parsed);
    if (!req) return reply(chatId, 'Unknown command. /help');
    if (req.error) return reply(chatId, esc(req.error));

    await client.call('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {});
    for (const app of mine) {
      try {
        const r = await buildReport({ ...app, period: req.period, date: req.date });
        await app.notifier.send(r.html, { to: chatId });
      } catch (err) {
        logger.error(`[bot] ${app.cfg.storeName} ${parsed.cmd}: ${err.message}`);
        await reply(chatId, `⚠️ ${esc(app.cfg.storeName)}: could not build the report (${esc(err.message.slice(0, 200))})`);
      }
    }
  }

  return {
    handle,
    async start() {
      await client.call('setMyCommands', { commands: COMMANDS }).catch((e) => logger.warn(`setMyCommands: ${e.message}`));
      logger.info(`[bot] listening for commands (${apps.length} store(s))`);
      let offset = await state.getOffset();
      while (!stopped) {
        try {
          const updates = await client.getUpdates({ offset, timeout: pollTimeout });
          for (const u of updates) {
            offset = u.update_id + 1;
            if (u.message) await handle(u.message).catch((e) => logger.error(`[bot] ${e.message}`));
          }
          if (updates.length) await state.setOffset(offset);
        } catch (err) {
          logger.warn(`[bot] polling error: ${err.message}`);
          await sleep(5000);
        }
      }
    },
    stop() {
      stopped = true;
    },
  };
}
