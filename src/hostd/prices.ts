import type { TokenCounts } from "../protocol.ts";

// USD per million tokens, API list prices. Edited by hand when vendors change them; a model missing here reports no
// cost (the report shows "no price") rather than a guess. Cache write: Anthropic 5-minute, OpenAI 30-minute.
export const PRICES: Record<string, { in: number; out: number; cacheRead: number; cacheWrite: number }> = {
  "claude-fable-5-1": { in: 10, out: 50, cacheRead: 0.25, cacheWrite: 12.5 },
  "claude-mythos-5-1": { in: 10, out: 50, cacheRead: 0.25, cacheWrite: 12.5 },
  "claude-fable-5": { in: 10, out: 50, cacheRead: 1, cacheWrite: 12.5 },
  "claude-mythos-5": { in: 10, out: 50, cacheRead: 1, cacheWrite: 12.5 },
  "claude-opus-5-5": { in: 4, out: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-opus-5": { in: 5, out: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "claude-opus-4-8": { in: 5, out: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "claude-opus-4-7": { in: 5, out: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "claude-opus-4-6": { in: 5, out: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "claude-sonnet-5-5": { in: 2, out: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  "claude-sonnet-5": { in: 2, out: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  "claude-sonnet-4-6": { in: 3, out: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  "claude-haiku-5-5": { in: 0.1, out: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  "claude-haiku-4-5": { in: 1, out: 5, cacheRead: 0.1, cacheWrite: 1.25 },
  "gpt-6.1-sol": { in: 2, out: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "gpt-6-astra": { in: 10, out: 50, cacheRead: 1, cacheWrite: 12.5 },
  "gpt-6-sol": { in: 2, out: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  "gpt-6-luna": { in: 0.1, out: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  "gpt-5.6-sol": { in: 4, out: 20, cacheRead: 0.4, cacheWrite: 5 },
  "gpt-5.6-terra": { in: 2, out: 12, cacheRead: 0.2, cacheWrite: 2.5 },
  "gpt-5.6-luna": { in: 0.2, out: 1.2, cacheRead: 0.02, cacheWrite: 0.25 },
};

// A dated (-20261001) or bracketed ([1m]) id prices as its family; the longest matching key wins.
export function priceOf(model: string, t: TokenCounts): number | null {
  const id = model.replace(/\[.*\]$/, "");
  const key = Object.keys(PRICES)
    .filter((k) => id === k || id.startsWith(`${k}-`))
    .sort((a, b) => b.length - a.length)[0];
  if (!key) return null;
  const p = PRICES[key]!;
  return (t.in * p.in + t.out * p.out + t.cacheRead * p.cacheRead + t.cacheWrite * p.cacheWrite) / 1e6;
}
