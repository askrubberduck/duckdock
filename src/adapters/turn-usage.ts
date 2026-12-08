import type { GrokModels } from '../external-acp-schema.ts'
import type { ClaudeUsage, OpencodeRow } from '../external-transcript-schema.ts'
import { longContext } from '../hostd/prices.ts'
import type { TokenCounts, TurnUsage } from '../protocol.ts'

export const zeroTokens = (): TokenCounts => ({ in: 0, out: 0, cacheRead: 0, cacheWrite: 0 })
export const addTokens = (a: TokenCounts, b: TokenCounts): TokenCounts => ({
  in: a.in + b.in,
  out: a.out + b.out,
  cacheRead: a.cacheRead + b.cacheRead,
  cacheWrite: a.cacheWrite + b.cacheWrite,
})
// One request's tokens onto its model's usage in a turn; a request over the long-context threshold goes to long too.
// x: its claude extras (TurnUsage.cache1h, webSearches), kept only when above 0.
export function addRequest(
  by: Map<string, TurnUsage>,
  model: string,
  req: TokenCounts,
  x: { cache1h?: number; webSearches?: number } = {},
) {
  const u = by.get(model)
  const isLong = longContext(model, req)
  const long = isLong ? addTokens(u?.long ?? zeroTokens(), req) : u?.long
  const cache1h = (u?.cache1h ?? 0) + (x.cache1h ?? 0),
    long1h = (u?.long1h ?? 0) + (isLong ? (x.cache1h ?? 0) : 0),
    webSearches = (u?.webSearches ?? 0) + (x.webSearches ?? 0)
  by.set(model, {
    model,
    tokens: addTokens(u?.tokens ?? zeroTokens(), req),
    ...(long && { long }),
    ...(cache1h > 0 && { cache1h }),
    ...(long1h > 0 && { long1h }),
    ...(webSearches > 0 && { webSearches }),
  })
}
// opencode's tokens: reasoning bills as output.
export const ocTokens = (k: NonNullable<OpencodeRow['tokens']>): TokenCounts => ({
  in: k.input ?? 0,
  out: (k.output ?? 0) + (k.reasoning ?? 0),
  cacheRead: k.cache?.read ?? 0,
  cacheWrite: k.cache?.write ?? 0,
})

// Claude writes an assistant message once per content block, each with the message's usage so far: the last one
// seen per message id is its usage. Used for the live stream and for transcripts alike; a transcript's parse resumes
// from the entries it saved (an older save has no cache1h or webSearches).
export type ClaudeSeen = [string, { model: string; t: TokenCounts; cache1h?: number; webSearches?: number }][]
export function claudeAcc(from: ClaudeSeen = []) {
  let seen = new Map(from)
  const sum = (): TurnUsage[] => {
    const by = new Map<string, TurnUsage>()
    for (const { model, t, ...x } of seen.values()) addRequest(by, model, t, x)
    return [...by.values()]
  }
  return {
    add(m: { message?: { id?: string | null; model?: string | null; usage?: ClaudeUsage | null } | null }) {
      const msg = m.message,
        u = msg?.usage
      if (!u || typeof msg?.model !== 'string' || msg.model.startsWith('<')) return
      seen.set(msg.id ?? `#${seen.size}`, {
        model: msg.model,
        t: {
          in: u.input_tokens ?? 0,
          out: u.output_tokens ?? 0,
          cacheRead: u.cache_read_input_tokens ?? 0,
          cacheWrite: u.cache_creation_input_tokens ?? 0,
        },
        cache1h: u.cache_creation?.ephemeral_1h_input_tokens ?? 0,
        webSearches: u.server_tool_use?.web_search_requests ?? 0,
      })
    },
    sum,
    entries: (): ClaudeSeen => [...seen],
    take(): TurnUsage[] {
      const r = sum()
      seen = new Map()
      return r
    },
  }
}
// grok's usage of a turn, by model: its input counts the cached tokens, cost is in 1e-10 USD ticks.
export const grokUsage = (by: GrokModels): TurnUsage[] =>
  Object.entries(by).map(([model, t]) => {
    const cacheRead = t.cachedReadTokens ?? 0
    return {
      model,
      tokens: { in: Math.max(0, t.inputTokens - cacheRead), out: t.outputTokens, cacheRead, cacheWrite: 0 },
      ...(t.costUsdTicks != null && { costUsd: t.costUsdTicks / 1e10 }),
    }
  })
