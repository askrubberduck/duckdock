import type { ClaudeUsage } from "../external-schema.ts";
import type { TokenCounts, TurnUsage } from "../protocol.ts";

const ZERO = (): TokenCounts => ({ in: 0, out: 0, cacheRead: 0, cacheWrite: 0 });

// Claude writes an assistant message once per content block, each with the message's usage so far: the last one
// seen per message id is its usage. Used for the live stream and for transcripts alike.
export function claudeAcc() {
  let seen = new Map<string, { model: string; t: TokenCounts }>();
  let n = 0;
  return {
    add(m: { message?: { id?: string | null; model?: string | null; usage?: ClaudeUsage | null } | null }) {
      const msg = m.message,
        u = msg?.usage;
      if (!u || typeof msg?.model !== "string" || msg.model.startsWith("<")) return;
      seen.set(msg.id ?? `#${n++}`, {
        model: msg.model,
        t: {
          in: u.input_tokens ?? 0,
          out: u.output_tokens ?? 0,
          cacheRead: u.cache_read_input_tokens ?? 0,
          cacheWrite: u.cache_creation_input_tokens ?? 0,
        },
      });
    },
    take(): TurnUsage[] {
      const by = new Map<string, TokenCounts>();
      for (const { model, t } of seen.values()) {
        const s = by.get(model) ?? ZERO();
        by.set(model, {
          in: s.in + t.in,
          out: s.out + t.out,
          cacheRead: s.cacheRead + t.cacheRead,
          cacheWrite: s.cacheWrite + t.cacheWrite,
        });
      }
      seen = new Map();
      return [...by].map(([model, tokens]) => ({ model, tokens }));
    },
  };
}
