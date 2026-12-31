import { query, type EffortLevel, type Options } from '@anthropic-ai/claude-agent-sdk'

import { mustExe } from './claude-exe.ts'

// One answer to text under system: no tools, no settings, one turn, no transcript. reads: it may read files first, with
// Read, Grep and Glob alone, in at most that many turns; refuse says why a call may not be (hostd bounds it to one
// folder). Whatever would ask a human is refused: nobody is there.
export interface OneShotReads {
  turns: number
  refuse: (tool: string, input: unknown) => string | undefined
}
const READ_TOOLS = ['Read', 'Grep', 'Glob']
export const oneShotOptions = (o: {
  system: string
  model: string
  effort?: string
  fast?: boolean
  exe: string
  env?: Record<string, string>
  cwd: string
  reads?: OneShotReads
  abortController: AbortController
}): Options => ({
  pathToClaudeCodeExecutable: o.exe,
  cwd: o.cwd,
  env: { ...process.env, ...o.env },
  model: o.model,
  effort: o.effort as EffortLevel | undefined, // validated by the CLI
  ...(o.fast && { settings: { fastMode: true } }),
  tools: o.reads ? READ_TOOLS : [],
  maxTurns: o.reads?.turns ?? 1,
  // never a mode that allows a read by itself: what the hook lets pass still asks canUseTool, which refuses
  ...(o.reads && { permissionMode: 'default' as const }),
  verbatimPrompts: true, // the text is sent as written: nothing in it names a file or a command to the CLI
  ...(o.reads && {
    canUseTool: async () => ({ behavior: 'deny' as const, message: 'Not allowed here.' }),
    hooks: {
      PreToolUse: [
        {
          hooks: [
            async (h) => {
              const why =
                h.hook_event_name !== 'PreToolUse'
                  ? undefined
                  : READ_TOOLS.includes(h.tool_name)
                    ? o.reads!.refuse(h.tool_name, h.tool_input)
                    : 'Not allowed here.'
              return why
                ? {
                    hookSpecificOutput: {
                      hookEventName: 'PreToolUse',
                      permissionDecision: 'deny',
                      permissionDecisionReason: why,
                    },
                  }
                : { continue: true }
            },
          ],
        },
      ],
    },
  }),
  settingSources: [],
  persistSession: false,
  systemPrompt: o.system,
  abortController: o.abortController,
})
export async function oneShot(o: {
  text: string
  system: string
  model: string
  effort?: string
  fast?: boolean
  binary?: string
  env?: Record<string, string>
  cwd: string
  reads?: OneShotReads
  signal: AbortSignal
}) {
  const exe = mustExe(o)
  const abortController = new AbortController()
  o.signal.addEventListener('abort', () => abortController.abort())
  const q = query({ prompt: o.text, options: oneShotOptions({ ...o, exe, abortController }) })
  try {
    for await (const m of q) {
      if (m.type !== 'result') continue
      if (m.subtype !== 'success' || m.is_error)
        // whole: hostd cuts it once redacted. usd: a call that ran out of turns was paid for too
        throw Object.assign(new Error(`claude: ${m.subtype === 'success' ? m.result : m.errors.join('; ')}`), {
          usd: m.total_cost_usd ?? 0,
        })
      return { text: m.result, usd: m.total_cost_usd ?? 0 }
    }
    throw new Error('claude exited without an answer')
  } finally {
    q.close()
  }
}
