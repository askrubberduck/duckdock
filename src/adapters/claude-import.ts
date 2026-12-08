import {
  getSessionInfo,
  getSessionMessages,
  listSessions,
  renameSession,
  type SDKMessage,
  type SessionMessage,
} from '@anthropic-ai/claude-agent-sdk'

import { claudeLine } from '../external-transcript-schema.ts'
import { type AgentImport, type Found, type Step } from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import { mapClaudeMessage } from './claude-events.ts'
import { isStep } from './import.ts'

// The SDK's own reader, under hostd's claude config dir (CLAUDE_CONFIG_DIR, else ~/.claude): the conversation chain
// only, so a rewound branch drops out, without subagent messages. customTitle: a /rename's, else the ai title; summary
// falls back to the prompts. ponytail: no tool_use_result in it, so an Edit's result comes without its patch.
async function claudeSession(id: string): Promise<Found | null> {
  const info = await getSessionInfo(id)
  if (!info?.cwd) return null
  const cost = { total: 0, inTurn: true } // inTurn: no turn_started; turns are made below
  return {
    cwd: info.cwd,
    title: info.customTitle ?? info.summary,
    steps: async () => (await getSessionMessages(id)).flatMap((m) => claudeSteps(m, cost)),
  }
}
// A user message's text is the message (a slash command as typed); its tool_result blocks and the assistant's go
// through the live mapping. Meta and compaction-summary messages are skipped.
function claudeSteps(m: SessionMessage, cost: Parameters<typeof mapClaudeMessage>[1]): Step[] {
  const msg = m.message as { content?: unknown; model?: unknown } | null
  if ((m.type !== 'user' && m.type !== 'assistant') || (m as { is_meta?: boolean }).is_meta || !msg) return []
  const c = msg.content
  const said: string =
    m.type !== 'user'
      ? ''
      : typeof c === 'string'
        ? c
        : Array.isArray(c)
          ? c
              .filter((b) => b?.type === 'text')
              .map((b) => b.text)
              .join('\n')
          : ''
  const cmd = /<command-name>(.*?)<\/command-name>/.exec(said)?.[1]
  const text = cmd
    ? `${cmd} ${/<command-args>([\s\S]*?)<\/command-args>/.exec(said)?.[1] ?? ''}`.trim()
    : /^(<local-command-|\[Request interrupted)/.test(said)
      ? ''
      : said
  const model =
    m.type === 'assistant' && typeof msg.model === 'string' && !msg.model.startsWith('<') ? msg.model : undefined // not "<synthetic>"
  return [
    ...(text ? [{ type: 'user' as const, text }] : []),
    ...mapClaudeMessage({ ...m, parent_tool_use_id: null } as unknown as SDKMessage, cost).filter(isStep),
    ...(model ? [{ type: 'model' as const, model }] : []),
  ]
}

// A claude subagent's transcript (an agent task's output file, JSONL) as a short chat: its prompts, replies and a line
// per tool call. Attachments (hooks), meta and system lines are left out, as is a line the read's tail cut.
export function agentChat(jsonl: string): string {
  const cost = { total: 0, inTurn: true },
    out: string[] = []
  for (const line of jsonl.split('\n')) {
    let m
    try {
      m = parse(claudeLine, JSON.parse(line), 'claude line')
    } catch {
      continue
    } // parse: the whole line, as written
    for (const s of claudeSteps({ ...m, is_meta: m.isMeta } as unknown as SessionMessage, cost)) {
      // the SDK's reader takes these lines too
      if (s.type === 'user') out.push(`> ${s.text.trim()}`)
      else if (s.type === 'assistant_text' && s.text.trim()) out.push(s.text.trim())
      else if (s.type === 'tool_call') {
        const o = (s.input ?? {}) as Record<string, unknown>,
          v = [o.command, o.file_path, o.path, o.pattern, o.url, o.description].find((x) => typeof x === 'string')
        out.push(`[${s.name}] ${(v as string | undefined)?.split('\n')[0] ?? ''}`.trimEnd())
      }
    }
  }
  return out.join('\n')
}

// claude's stored sessions (import.ts): its transcripts whose cwd is dir, its worktrees' not; a rename is a
// custom-title entry, as /rename writes.
export const importer: AgentImport = {
  session: (id) => claudeSession(id),
  list: async (dir, _o, limit) =>
    (await listSessions({ dir, includeWorktrees: false, limit })).map((x) => ({
      id: x.sessionId,
      title: x.customTitle ?? x.summary,
      at: x.lastModified,
    })),
  rename: (id, title) => renameSession(id, title),
}
