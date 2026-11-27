import { change, createMoneyFormatter, pct } from './money.js';

export const PROMPT_VERSION = 'summary-v1';

/** The facts the summary may use, already formatted, so the model copies numbers instead of computing them. */
export function buildFacts(ctx, insights, cfg) {
  const fmt = createMoneyFormatter(cfg.currency, cfg.locale);
  const m = ctx.current;
  const facts = {
    store: cfg.storeName,
    period: `${ctx.period.title}, ${ctx.period.subtitle}${ctx.period.partial ? ' (so far)' : ''}`,
    netSales: fmt.money(m.sales.netSales),
    orders: m.sales.orders,
    averageOrderValue: m.ratios.aov == null ? null : fmt.money(m.ratios.aov),
    refunds: fmt.money(m.sales.refunds),
    refundRate: pct(m.ratios.refundRate),
    adSpend: fmt.money(m.costs.adSpend),
    roas: m.ratios.mer == null ? null : m.ratios.mer.toFixed(2),
    breakEvenRoas: m.ratios.breakevenRoas == null ? null : m.ratios.breakevenRoas.toFixed(2),
    cogs: fmt.money(m.costs.cogs),
    paymentFees: fmt.money(m.costs.fees),
    grossProfit: fmt.money(m.profit.grossProfit),
    netProfit: fmt.money(m.profit.netProfit),
    netMargin: pct(m.ratios.netMargin),
    changes: {},
    findings: insights.map((i) => `${i.level}: ${i.text}`),
  };
  for (const [key, c] of Object.entries(ctx.comparisons || {})) {
    const d = (a, b) => {
      const x = change(a, b);
      return x == null ? 'n/a' : `${x >= 0 ? '+' : '-'}${pct(Math.abs(x), 0)}`;
    };
    facts.changes[c.label] = {
      netSales: d(m.sales.netSales, c.metrics.sales.netSales),
      netProfit: d(m.profit.netProfit, c.metrics.profit.netProfit),
      adSpend: d(m.costs.adSpend, c.metrics.costs.adSpend),
      orders: d(m.sales.orders, c.metrics.sales.orders),
    };
  }
  return facts;
}

const numberTokens = (s) =>
  (String(s).match(/\d[\d,.]*/g) || []).map((t) => t.replace(/,/g, '').replace(/\.$/, '')).filter((t) => t && t !== '.');

/** Every number in the AI text must appear in the facts (small counts like "2 things" are allowed). */
export function isGrounded(text, facts) {
  const allowed = new Set(numberTokens(JSON.stringify(facts)));
  return numberTokens(text).every((t) => allowed.has(t) || (Number(t) <= 10 && !t.includes('.')));
}

/** Summary without AI: always available, also used when every model fails. */
export function ruleSummary(ctx, insights, cfg) {
  const fmt = createMoneyFormatter(cfg.currency, cfg.locale);
  const m = ctx.current;
  const ref = ctx.comparisons?.lastWeek || ctx.comparisons?.prev;
  const d = ref ? change(m.sales.netSales, ref.metrics.sales.netSales) : null;
  const trend = d == null ? '' : ` (${d >= 0 ? 'up' : 'down'} ${pct(Math.abs(d), 0)} ${ref.label})`;
  const biggest = [
    ['ads', m.costs.adSpend],
    ['product costs', m.costs.cogs],
    ['fixed costs', m.costs.fixed],
    ['payment fees', m.costs.fees],
  ].sort((a, b) => b[1] - a[1])[0];
  let s = `Net sales ${fmt.money(m.sales.netSales)}${trend}, net profit ${fmt.money(m.profit.netProfit)}`;
  if (m.ratios.netMargin != null) s += ` (${pct(m.ratios.netMargin)} margin)`;
  s += '.';
  if (biggest[1] > 0) s += ` Biggest cost: ${biggest[0]} at ${fmt.money(biggest[1])}.`;
  const top = insights.find((i) => i.level === 'alert' || i.level === 'warn');
  const action = top ? `Look at: ${top.text.charAt(0).toLowerCase()}${top.text.slice(1)}.` : 'No issues found; keep the current plan.';
  return { summary: s, action, source: 'rules' };
}

const SYSTEM = `You are the finance analyst of an online store. You write the 2-3 sentence summary at the top of the owner's daily profit report in Telegram.
Rules:
- Use ONLY the facts given. Copy numbers exactly as written in the facts; never calculate new numbers, never invent causes.
- Lead with what matters most for profit today (a loss, unprofitable ads, a refund spike, or a strong day).
- Plain words for a busy owner, no jargon, no greetings, no emojis.
- "action" is one concrete next step (max 20 words) based on the findings.
Reply as JSON: {"summary": "...", "action": "..."}`;

/**
 * AI summary over the multi-model fallback router. Any failure (no keys, every model down,
 * ungrounded numbers) falls back to `ruleSummary`, so the report is always sent.
 */
export async function writeSummary({ ctx, insights, cfg, ai, logger = console }) {
  const fallback = () => ruleSummary(ctx, insights, cfg);
  if (!cfg.aiSummary || !ai || !ai.enabledCount) return fallback();
  const facts = buildFacts(ctx, insights, cfg);
  try {
    const r = await ai.generate({
      system: SYSTEM,
      messages: [{ role: 'user', content: `Facts:\n${JSON.stringify(facts, null, 1)}` }],
      json: true,
      temperature: 0.3,
      maxTokens: 1024,
      totalBudgetMs: Number(cfg.env.AI_TOTAL_BUDGET_MS) || 25000,
      parse: (text) => {
        const j = JSON.parse(String(text).replace(/^\s*```(?:json)?|```\s*$/g, ''));
        if (typeof j.summary !== 'string' || j.summary.length < 20 || j.summary.length > 700) throw new Error('summary missing or wrong length');
        if (!isGrounded(j.summary + ' ' + (j.action || ''), facts)) throw new Error('summary has numbers that are not in the facts');
        return { summary: j.summary.trim(), action: typeof j.action === 'string' ? j.action.trim().slice(0, 200) : '' };
      },
    });
    return { ...r.data, source: r.target };
  } catch (err) {
    logger.warn?.(`[ai] summary fell back to rules: ${err.message}`);
    return fallback();
  }
}
