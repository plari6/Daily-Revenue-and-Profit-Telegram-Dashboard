# Revenue Pulse: Daily Revenue & Profit Telegram Dashboard

Every morning, the business owner gets one Telegram message with yesterday's **net sales, refunds, ad spend and real net profit**. The data comes from Shopify, Stripe, Meta Ads, Google Ads and any other ad platform you track in a CSV. The owner can also ask the bot `/today`, `/week` or `/mtd` at any time.

```
📊 Daily P&L · Demo Store
Thu, Nov 26, 2026

💰 Net sales $12,479  ▼6% vs Wed · ▼8% vs last Thu
✅ Net profit $4,126 · 33.1% margin  ▼14% vs Wed · ▼16% vs last Thu
🧾 Orders 176 · AOV $70.90
↩️ Refunds $383 (5) · 3% of sales
📣 Ad spend $3,256 · ROAS 3.83 (break-even 1.59)

P&L (USD)
Gross sales       13,625
Discounts           -796
Returns             -350
Net sales         12,479
Shipping charged    +588
Other refunds        -12
COGS              -3,880
Payment fees*       -434
Shipping costs      -910
────────────────────────
Gross profit       7,832
Ad spend          -3,256
Fixed costs         -450
────────────────────────
Net profit         4,126
Tax collected      (753)
Channels  Shopify $10.5K (140) · Stripe $2,024 (36)
Ads  Meta $2,379 · ROAS 2.6* · Google $877 · ROAS 3.4*  *platform-reported
7 days  sales ██▅▁▂▃▁  profit █▇▅▁▃▄▂
Month to date  $357.9K sales · $125.7K profit · 35.1%

Needs attention
🔴 Ads are not paying back: ROAS 1.40 is below break-even 1.59     (example)
🟡 Refund rate 6.2% is above the 5% limit                          (example)

💡 Net sales $12,479 (down 8% vs last Thu), net profit $4,126 (33.1% margin) ...
👉 Look at: ...
```

## Stack

Stack: JavaScript (Node.js ESM): a CLI with a Telegram bot and a scheduler, under 3,000 lines and one runtime. The only dependencies are `commander` and `dotenv`. Every API is called with the built-in `fetch`, so there are no SDKs.

## Quick start

```bash
npm install
npm run demo                       # full report from demo data, no keys needed
cp .env.example .env               # fill in the sources you use
node bin/revpulse.js doctor        # checks every connection
node bin/revpulse.js chat-id       # after you message the bot: prints the chat id for TELEGRAM_CHAT_IDS
node bin/revpulse.js report        # sends yesterday's report now
node bin/revpulse.js schedule --with-bot   # runs forever: daily at REPORT_TIME + Telegram commands
```

## Commands

| Command | What it does |
|---|---|
| `report [-p day\|today\|week\|mtd\|month] [-d YYYY-MM-DD] [--json] [--refresh]` | Builds and sends one report. Defaults to yesterday. Use `--json` for webhooks or n8n. |
| `schedule [--clients dir] [--with-bot] [--once]` | Daily report at `REPORT_TIME`. Weekly report on `WEEKLY_REPORT_DAY`. Last month's P&L on the 1st. Sends late (catch-up) if the server was down. Retries a failing source twice, 10 minutes apart. `--once` is for cron. |
| `bot [--clients dir]` | Answers `/yesterday /today /week /mtd /month /date 2026-11-20 /chatid`. Only chats listed in `TELEGRAM_CHAT_IDS` get data. |
| `history --days 30 [--csv file]` | Day-by-day P&L table, with optional CSV export. |
| `doctor [--ping]` | Checks the config, each source, the Telegram bot and the AI models. |
| `chat-id`, `test-telegram` | Telegram setup helpers. |

Global flags: `--env client.env`, `--demo`, `--dry-run` (print instead of send), `--no-ai`, `--debug`.

## How profit is calculated

| Line | Source |
|---|---|
| Gross sales, discounts | Shopify line items (price × qty before discounts) and Stripe charges |
| Returns / refunds | Counted **on the day the refund happened**, not the day the order was placed, the same way Shopify's own reports do it |
| COGS | Shopify variant **unit cost**. Items without a cost use `COGS_PCT`, and Stripe sales use `STRIPE_COGS_PCT`. Restocked returns give the cost back. |
| Payment fees | Stripe: the **actual** fee from balance transactions. Shopify: estimated with `SHOPIFY_FEE_PCT` + `SHOPIFY_FEE_FIXED`, marked with `*`. |
| Shipping costs | `SHIPPING_COST_PER_ORDER` × Shopify orders |
| Ad spend | Meta Ads Insights, Google Ads (`searchStream`) and `ADS_CSV` |
| Fixed costs | `DAILY_FIXED_COSTS` × days |
| Taxes | Shown, but never counted as revenue |
| Chargebacks | Stripe disputes, net of disputes won back |

- **Break-even ROAS** = net sales ÷ gross profit. Below it, every dollar spent on ads loses money.
- **ROAS** in the headline is blended (MER): all net sales divided by all ad spend. The ROAS shown per ad platform is what that platform reports itself.

Days are cut at local midnight in `REPORT_TIMEZONE`, and daylight-saving days are handled. If a source reports in another currency, it is converted with `FX_RATES`. A currency without a rate is left out of the totals and the report shows a warning.

## Reliability

- **A failing source does not stop the report.** The report still goes out, marks the missing source and raises an alert.
- **Outage detection.** If a channel that usually has orders reports 0, the report raises an alert (for example: checkout broken or API token revoked).
- **Day cache.** Finished days (`CACHE_SETTLE_HOURS` after midnight) are cached in `DATA_DIR`, so the daily run only fetches what is new. Shopify throttling (`THROTTLED`, `MAX_COST_EXCEEDED`) and HTTP 429/5xx are retried.
- **No duplicates.** `state.json` records every report sent, so restarts never send a report twice.
- **AI summary.** It uses the multi-model fallback router (Gemini → Groq → NVIDIA → OpenRouter → Ollama). The summary may only use numbers that appear in the facts; if it invents one, the next model is tried. If no model answers, a rule-based summary is used, so the report always goes out.
- **Secrets stay out of output.** Tokens are removed from all error messages. The Meta token is sent in a header, never in the URL.

## Several clients (agency setup)

Create one `.env` file per store in a folder, for example `clients/acme.env` (see `examples/clients/acme.env.example`). Keep the shared values (`TELEGRAM_BOT_TOKEN`, AI keys) in the main `.env`.

```bash
node bin/revpulse.js schedule --with-bot --clients clients
node bin/revpulse.js --env clients/acme.env report --dry-run
```

One bot serves every client. Each chat only sees the stores whose `TELEGRAM_CHAT_IDS` include it.

## API access needed (all read-only)

- **Shopify**: a custom app with `read_orders`, `read_products` and `read_inventory` (read_inventory is needed for unit costs). Use `read_all_orders` for history older than 60 days.
- **Stripe**: a restricted key with read access to *Balance*.
- **Meta**: a System User token with `ads_read`.
- **Google Ads**: a developer token, an OAuth client and a refresh token. Add the login customer id if you access the account through a manager (MCC) account.

## Deploy

```bash
docker build -t revenue-pulse .
docker run -d --env-file .env -v revpulse-data:/data revenue-pulse
```

Without Docker, use `pm2 start bin/revpulse.js -- schedule --with-bot`, or run `schedule --once` from cron or Windows Task Scheduler every 15 minutes.

## Tests

`npm test`: 36 tests with `node:test`. They need no network and no keys. They cover the Shopify, Stripe, Meta, Google and CSV parsing (with fake `fetch`), the profit math, FX conversion, timezones and DST, the cache, alerts, AI grounding and fallback, Telegram retries, the scheduler, bot routing and the CLI.
