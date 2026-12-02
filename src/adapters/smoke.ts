// Live smoke: one turn per agent in a temp git dir. Costs a few cents. `bun src/adapters/smoke.ts [claude|codex|opencode|antigravity|grok] [ask]`
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { AdapterEvent, AdapterFactory, AgentPermission } from '../protocol.ts'
import { antigravity } from './antigravity.ts'
import { claude } from './claude.ts'
import { codex } from './codex.ts'
import { grok } from './grok.ts'
import { opencode } from './opencode.ts'

const permission = (process.argv[3] ?? 'bypass') as AgentPermission
const agents: Record<string, AdapterFactory> = { claude, codex, opencode, antigravity, grok }
process.env.ANTHROPIC_MODEL ??= 'haiku' // claude adapter has no model option; the CLI reads this
// The model a smoke turn runs on where the agent's default needs a login.
const SMOKE_MODEL: Partial<Record<string, string>> = {
  opencode: process.env.OPENCODE_SMOKE_MODEL ?? 'opencode/big-pickle',
}

for (const name of process.argv[2] ? [process.argv[2]] : ['claude', 'codex']) {
  const cwd = await mkdtemp(join(tmpdir(), `dd-smoke-${name}-`))
  await Bun.$`git -C ${cwd} init -q`
  let beforeTool = 0
  const { promise: done, resolve } = Promise.withResolvers<void>()
  const a = await agents[name]!({
    cwd,
    permission,
    model: SMOKE_MODEL[name], // free, no login
    emit(e: AdapterEvent) {
      console.log(name, JSON.stringify(e).slice(0, 200))
      if (e.type === 'approval_request') a.approve(e.id, 'allow')
      if (e.type === 'turn_complete') resolve()
    },
    beforeTool: async () => void beforeTool++,
  })
  void a.send('Run the shell command `touch hello.txt`, then reply with exactly: done')
  await done
  console.log(
    name,
    'agentSessionId',
    a.agentSessionId,
    'beforeTool calls',
    beforeTool,
    'file',
    await Bun.file(join(cwd, 'hello.txt')).exists(),
  )
  await a.stop()
}
process.exit(0)
