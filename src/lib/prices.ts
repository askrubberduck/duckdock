import type { TokenCounts } from '../protocol.ts'

type Tier = { in: number; out: number; cacheRead: number; cacheWrite: number }
// over: a request whose prompt (input, cache read and cache write tokens) is above it pays the long tier, whole.
type Price = Tier & { long?: Tier & { over: number } }

// USD per million tokens, API list prices, standard tier. Edited by hand when vendors change them; a model missing here
// reports no cost (the report shows "no price") rather than a guess. A limit counts it at the top price (topPrice). Cache write: Anthropic 5-minute, OpenAI 30-minute.
// OpenAI's long context (>272K input): input, cache read and cache write twice, output 1.5×.
const dbl = (p: Tier): Tier => ({
  in: p.in * 2,
  out: p.out * 1.5,
  cacheRead: p.cacheRead * 2,
  cacheWrite: p.cacheWrite * 2,
})
const openai = (p: Tier): Price => ({ ...p, long: { over: 272_000, ...dbl(p) } })
const PRICES: Record<string, Price> = {
  // https://platform.claude.com/docs/en/about-claude/pricing (checked 2026-11-13). The 1M context window costs the
  // same throughout, except Haiku 5.5's prompts over 100K tokens.
  'claude-fable-5-2': { in: 8, out: 40, cacheRead: 0.2, cacheWrite: 10 },
  'claude-mythos-5-2': { in: 8, out: 40, cacheRead: 0.2, cacheWrite: 10 },
  'claude-fable-5-1': { in: 10, out: 50, cacheRead: 0.25, cacheWrite: 12.5 },
  'claude-mythos-5-1': { in: 10, out: 50, cacheRead: 0.25, cacheWrite: 12.5 },
  'claude-fable-5': { in: 10, out: 50, cacheRead: 1, cacheWrite: 12.5 },
  'claude-mythos-5': { in: 10, out: 50, cacheRead: 1, cacheWrite: 12.5 },
  // Not on the page: priced as Fable 5, the human's decision.
  'claude-mythos-preview': { in: 10, out: 50, cacheRead: 1, cacheWrite: 12.5 },
  'claude-opus-5-5': { in: 4, out: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-opus-5': { in: 5, out: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-opus-4-8': { in: 5, out: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-opus-4-7': { in: 5, out: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-opus-4-6': { in: 5, out: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-opus-4-5': { in: 5, out: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-sonnet-5-5': { in: 2, out: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-sonnet-5': { in: 2, out: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  'claude-sonnet-4-6': { in: 3, out: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  'claude-sonnet-4-5': { in: 3, out: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  'claude-haiku-5-5': {
    in: 0.1,
    out: 0.5,
    cacheRead: 0.01,
    cacheWrite: 0.125,
    long: { over: 100_000, in: 0.5, out: 2.5, cacheRead: 0.05, cacheWrite: 0.625 },
  },
  'claude-haiku-4-5': { in: 1, out: 5, cacheRead: 0.1, cacheWrite: 1.25 },
  // https://developers.openai.com/api/docs/pricing (checked 2026-11-13).
  'gpt-6-astra': openai({ in: 10, out: 50, cacheRead: 1, cacheWrite: 12.5 }),
  'gpt-6.1-sol': openai({ in: 2, out: 10, cacheRead: 0.1, cacheWrite: 2.5 }),
  'gpt-6.1-terra': openai({ in: 1, out: 5, cacheRead: 0.05, cacheWrite: 1.25 }),
  'gpt-6-sol': openai({ in: 2, out: 10, cacheRead: 0.2, cacheWrite: 2.5 }),
  'gpt-6-luna': openai({ in: 0.1, out: 0.5, cacheRead: 0.01, cacheWrite: 0.125 }),
  'gpt-5.6-sol': openai({ in: 4, out: 20, cacheRead: 0.4, cacheWrite: 5 }),
  'gpt-5.6-terra': openai({ in: 2, out: 12, cacheRead: 0.2, cacheWrite: 2.5 }),
  'gpt-5.6-luna': openai({ in: 0.2, out: 1.2, cacheRead: 0.02, cacheWrite: 0.25 }),
}

// A dated (-20261001) or bracketed ([1m]) id prices as its family; the longest matching key wins.
function priceFor(model: string): Price | undefined {
  const id = model.replace(/\[.*\]$/, '')
  const key = Object.keys(PRICES)
    .filter((k) => id === k || id.startsWith(`${k}-`))
    .sort((a, b) => b.length - a.length)[0]
  return key ? PRICES[key] : undefined
}

// One request's tokens: whether its prompt pays the model's long-context tier.
export function longContext(model: string, req: TokenCounts): boolean {
  const over = priceFor(model)?.long?.over
  return over !== undefined && req.in + req.cacheRead + req.cacheWrite > over
}

const cost = (t: TokenCounts, p: Tier) =>
  t.in * p.in + t.out * p.out + t.cacheRead * p.cacheRead + t.cacheWrite * p.cacheWrite

// Anthropic: a 1-hour cache write costs 2× input (cacheWrite holds the 5-minute 1.25×); a web search $10 per 1000.
// long1h: the 1-hour writes of long-context requests, at the long tier.
type Extras = { cache1h?: number; long1h?: number; webSearches?: number }
const surcharge = (p: Tier) => 2 * p.in - p.cacheWrite
const extra = (model: string, p: Price, x: Extras) =>
  ((x.cache1h ?? 0) - (x.long1h ?? 0)) * surcharge(p)
  + (x.long1h ?? 0) * surcharge(p.long ?? p)
  + (model.startsWith('claude-') ? (x.webSearches ?? 0) * 10_000 : 0)

// t: a turn's tokens; long: the part of them from requests over the long-context threshold (TurnUsage.long);
// x: its claude extras (TurnUsage.cache1h, long1h, webSearches).
export function priceOf(model: string, t: TokenCounts, long?: TokenCounts, x: Extras = {}): number | null {
  const p = priceFor(model)
  if (!p) return null
  if (!long || !p.long) return (cost(t, p) + extra(model, p, x)) / 1e6
  const rest = {
    in: t.in - long.in,
    out: t.out - long.out,
    cacheRead: t.cacheRead - long.cacheRead,
    cacheWrite: t.cacheWrite - long.cacheWrite,
  }
  return (cost(rest, p) + cost(long, p.long) + extra(model, p, x)) / 1e6
}

// The most that these tokens cost at any model here: what a limit counts for a model without a price.
export const topPrice = (t: TokenCounts, long?: TokenCounts, x: Extras = {}) =>
  Math.max(...Object.keys(PRICES).map((k) => priceOf(k, t, long, x)!))
