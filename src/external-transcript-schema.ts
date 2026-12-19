import { z } from 'zod'

import { n, obj } from './external-schema.ts'
import { bool as b, str as s } from './settings-schema.ts'

// Agent transcripts on disk (hostd/usage-scan.ts): a line (a row's data) each, one not of its shape skipped as one
// not JSON. codex's by its type, an event_msg by its payload's: another one is never read.
const claudeUsage = obj({
  input_tokens: n.nullish(),
  output_tokens: n.nullish(),
  cache_read_input_tokens: n.nullish(),
  cache_creation_input_tokens: n.nullish(),
  cache_creation: obj({ ephemeral_1h_input_tokens: n.nullish() }).nullish(),
  server_tool_use: obj({ web_search_requests: n.nullish() }).nullish(),
})
export type ClaudeUsage = z.infer<typeof claudeUsage>
export const claudeLine = obj({
  type: s.nullish(),
  uuid: s.nullish(),
  sessionId: s.nullish(),
  cwd: s.nullish(),
  timestamp: s.nullish(),
  gitBranch: s.nullish(),
  isMeta: b.nullish(),
  isSidechain: b.nullish(),
  isCompactSummary: b.nullish(),
  message: obj({
    id: s.nullish(),
    model: s.nullish(),
    content: z.unknown().optional(),
    usage: claudeUsage.nullish(),
  }).nullish(),
})
// A claude subagent's <session>/subagents/agent-<id>.meta.json: the call that started it.
export const claudeAgentMeta = obj({ toolUseId: s.nullish() })
const codexTokens = obj({
  input_tokens: n.nullish(),
  cached_input_tokens: n.nullish(),
  output_tokens: n.nullish(),
  cache_write_input_tokens: n.nullish(),
})
export type CodexTokens = z.infer<typeof codexTokens>
const codexMeta = obj({
  id: s.nullish(),
  cwd: s.nullish(),
  creator_account_id: s.nullish(),
  git: obj({ branch: s.nullish() }).nullish(),
})
export type CodexMeta = z.infer<typeof codexMeta>
const event = <T extends string, S extends z.ZodRawShape>(type: T, shape: S) => obj({ type: z.literal(type), ...shape })
export const codexLine = z.discriminatedUnion('type', [
  event('session_meta', { payload: codexMeta }),
  event('turn_context', { payload: obj({ model: s.nullish() }) }),
  event('event_msg', {
    timestamp: s.nullish(),
    payload: z.discriminatedUnion('type', [
      event('task_started', {}),
      event('thread_settings_applied', { thread_settings: obj({ model: s.nullish() }).nullish() }),
      event('token_count', {
        info: obj({ total_token_usage: codexTokens.nullish(), last_token_usage: codexTokens.nullish() }).nullish(),
      }),
    ]),
  }),
])
export const opencodeRow = obj({
  time: obj({ created: n.nullish() }).nullish(),
  cost: n.nullish(),
  model: obj({ providerID: s.nullish(), id: s.nullish() }).nullish(),
  tokens: obj({
    input: n.nullish(),
    output: n.nullish(),
    reasoning: n.nullish(),
    cache: obj({ read: n.nullish(), write: n.nullish() }).nullish(),
  }).nullish(),
})
export type OpencodeRow = z.infer<typeof opencodeRow>
