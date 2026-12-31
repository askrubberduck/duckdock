import { query, type EffortLevel, type Options } from '@anthropic-ai/claude-agent-sdk'

import { mustExe } from './claude-exe.ts'

// One answer to text under system: no tools, no settings, one turn, no transcript.
export const oneShotOptions = (o: {
  system: string
  model: string
  effort?: string
  fast?: boolean
  exe: string
  env?: Record<string, string>
  cwd: string
  abortController: AbortController
}): Options => ({
  pathToClaudeCodeExecutable: o.exe,
  cwd: o.cwd,
  env: { ...process.env, ...o.env },
  model: o.model,
  effort: o.effort as EffortLevel | undefined, // validated by the CLI
  ...(o.fast && { settings: { fastMode: true } }),
  tools: [],
  maxTurns: 1,
  verbatimPrompts: true, // the text is sent as written: nothing in it names a file or a command to the CLI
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
        throw new Error(`claude: ${m.subtype === 'success' ? m.result : m.errors.join('; ')}`) // whole: hostd cuts it once redacted
      return { text: m.result, usd: m.total_cost_usd ?? 0 }
    }
    throw new Error('claude exited without an answer')
  } finally {
    q.close()
  }
}
