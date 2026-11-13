import type { ClaudeUsage, OpencodeRow } from '../external-schema.ts'
import type { TokenCounts, TurnUsage } from '../protocol.ts'

export const zeroTokens = (): TokenCounts => ({ in: 0, out: 0, cacheRead: 0, cacheWrite: 0 })
export const addTokens = (a: TokenCounts, b: TokenCounts): TokenCounts => ({
  in: a.in + b.in,
  out: a.out + b.out,
  cacheRead: a.cacheRead + b.cacheRead,
  cacheWrite: a.cacheWrite + b.cacheWrite,
})
// opencode's tokens: reasoning bills as output.
export const ocTokens = (k: NonNullable<OpencodeRow['tokens']>): TokenCounts => ({
  in: k.input ?? 0,
  out: (k.output ?? 0) + (k.reasoning ?? 0),
  cacheRead: k.cache?.read ?? 0,
  cacheWrite: k.cache?.write ?? 0,
})

// Claude writes an assistant message once per content block, each with the message's usage so far: the last one
// seen per message id is its usage. Used for the live stream and for transcripts alike; a transcript's parse resumes
// from the entries it saved.
export type ClaudeSeen = [string, { model: string; t: TokenCounts }][]
export function claudeAcc(from: ClaudeSeen = []) {
  let seen = new Map(from)
  const sum = (): TurnUsage[] => {
    const by = new Map<string, TokenCounts>()
    for (const { model, t } of seen.values()) by.set(model, addTokens(by.get(model) ?? zeroTokens(), t))
    return [...by].map(([model, tokens]) => ({ model, tokens }))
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
