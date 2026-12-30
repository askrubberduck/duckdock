// One contract, every agent: each adapter (its `module`) on its fake CLI (fixtures/fake-*.ts) runs the same cases. A
// row per agent and case; an agent without the capability skips its row, and the table says why. A new agent (an ACP
// one on acp.ts too) gets a rig here and passes the same rows.
import { afterEach, expect, spyOn, test } from 'bun:test'
import { chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { traitsOf } from '../agents.ts'
import { cleanup, temp } from '../hostd/hostd-harness.ts'
import type { Adapter, AdapterEvent, AdapterStart, AgentId, AgentKind, ApprovalDecision } from '../protocol.ts'
import { until } from '../test-hostd.ts'
import { moduleOf } from './index.ts'

afterEach(cleanup)

type Log = any[]
type Turn = { text: string; env?: Record<string, string> }
interface Rig {
  logVar: string // the fake's env var for its log of what duckdock sent it
  spawned?: string // the fake that runs in place of Bun.spawn; else start's binary runs it
  start?: (dir: string) => Promise<Partial<AdapterStart>>
  env?: Record<string, string>
  prompted: (log: Log, text: string) => boolean // the fake got this turn's text
  starts: (log: Log) => number // agent processes started
  opens: boolean // says turn_started for a turn hostd prompted (optional: hostd opens that turn on its send)
  // ask: a turn that asks for a tool in an ask chat. verdict: the answers on the wire, as the agent words them.
  // runs: the fake runs or refuses the tool by the answer; else it replays its recording whatever the answer.
  ask: Turn & { verdicts: (log: Log) => string[]; allow: string; deny: string; runs: boolean }
  // a bypass chat narrowed to ask reached the agent; absent: the adapter alone answers its asks
  narrowed?: (log: Log) => boolean
  plan?: Turn & { offer: 'ask' | 'proposal' | 'none'; modes: (log: Log) => string[]; want: string[] }
  interrupted: (log: Log) => boolean // the interrupt reached the agent
  hangSend: string // what an interrupted turn's send settles as: 'took', or its rejection
  // a turn whose subagent ends, gets more work and ends again; null: the adapter ties no steps to a subagent, with why
  resub: Turn | null
  resumed: (log: Log, id: string) => boolean
  bad: Turn & { error: string | null } // null: the agent's reader drops the line unseen
  died: AdapterEvent[] // the events after the CLI's death mid-turn
  diedSend: string // what that turn's send settles as
}

const lines = async (f: string): Promise<Log> =>
  (await Bun.file(f).exists())
    ? (await Bun.file(f).text())
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l))
    : []

const sh = async (dir: string, name: string, body: string) => {
  await Bun.write(join(dir, name), `#!/bin/sh\n${body}\n`)
  chmodSync(join(dir, name), 0o755)
  return join(dir, name)
}

// An agent over ACP that duckdock knows nothing of, its fake in the shapes of a recorded one.
const overAcp = (as: 'gemini' | 'kimi', name: string, o: Pick<Rig, 'ask' | 'plan' | 'resumed'>): Rig => ({
  logVar: 'FAKE_ACP_LOG',
  spawned: 'fake-acp.ts',
  start: async () => ({ own: { name, command: [as, 'acp'] }, trusted: true }),
  env: { FAKE_ACP_AS: as },
  prompted: (log, text) => log.some((m) => m.method === 'session/prompt' && m.params.prompt[0]?.text === text),
  starts: (log) => log.filter((m) => m.method === 'initialize').length,
  opens: true,
  interrupted: (log) => log.some((m) => m.method === 'session/cancel'),
  hangSend: `${name}: the turn ended before ${name} took the text`,
  resub: null, // ACP ties no steps to a subagent
  bad: { text: 'bad', error: `${name}: ${name} session/update.update.toolCallId must be a string` },
  died: [
    { type: 'turn_started' },
    { type: 'delta', kind: 'thinking', id: '0:h', chunk: 'The' },
    { type: 'thinking', text: 'The' },
    { type: 'exit', message: `${name} exited with 3` },
  ],
  diedSend: 'took', // it thought: it took it
  ...o,
})
const verdicts = (log: Log) => log.filter((m) => m.answer).map((m) => m.result.outcome.optionId)

const RIGS: Record<AgentKind | 'acp:gemini' | 'acp:kimi', Rig> = {
  // its older modes and models; it takes a session back by session/load, which says the chat again
  'acp:gemini': overAcp('gemini', 'Gemini CLI', {
    ask: { text: 'edit', verdicts, allow: 'proceed_once', deny: 'cancel', runs: false },
    plan: {
      text: 'plan',
      offer: 'none',
      modes: (log) => log.filter((m) => m.method === 'session/set_mode').map((m) => m.params.modeId),
      want: ['plan', 'default'],
    },
    resumed: (log, id) => log.some((m) => m.method === 'session/load' && m.params.sessionId === id),
  }),
  // its modes and models as config options; it starts in a mode that asks nothing
  'acp:kimi': overAcp('kimi', 'Kimi Code', {
    ask: { text: 'edit', verdicts, allow: 'approve_once', deny: 'reject', runs: false },
    plan: {
      text: 'plan',
      offer: 'none',
      modes: (log) => log.filter((m) => m.method === 'session/set_config_option').map((m) => m.params.value),
      want: ['plan', 'default'],
    },
    resumed: (log, id) => log.some((m) => m.method === 'session/resume' && m.params.sessionId === id),
  }),
  claude: {
    logVar: 'FAKE_CLAUDE_LOG',
    start: async (dir) => ({
      binary: await sh(
        dir,
        'claude',
        `exec ${process.execPath} ${join(import.meta.dir, 'fixtures/fake-claude.ts')} "$@"`,
      ),
    }),
    env: { FAKE_CLAUDE_TURN: 'claude-clear.jsonl' }, // its first turn: one answer
    prompted: (log, text) => log.some((m) => m.type === 'user' && JSON.stringify(m.message.content).includes(text)),
    starts: (log) => log.filter((m) => m.argv).length,
    opens: true,
    ask: {
      text: 'ask',
      verdicts: (log) =>
        log
          .filter((m) => m.type === 'control_response' && m.response.request_id === 'toolu_ask')
          .map((m) => m.response.response.behavior),
      allow: 'allow',
      deny: 'deny',
      runs: true,
    },
    narrowed: (log) => log.some((m) => m.request?.subtype === 'set_permission_mode' && m.request.mode === 'default'),
    plan: {
      text: 'plan',
      offer: 'ask', // ExitPlanMode's approval
      modes: (log) =>
        log.flatMap((m) =>
          m.request?.subtype === 'set_permission_mode'
            ? [m.request.mode]
            : m.type === 'control_response'
              ? (m.response.response?.updatedPermissions ?? []).map((u: { mode: string }) => u.mode)
              : [],
        ),
      want: ['default', 'plan', 'bypassPermissions'], // a bypass chat steps through default into plan
    },
    interrupted: (log) => log.some((m) => m.request?.subtype === 'interrupt'),
    hangSend: 'took',
    resub: { text: 'go', env: { FAKE_CLAUDE_TURN: 'claude-resume.jsonl' } },
    resumed: (log, id) => log.some((m) => m.argv?.includes(`--resume=${id}`)),
    bad: { text: 'bad', error: null }, // the Agent SDK owns stdout and logs such a line to its debug file only: kept (the human, 2026-12-01)
    died: [{ type: 'exit', message: 'claude: Claude Code process exited with code 3' }],
    diedSend: 'took', // replayed: the CLI took it
  },
  codex: {
    logVar: 'FAKE_CODEX_LOG',
    spawned: 'fake-codex.ts',
    prompted: (log, text) => log.some((m) => m.method === 'turn/start' && m.params.input[0]?.text === text),
    starts: (log) => log.filter((m) => m.method === 'initialize').length,
    opens: true,
    ask: {
      text: 'one',
      env: { FAKE_CODEX_TURN: 'codex-never.jsonl' },
      verdicts: (log) => log.filter((m) => m.id === 'n1' && m.result).map((m) => m.result.decision),
      allow: 'accept',
      deny: 'decline',
      runs: false,
    },
    narrowed: (log) =>
      log.some(
        (m) =>
          m.method === 'turn/start'
          && m.params.approvalPolicy === 'untrusted'
          && m.params.sandboxPolicy.type === 'workspaceWrite'
          && m.params.sandboxPolicy.networkAccess, // as the human's config.toml has it
      ),
    plan: {
      text: 'make a plan',
      env: { FAKE_CODEX_TURN: 'codex-plan.jsonl' },
      offer: 'proposal',
      modes: (log) => log.filter((m) => m.method === 'turn/start').map((m) => m.params.collaborationMode.mode),
      want: ['plan', 'default'],
    },
    interrupted: (log) => log.some((m) => m.method === 'turn/interrupt'),
    hangSend: 'took',
    resub: { text: 'go', env: { FAKE_CODEX_TURN: 'codex-spawn.jsonl' } },
    resumed: (log, id) => log.some((m) => m.method === 'thread/resume' && m.params.threadId === id),
    bad: { text: 'bad', error: 'codex: JSON Parse error: Unexpected identifier "this"' },
    died: [{ type: 'turn_started' }, { type: 'exit', message: 'codex app-server exited' }],
    diedSend: 'took', // turn/start answered
  },
  opencode: {
    logVar: 'FAKE_OPENCODE_LOG',
    spawned: 'fake-opencode.ts',
    start: async (dir) => ({ binary: await sh(dir, 'opencode', 'echo "opencode v2.0.32"') }), // its version check
    prompted: (log, text) => log.some((r) => r.path.endsWith('/prompt') && r.body.text === text),
    starts: (log) => log.filter((r) => r.method === 'POST' && r.path === '/api/session').length,
    opens: false, // session.execution.started of a turn it prompted opens none
    ask: {
      text: 'hi', // an ask chat's session gets the recorded ask turn
      verdicts: (log) => log.filter((r) => r.path.includes('/permission/')).map((r) => r.body.decision),
      allow: 'once',
      deny: 'reject',
      runs: true,
    },
    narrowed: (log) => log.some((r) => r.method === 'PATCH' && r.body.permissions?.[0].effect === 'ask'),
    interrupted: (log) => log.some((r) => r.path.endsWith('/interrupt')),
    hangSend: 'took',
    resub: { text: 'resub' },
    resumed: (log, id) => log.some((r) => r.method === 'PATCH' && r.path === `/api/session/${id}`),
    bad: { text: 'bad', error: "opencode: JSON Parse error: Expected '}'" },
    // whichever of the serve's exit and its event stream's end the adapter sees first
    died: [{ type: 'exit', message: 'opencode serve exited' }],
    diedSend: 'took', // the prompt posted
  },
  antigravity: {
    logVar: 'FAKE_AGY_LOG',
    spawned: 'fake-agy.ts',
    prompted: (log, text) => log.some((m) => m.method === 'session/prompt' && m.params.prompt[0]?.text === text),
    starts: (log) => log.filter((m) => m.method === 'initialize').length,
    opens: true,
    ask: {
      text: 'edit', // antigravity-edit.jsonl: its two writes ask
      verdicts: (log) => log.filter((m) => m.answer).map((m) => m.result.outcome.optionId),
      allow: 'allow',
      deny: 'deny',
      runs: false,
    },
    plan: {
      text: 'plan',
      offer: 'proposal',
      modes: (log) => log.filter((m) => m.method === 'session/set_mode').map((m) => m.params.modeId),
      want: ['plan', 'default'],
    },
    interrupted: (log) => log.some((m) => m.method === 'session/cancel'),
    hangSend: 'antigravity: the turn ended before agy took the text',
    resub: null, // its subagents' steps do not reach the adapter
    resumed: (log, id) => log.some((m) => m.method === 'session/resume' && m.params.sessionId === id),
    bad: { text: 'bad', error: 'antigravity: agy session/update.update.toolCallId must be a string' },
    died: [{ type: 'turn_started' }, { type: 'exit', message: 'agy exited with 3' }],
    diedSend: 'took', // echoed: agy took it
  },
  grok: {
    logVar: 'FAKE_GROK_LOG',
    spawned: 'fake-grok.ts',
    prompted: (log, text) => log.some((m) => m.method === 'session/prompt' && m.params.prompt[0]?.text === text),
    starts: (log) => log.filter((m) => m.method === 'initialize').length,
    opens: true,
    ask: {
      text: 'rm',
      verdicts: (log) => log.filter((m) => m.answer === 'perm').map((m) => m.result.outcome.optionId),
      allow: 'allow-once',
      deny: 'reject-once',
      runs: true,
    },
    plan: {
      text: 'plan-only',
      offer: 'ask', // exit_plan_mode's approval
      modes: (log) =>
        log.flatMap((m) =>
          m.method === 'session/set_mode' ? [m.params.modeId] : m.answer === 'exit' ? [m.result.outcome] : [],
        ),
      want: ['plan', 'approved'], // the approval itself ends plan mode
    },
    interrupted: (log) => log.some((m) => m.method === 'session/cancel'),
    hangSend: 'grok: the turn ended before grok took the text',
    resub: null, // as antigravity
    resumed: (log, id) => log.some((m) => m.method === 'session/resume' && m.params.sessionId === id),
    bad: { text: 'bad', error: 'grok: grok session/update.update.toolCallId must be a string' },
    died: [
      { type: 'turn_started' },
      { type: 'delta', kind: 'thinking', id: '0:h', chunk: 'The' },
      { type: 'thinking', text: 'The' },
      { type: 'exit', message: 'grok exited with 3' },
    ],
    diedSend: 'took', // it thought: grok took it
  },
}

type Rigged = keyof typeof RIGS & AgentId
const AGENTS = Object.keys(RIGS) as Rigged[]

// A chat of agent on its fake: got, its events; log, what the fake got; turn, a send to its turn_complete.
async function chat(
  agent: Rigged,
  o: Partial<AdapterStart> & { answer?: ApprovalDecision; env?: Record<string, string> } = {},
) {
  const rig = RIGS[agent],
    dir = await temp(),
    logFile = join(dir, 'log')
  const spawn = Bun.spawn
  const spy = spyOn(Bun, 'spawn').mockImplementation(((argv: string[], so: any) =>
    argv[0] === 'sh' || !rig.spawned
      ? spawn(argv, so)
      : spawn([process.execPath, join(import.meta.dir, 'fixtures', rig.spawned), ...argv.slice(1)], so)) as any)
  const got: AdapterEvent[] = []
  const { answer, env, ...start } = o
  let a!: Adapter
  try {
    a = await (
      await moduleOf(agent)
    ).start({
      cwd: tmpdir(),
      permission: 'bypass',
      beforeTool: async () => {},
      ...(await rig.start?.(dir)),
      ...start,
      env: { ...rig.env, ...env, [rig.logVar]: logFile },
      emit: (e) => {
        got.push(e)
        if (e.type === 'approval_request' && answer) a.approve(e.id, answer)
      },
    })
  } catch (e) {
    spy.mockRestore()
    throw e
  }
  const log = () => lines(logFile)
  const ends = () => got.filter((e) => e.type === 'turn_complete').length
  // the events of one send, to its turn_complete
  const turn = async (text: string, exitPlan?: true) => {
    const from = got.length,
      n = ends()
    void Promise.resolve(a.send(text, undefined, exitPlan)).catch(() => {})
    await until(() => ends() > n, 10_000, `${agent}'s turn_complete`)
    return got.slice(from, got.findIndex((e, i) => i >= from && e.type === 'turn_complete') + 1)
  }
  const stop = async () => {
    await a.stop()
    spy.mockRestore()
  }
  return { a, got, log, turn, stop }
}

// what a send settles as: 'took', or its rejection's message
const settled = (p: void | Promise<void>) =>
  Promise.resolve(p).then(
    () => 'took',
    (e: Error) => e.message,
  )

const order = (es: AdapterEvent[], ...types: AdapterEvent['type'][]) =>
  types.map((t) => es.findIndex((e) => e.type === t))

// 1. A turn: turn_started (where the adapter says it), then the answer, then turn_complete; the chat knows the agent's
// session id after it. Catches: a mapper that drops or reorders the turn's frame, so the chat never leaves "working",
// shows no answer, or ends the turn before its answer.
test.each(AGENTS)('%s: a send is a turn: turn_started, the answer, turn_complete', async (agent) => {
  const c = await chat(agent)
  try {
    const es = await c.turn('hi')
    const [s = -1, t = -1, e = -1] = order(es, 'turn_started', 'assistant_text', 'turn_complete')
    expect(s >= 0).toBe(RIGS[agent].opens)
    expect(s).toBeLessThan(t)
    expect(t).toBeLessThan(e)
    expect(es.some((x) => x.type === 'error')).toBe(false)
    expect(c.a.agentSessionId).toBeTruthy()
  } finally {
    await c.stop()
  }
})

// 2. An ask chat's tool call is an approval_request; the answer reaches the agent in its own words, and the turn ends.
// Catches: an approval answered in a shape the agent ignores (the turn hangs on it), an allow sent as a deny or the
// reverse, an ask that a bypass-only path swallows.
for (const decision of ['allow', 'deny'] as const)
  test.each(AGENTS)(`%s: an ask chat's tool call waits for its approval: ${decision}`, async (agent) => {
    const { ask } = RIGS[agent]
    const c = await chat(agent, { permission: 'ask', answer: decision, env: ask.env })
    try {
      const es = await c.turn(ask.text)
      const i = es.findIndex((e) => e.type === 'approval_request')
      expect(i).toBeGreaterThanOrEqual(0)
      const verdicts = await until(async () => {
        const v = ask.verdicts(await c.log())
        return v.length ? v : null
      })
      expect(new Set(verdicts)).toEqual(new Set([ask[decision]]))
      // the call's result after its answer: run on allow, refused on deny (where the fake branches on it)
      if (ask.runs)
        expect(es.slice(i).find((e) => e.type === 'tool_result')).toMatchObject({ isError: decision === 'deny' })
    } finally {
      await c.stop()
    }
  })

// 2b. The human changes a started chat's permission. Catches: a chat shown as ask whose agent still runs unasked, and a
// chat widened to bypass that still waits for the human.
for (const permission of ['ask', 'bypass'] as const)
  test.each(AGENTS)(`%s: a started ${permission} chat takes the other permission`, async (agent) => {
    const { ask, narrowed } = RIGS[agent]
    const to = permission === 'ask' ? 'bypass' : 'ask'
    const c = await chat(agent, { permission, answer: 'deny', env: ask.env })
    try {
      await c.a.configure!({ permission: to })
      const es = await c.turn(ask.text)
      if (to === 'ask') {
        if (narrowed) expect(narrowed(await c.log())).toBe(true)
        // opencode's fake plays the ask turn only to a session made in ask
        if (agent !== 'opencode') expect(es.some((e) => e.type === 'approval_request')).toBe(true)
        return
      }
      expect(es.some((e) => e.type === 'approval_request')).toBe(false)
      const verdicts = await until(async () => {
        const v = ask.verdicts(await c.log())
        return v.length ? v : null
      })
      expect(new Set(verdicts)).toEqual(new Set([ask.allow]))
    } finally {
      await c.stop()
    }
  })

// 3. A plan chat tells the agent plan mode before its first turn; the plan is offered (an ExitPlanMode approval, or the
// turn's proposal); its acceptance tells the agent the work mode. Catches: a plan chat that edits (never in plan mode),
// an approved plan left in plan mode, a work turn sent before the mode switch.
for (const agent of AGENTS.filter((a) => traitsOf(a).plan))
  test(`${agent}: a plan chat plans, then works once its plan is accepted`, async () => {
    const plan = RIGS[agent].plan!
    const c = await chat(agent, { plan: true, env: plan.env })
    try {
      if (plan.offer === 'ask') {
        void c.a.send(plan.text)
        const ask = await until(() =>
          c.got.find(
            (e): e is Extract<AdapterEvent, { type: 'approval_request' }> =>
              e.type === 'approval_request' && e.tool === 'ExitPlanMode',
          ),
        )
        c.a.approve(ask.id, 'allow')
        await until(() => c.got.some((e) => e.type === 'turn_complete'))
      } else {
        const end = (await c.turn(plan.text)).at(-1)
        expect(end && 'proposal' in end).toBe(plan.offer === 'proposal')
        expect((await c.turn('go', true)).at(-1)).not.toHaveProperty('proposal')
      }
      expect(plan.modes(await c.log())).toEqual(plan.want)
    } finally {
      await c.stop()
    }
  })
// opencode: AGENT_TRAITS.opencode.plan is false, no plan mode to enter: no row.

// 4. An interrupt mid-turn ends the turn with turn_complete and no error, in the same agent process, which takes the next
// send. Catches: a turn the interrupt leaves "working" forever, an interrupt shown as a failure, an interrupt that
// kills the agent (its context gone), a send that rejects or resolves wrongly so a message is lost or sent twice.
test.each(AGENTS)('%s: an interrupt mid-turn ends the turn; the next send runs', async (agent) => {
  const rig = RIGS[agent]
  const c = await chat(agent)
  try {
    const hang = settled(c.a.send('hang'))
    await until(async () => rig.prompted(await c.log(), 'hang'))
    await c.a.interrupt()
    await until(() => c.got.some((e) => e.type === 'turn_complete'))
    expect(c.got.filter((e) => e.type === 'error')).toEqual([])
    expect(await hang).toBe(rig.hangSend)
    expect(rig.interrupted(await c.log())).toBe(true)
    expect(order(await c.turn('hi'), 'assistant_text')[0]).toBeGreaterThanOrEqual(0)
    expect(rig.starts(await c.log())).toBe(1)
  } finally {
    await c.stop()
  }
})

// 5. A restart resumes: a new adapter with resume = the first's agentSessionId asks the agent for that session.
// Catches: a restarted hostd that opens a fresh session, the chat's history gone from the agent.
test.each(AGENTS)('%s: a new adapter resumes the agent session of the one before', async (agent) => {
  const rig = RIGS[agent]
  const first = await chat(agent)
  let id: string
  try {
    await first.turn('hi')
    id = first.a.agentSessionId!
  } finally {
    await first.stop()
  }
  const next = await chat(agent, { resume: id })
  try {
    await next.turn('hi')
    expect(rig.resumed(await next.log(), id)).toBe(true)
    expect(next.a.agentSessionId).toBe(id)
  } finally {
    await next.stop()
  }
})

// 6. The CLI exits mid-turn: the chat hears it (the events of `died`), and nothing waits on it. An exit with no
// turn_complete is the contract: hostd sets error and keeps the turn open, which the factory reads as a provider
// outage (hostd/factory/providers.test.ts). Catches: a dead agent the chat shows as working forever, a crash of hostd on the
// closed pipe.
test.each(AGENTS)('%s: the CLI dying mid-turn is reported', async (agent) => {
  const rig = RIGS[agent]
  const c = await chat(agent)
  try {
    const die = settled(c.a.send('die'))
    await until(() => c.got.some((e) => e.type === 'exit' || e.type === 'turn_complete'))
    expect(c.got).toEqual(rig.died)
    expect(await die).toBe(rig.diedSend)
  } finally {
    await c.stop()
  }
})

// 7. A line not of the agent's protocol is an error in the chat; the stream goes on, and the turn ends. Catches: one
// malformed line that kills the reader, so the turn never ends, or that hostd swallows unseen.
test.each(AGENTS)('%s: a bad line from the CLI is an error; the turn goes on', async (agent) => {
  const { bad } = RIGS[agent]
  const c = await chat(agent, { env: bad.env })
  try {
    const es = await c.turn(bad.text)
    expect(es.filter((e) => e.type === 'error')).toEqual(
      bad.error === null ? [] : [{ type: 'error', message: bad.error }],
    )
    const [e = -1, t = -1] = order(es, 'error', 'assistant_text')
    expect(e).toBeLessThan(t) // the answer after the bad line still came
  } finally {
    await c.stop()
  }
})

// 8. A subagent that gets more work keeps the call that started it: its task, steps, progress and result name that one
// call in both rounds. Catches: claude's SendMessage resume, whose task named the SendMessage while its steps named the
// Agent call, so the subagent's pane was empty.
for (const agent of AGENTS.filter((a) => RIGS[a].resub))
  test(`${agent}: a subagent given more work stays under its first call`, async () => {
    const resub = RIGS[agent].resub!
    const c = await chat(agent, { env: resub.env })
    try {
      void c.a.send(resub.text)
      const tasks = () => c.got.flatMap((e, at) => (e.type === 'task' ? [{ ...e.task, at }] : []))
      const ends = await until(() => {
        const xs = tasks().filter((x) => x.status === 'completed')
        // claude reports an end twice (task_updated, task_notification): a round ends where the next one starts
        const again = tasks().find((x) => x.status === 'running' && x.at > (xs[0]?.at ?? Infinity))
        const last = again && xs.find((x) => x.at > again.at)
        return last && { again: again.at, last: last.at }
      })
      const [first] = tasks()
      const call = first!.tool!
      expect(c.got).toContainEqual(expect.objectContaining({ type: 'tool_call', id: call }))
      expect(new Set(tasks().map((x) => `${x.id} ${x.tool}`))).toEqual(new Set([`${first!.id} ${call}`]))
      const under = (es: AdapterEvent[]) => es.flatMap((e) => ('parent' in e && e.parent ? [e.parent] : []))
      expect(new Set(under(c.got))).toEqual(new Set([call]))
      expect(under(c.got.slice(ends.again, ends.last)).length).toBeGreaterThan(0) // the second round's steps
    } finally {
      await c.stop()
    }
  })
