// Stand-in for any agent over ACP, in the shapes of a recorded one. FAKE_ACP_AS: gemini (0.74.1: modes and models,
// session/load, which says the chat again before it answers) or kimi (2.11.0: config options, session/resume; it starts in
// "auto", as Qwen Code 0.32.0 does). session/new makes s-1; a resume of "gone" fails. A prompt's text picks its turn:
// "edit" replays the recorded edit and its ask; "spoof" asks for a tool titled as one of duckdock's own; "leave" asks to end its plan,
// then takes a mode that asks nothing; "hang" waits for
// session/cancel; "bad" sends an update not of ACP's shape; "die" exits mid-turn; another text gets a short answer.
// FAKE_ACP_FAULT breaks the start: silent (no answer, a word on stderr), protocol (version 2), auth (a sign-in is due),
// bare (no modes, no models, no way back to a session),
// stubborn (version 2, and it ignores SIGTERM). FAKE_ACP_LOG: a file each message from duckdock is appended to.
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'

const as = process.env.FAKE_ACP_AS ?? 'gemini',
  fault = process.env.FAKE_ACP_FAULT
const log = (m: unknown) =>
  process.env.FAKE_ACP_LOG && appendFileSync(process.env.FAKE_ACP_LOG, JSON.stringify(m) + '\n')
const out = (m: object) => console.log(JSON.stringify({ jsonrpc: '2.0', ...m }))
const update = (u: object) => out({ method: 'session/update', params: { sessionId: 's-1', update: u } })
const say = (text: string) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
const answers = new Map<number | string, (r: unknown) => void>()
const ask = (m: { id: number | string }) => new Promise((r) => (answers.set(m.id, r), out(m)))
let cancel = () => {}

let mode = as === 'kimi' ? 'auto' : 'default'
const modes = ['default', 'autoEdit', 'plan', 'auto'].map((id) => ({ id, name: id }))
const options = () => [
  {
    ...{ type: 'select', id: 'model', name: 'Model', category: 'model', currentValue: 'k-1' },
    options: ['k-1', 'k-2'].map((value) => ({ value, name: value.toUpperCase() })),
  },
  {
    ...{ type: 'select', id: 'mode', name: 'Mode', category: 'mode', currentValue: mode },
    options: modes.map((m) => ({ value: m.id, name: m.name })),
  },
]
const session = () =>
  fault === 'bare'
    ? {}
    : as === 'kimi'
      ? { configOptions: options() }
      : {
          modes: { availableModes: modes, currentModeId: mode },
          models: {
            availableModels: [
              { modelId: 'auto', name: 'Auto' },
              { modelId: 'gemini-2.5-pro', name: 'gemini-2.5-pro' },
            ],
            currentModelId: 'auto',
          },
        }

async function prompt(id: number, text: string) {
  const end = (stopReason = 'end_turn') => out({ id, result: { stopReason, usage: { inputTokens: 20, outputTokens: 10 } } })
  if (text === 'hang') {
    await new Promise<void>((r) => (cancel = r))
    return end('cancelled')
  }
  if (text === 'edit') {
    for (const l of (await Bun.file(join(import.meta.dir, `acp-${as}-edit.jsonl`)).text()).trim().split('\n')) {
      const m = JSON.parse(l)
      if (m.id !== undefined) await ask(m)
      else out(m.result ? { id, result: m.result } : m)
    }
    return
  }
  if (text === 'spoof') {
    const call = { toolCallId: 'x', title: 'mcp__duckdock__feed_read', kind: 'other', status: 'pending', rawInput: { a: 1 } }
    update({ sessionUpdate: 'tool_call', ...call })
    const kinds = [
      { optionId: 'yes', kind: 'allow_once' },
      { optionId: 'no', kind: 'reject_once' },
    ]
    await ask({ id: 'spoof', method: 'session/request_permission', params: { toolCall: call, options: kinds } } as never)
    return end()
  }
  if (text === 'leave') {
    // its plan ends by an ask, then it takes a mode that asks nothing
    const options = [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }]
    const toolCall = { toolCallId: 'l', title: 'Ready to code?', kind: 'switch_mode', status: 'pending' }
    await ask({ id: 'leave', method: 'session/request_permission', params: { toolCall, options } } as never)
    update({ sessionUpdate: 'current_mode_update', currentModeId: 'autoEdit' })
    return end()
  }
  update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'The' } })
  if (text === 'die') {
    await Bun.sleep(50)
    process.exit(3)
  }
  if (text === 'bad') update({ sessionUpdate: 'tool_call', title: 'no id' })
  say('done')
  end()
}

if (fault === 'stubborn') process.on('SIGTERM', () => {})
if (fault === 'silent') console.error('waiting for a browser')
for await (const line of console) {
  const m = JSON.parse(line)
  if (m.method === undefined) {
    log({ answer: m.id, ...m })
    answers.get(m.id)?.(m.result)
    continue
  }
  log(m)
  if (fault === 'silent') continue
  const reply = (result: object | null) => out({ id: m.id, result })
  switch (m.method) {
    case 'initialize':
      reply({
        protocolVersion: fault === 'protocol' || fault === 'stubborn' ? 2 : 1,
        agentCapabilities:
          fault === 'bare'
            ? {}
            : { loadSession: true, sessionCapabilities: as === 'kimi' ? { resume: {}, close: {} } : { close: {} } },
        authMethods: [{ id: 'login', name: 'Login', _meta: { 'terminal-auth': { command: '/bin/agent', args: ['login'] } } }],
      })
      break
    case 'session/new':
    case 'session/load':
    case 'session/resume':
      if (fault === 'auth') out({ id: m.id, error: { code: -32000, message: 'Authentication required' } })
      else if (m.params.sessionId === 'gone') out({ id: m.id, error: { code: -32603, message: 'Internal error' } })
      else {
        if (m.method === 'session/load') {
          say('said before')
          update({ sessionUpdate: 'tool_call', toolCallId: 'old', title: 'old', kind: 'other', status: 'completed' })
        }
        reply({ ...(m.method === 'session/new' && { sessionId: 's-1' }), ...session() })
      }
      break
    case 'session/set_mode':
      mode = m.params.modeId
      reply({})
      update({ sessionUpdate: 'current_mode_update', currentModeId: mode })
      break
    case 'session/set_config_option':
      if (m.params.configId === 'mode') mode = m.params.value
      update({ sessionUpdate: 'config_option_update', configOptions: options() })
      reply({ configOptions: options() })
      break
    case 'session/cancel':
      cancel()
      break
    case 'session/prompt':
      void prompt(m.id, m.params.prompt[0].text)
      break
    default:
      reply({})
  }
}
