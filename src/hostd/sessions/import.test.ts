import { afterEach, expect, test } from 'bun:test'
import { existsSync, realpathSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'

import { fake } from '../../adapters/fake.ts'
import { git } from '../../node/git.ts'
import { type Project, type Session, type SessionEvent, VERSION, type Workspace } from '../../protocol.ts'
import { handoffText } from '../../protocol/handoff.ts'
import {
  answered,
  chat,
  CL1,
  CL2,
  claudeTranscript,
  cleanup,
  client,
  repo,
  said,
  servers,
  start,
  temp,
  until,
  waitStatus,
  withClaudeDir,
} from '../hostd-harness.ts'
import { startServer } from '../server/server.ts'
import { titling } from './titles.ts'

afterEach(cleanup)

// An imported chat's events, less session/seq/ts. agents: host settings for the agents (a fake's binary and env).
async function imported(home: string, agent: string, id: string, o: { secret?: string; agents?: object } = {}) {
  return withClaudeDir(home, async () => {
    const c = await client((await start(await temp())).path)
    if (o.secret) await c.call('secret.set', { name: 'TOKEN', value: o.secret })
    if (o.agents) await c.call('settings.setHost', { patch: { agents: o.agents } })
    const s = await c.call<Session>('session.import', { agent, agentSessionId: id })
    const es = await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
    return { c, s, events: es.map(({ session: _, seq: __, ts: ___, ...e }) => e) }
  })
}

// A fake agent binary: the fixture script under bun; --version says a v2.
async function fakeBin(script: string) {
  const bin = join(await temp(), 'agent')
  writeFileSync(
    bin,
    `#!/bin/sh\n[ "$1" = --version ] && echo 2.0.32 && exit 0\nexec ${process.execPath} ${join(import.meta.dir, '../../adapters/fixtures', script)} "$@"\n`,
    { mode: 0o755 },
  )
  return bin
}

const SECRET = 'sk-imported-0123456789abcdef'

test("import lands in the project's folder workspace, creating both on demand", async () => {
  const dir = await repo()
  const fakeHome = await temp()
  for (const id of [CL1, CL2]) claudeTranscript(fakeHome, id, dir, [said('hi')])
  await withClaudeDir(fakeHome, async () => {
    const server = await start(await temp())
    const c = await client(server.path)
    // Concurrent: both race to create the folder workspace; the loser joins the winner's.
    const [a, b] = await Promise.all(
      [CL1, CL2].map((id) => c.call<Session>('session.import', { agent: 'claude', agentSessionId: id })),
    )
    expect(a!.workspace).toMatchObject({ mode: 'folder', dir: realpathSync(dir) })
    const [p] = await c.call<Project[]>('project.list')
    expect(p).toMatchObject({ path: realpathSync(dir), git: true, id: a!.workspace.projectId })
    expect(b!.workspace.id).toBe(a!.workspace.id)
    expect((await c.call<Workspace[]>('workspace.list')).length).toBe(1)
    await expect(
      c.call('session.import', { agent: 'claude', agentSessionId: 'c1a0de00-0000-4000-8000-00000000000f' }),
    ).rejects.toThrow('not found')
    c.close()
  })
})

test("workspace.history lists the dir's agent sessions no live chat holds; a removed chat's comes back into its workspace, an archived one is restored", async () => {
  const dir = realpathSync(await repo())
  const fakeHome = await temp()
  for (const id of [CL1, CL2])
    claudeTranscript(fakeHome, id, dir, [said(`hi ${id}`)], dir.replace(/[^a-zA-Z0-9]/g, '-')) // claude's folder for dir
  await withClaudeDir(fakeHome, async () => {
    const c = await client((await start(await temp())).path)
    await c.call('settings.setHost', { patch: { agents: { codex: { binary: '/nonexistent/codex' } } } }) // not asked of a real one
    const s = await c.call<Session>('session.import', { agent: 'claude', agentSessionId: CL1 })
    const ids = async () =>
      (await c.call<{ agentSessionId: string }[]>('workspace.history', { id: s.workspace.id, agent: 'claude' })).map(
        (x) => x.agentSessionId,
      )
    expect(await ids()).toEqual([CL2])
    await c.call('session.remove', { session: s.id })
    expect((await ids()).sort()).toEqual([CL1, CL2])
    const back = await c.call<Session>('session.import', {
      agent: 'claude',
      agentSessionId: CL1,
      workspace: s.workspace.id,
    })
    expect(back.workspace.id).toBe(s.workspace.id)
    expect(await ids()).toEqual([CL2])
    // an archived chat's stays listed; its import restores that chat, no second one
    await c.call('session.archive', { session: back.id })
    expect((await ids()).sort()).toEqual([CL1, CL2])
    const again = await c.call<Session>('session.import', {
      agent: 'claude',
      agentSessionId: CL1,
      workspace: s.workspace.id,
    })
    expect([again.id, again.archivedAt]).toEqual([back.id, undefined])
    expect(await ids()).toEqual([CL2])
    c.close()
  })
})

test('import: a claude session through the SDK: its chain (no rewound branch), its /rename title; secrets redacted', async () => {
  const dir = await repo()
  const home = await temp()
  claudeTranscript(home, CL1, dir, [
    { type: 'summary', summary: 'old' },
    { ...said('<local-command-caveat>meta</local-command-caveat>'), isMeta: true },
    said('list files'),
    answered({ type: 'thinking', thinking: 'use ls', signature: 'x' }),
    answered({ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'ls' } }),
    '{not json',
    {
      ...said([{ type: 'tool_result', tool_use_id: 'tu1', content: `README.md ${SECRET}`, is_error: false }]),
      toolUseResult: { stdout: 'README.md' },
    },
    { ...answered({ type: 'text', text: 'a subagent' }), isSidechain: true },
    answered({ type: 'text', text: 'One file.' }), // 8
    said('an idea later rewound'),
    answered({ type: 'text', text: 'rewound away' }),
    {
      ...said(
        '<command-name>/rename</command-name>\n<command-message>rename</command-message>\n<command-args>Стенд 1</command-args>',
      ),
      at: 8,
    },
    said('<local-command-stdout>Session renamed to: Стенд 1</local-command-stdout>'),
    { type: 'custom-title', customTitle: 'Стенд 1', sessionId: CL1 },
    '',
  ])
  const { c, s, events } = await imported(home, 'claude', CL1, { secret: SECRET })
  expect(s.title).toBe('Стенд 1') // claude's name for it, not its first message
  // and the clients hear it, not only the importer's reply
  expect(c.notes.findLast((n) => n.method === 'session' && n.params.id === s.id)?.params.title).toBe('Стенд 1')
  expect(events).toEqual([
    { type: 'user', text: 'list files' },
    { type: 'turn_start', turn: 1 },
    { type: 'thinking', text: 'use ls' },
    { type: 'tool_call', id: 'tu1', name: 'Bash', input: { command: 'ls' }, kind: 'shell' },
    { type: 'tool_result', id: 'tu1', output: expect.stringMatching(/^README\.md (?!.*sk-imported)/), isError: false },
    { type: 'assistant_text', text: 'One file.' },
    { type: 'turn_end', turn: 1, model: 'claude-opus-5-5' },
    { type: 'user', text: '/rename Стенд 1' },
    { type: 'turn_start', turn: 2 },
    { type: 'turn_end', turn: 2, model: 'claude-opus-5-5' },
  ])
  expect(JSON.stringify(events)).not.toContain(SECRET)
  const after = (await c.call<Session[]>('session.list')).find((x) => x.id === s.id)!
  expect(after).toMatchObject({ status: 'idle', agentSessionId: CL1 })
  // The next turn continues the numbering; a fork's context reads the imported turns as a native chat's.
  await c.call('session.send', { session: s.id, text: 'more' })
  await waitStatus(c, s.id, 'idle')
  expect(
    (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).find(
      (e) => e.type === 'turn_start' && e.turn === 3,
    ),
  ).toBeTruthy()
  const text = handoffText({
    agent: 'claude',
    events: await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 }),
    status: null,
  })
  const order = [
    'HUMAN: list files',
    '--- turn 1 ---',
    '[tool Bash] ls',
    '  -> ok: README.md',
    'PREVIOUS AGENT (claude): One file.',
    '--- turn 1 end ---',
    'HUMAN: /rename Стенд 1',
    'HUMAN: more',
  ]
  const at = order.map((x) => text.indexOf(x))
  expect(at.every((i) => i >= 0)).toBe(true)
  expect(at).toEqual([...at].sort((a, b) => a - b))
  expect(text).not.toContain('rewound')
  c.close()
})

test("import: a codex thread through the app-server's thread/read, named by its thread name", async () => {
  const dir = await repo()
  const home = await temp()
  const file = join(home, 'threads.json')
  const item = (o: object) => ({ id: `i${Math.random()}`, ...o })
  writeFileSync(
    file,
    JSON.stringify({
      '019f-cx': {
        id: '019f-cx',
        cwd: dir,
        name: 'Fix the tests',
        model: 'gpt-5.5-codex',
        turns: [
          {
            id: 't1',
            items: [
              item({
                type: 'userMessage',
                clientId: null,
                content: [{ type: 'text', text: 'run all the tests for the login flow', text_elements: [] }],
              }),
              item({ type: 'reasoning', summary: ['Run bun test.'], content: [] }),
              {
                id: 'c1',
                type: 'commandExecution',
                command: 'bun test',
                status: 'completed',
                exitCode: 1,
                aggregatedOutput: '1 fail',
              },
              {
                id: 'c2',
                type: 'fileChange',
                status: 'completed',
                changes: [{ path: 'a.ts', kind: { type: 'update', move_path: null }, diff: '@@ -1 +1 @@\n-a\n+b\n' }],
              },
              item({ type: 'agentMessage', text: 'Fixed.' }),
            ],
          },
        ],
      },
      '019f-unnamed': {
        id: '019f-unnamed',
        cwd: dir,
        name: null,
        model: null,
        turns: [
          {
            id: 't0',
            items: [
              item({
                type: 'userMessage',
                content: [{ type: 'text', text: '/review the changes in the login flow' }],
              }),
            ],
          },
          {
            id: 't1',
            items: [
              item({
                type: 'userMessage',
                clientId: null,
                content: [
                  { type: 'text', text: 'check the login redirect after the session expires', text_elements: [] },
                ],
              }),
            ],
          },
        ],
      },
      '019f-commands': {
        id: '019f-commands',
        cwd: dir,
        name: null,
        model: null,
        turns: [
          {
            id: 't0',
            items: [
              item({
                type: 'userMessage',
                content: [{ type: 'text', text: '/review the changes in the login flow' }],
              }),
            ],
          },
        ],
      },
    }),
  )
  const agents = { codex: { binary: await fakeBin('fake-codex.ts'), env: { FAKE_CODEX_THREADS: file } } }
  const title = titling.title
  let pending = Promise.withResolvers<{ title: string; branch: string }>()
  const messages: string[] = []
  titling.title = (o) => {
    messages.push(o.text)
    expect(o.binary).toBe(agents.codex.binary)
    return pending.promise
  }
  try {
    const { c, s, events } = await imported(home, 'codex', '019f-cx', { agents })
    expect(s.title).toBe('Fix the tests')
    expect(events).toEqual([
      { type: 'user', text: 'run all the tests for the login flow' },
      { type: 'turn_start', turn: 1 },
      { type: 'thinking', text: 'Run bun test.' },
      { type: 'tool_call', id: 'c1', name: 'Bash', input: { command: 'bun test' }, kind: 'shell' },
      { type: 'tool_result', id: 'c1', output: 'Exit code 1\n1 fail', isError: true },
      {
        type: 'tool_call',
        id: 'c2',
        name: 'Edit',
        input: { changes: [{ path: 'a.ts', kind: { type: 'update', move_path: null } }] },
        kind: 'edit',
        locations: [{ path: 'a.ts' }],
      },
      {
        type: 'tool_result',
        id: 'c2',
        output: 'a.ts',
        isError: false,
        diff: [{ path: 'a.ts', hunks: [{ oldStart: 1, newStart: 1, lines: ['-a', '+b'] }] }],
      },
      { type: 'assistant_text', text: 'Fixed.' },
      { type: 'turn_end', turn: 1, model: 'gpt-5.5-codex' },
    ])
    expect(messages).toEqual([])
    const target = await c.call<Workspace>('workspace.create', { project: s.workspace.projectId, mode: 'worktree' })
    const unnamed = await c.call<Session>('session.import', {
      workspace: target.id,
      agent: 'codex',
      agentSessionId: '019f-unnamed',
    })
    expect(unnamed.title).toBe('check the login redirect after the session expires')
    expect(messages).toEqual([unnamed.title])
    pending.resolve({ title: 'Check expired login redirect', branch: 'check-login-redirect' })
    await until(async () =>
      (await c.call<Session[]>('session.list')).some(
        (x) => x.id === unnamed.id && x.title === 'Check expired login redirect',
      ),
    )
    const workspaces = await c.call<Workspace[]>('workspace.list', { project: target.projectId })
    expect(workspaces.find((w) => w.id === target.id)).toMatchObject({ branch: target.branch })
    expect(workspaces.find((w) => w.id === target.id)?.label).toBe(target.label)

    pending = Promise.withResolvers()
    const commands = await c.call<Session>('session.import', { agent: 'codex', agentSessionId: '019f-commands' })
    expect(messages).toEqual([unnamed.title])
    const firstText = 'trace the login failure before adding another retry'
    await c.call('session.send', { session: commands.id, text: firstText })
    const commandTitle = async () => (await c.call<Session[]>('session.list')).find((x) => x.id === commands.id)?.title
    expect(await commandTitle()).toBe(firstText)
    expect(messages).toEqual([unnamed.title, firstText])
    pending.resolve({ title: 'Trace login failure', branch: 'trace-login-failure' })
    await until(async () => (await commandTitle()) === 'Trace login failure')
    await expect(c.call('session.import', { agent: 'codex', agentSessionId: '019f-none' })).rejects.toThrow(
      'codex session 019f-none not found',
    )
    c.close()
  } finally {
    titling.title = title
    pending.resolve({ title: '', branch: '' })
  }
})

test("import: an opencode session through its serve: the session's title, its messages page by page", async () => {
  const dir = await repo()
  const home = await temp()
  const file = join(home, 'sessions.json')
  const many = Array.from({ length: 250 }, (_, i) => ({
    id: `msg_${i}`,
    type: i % 2 ? 'assistant' : 'user',
    ...(i % 2 ? { content: [{ type: 'text', text: `a${i}` }] } : { text: `u${i}` }),
  }))
  writeFileSync(
    file,
    JSON.stringify({
      ses_oc: {
        info: { id: 'ses_oc', title: 'Greeting probe', location: { directory: dir } },
        messages: [
          ...many,
          { id: 'msg_s', type: 'synthetic', text: 'duckdock instructions' },
          { id: 'msg_u', type: 'user', text: 'say hi' },
          {
            id: 'msg_a',
            type: 'assistant',
            agent: 'build',
            model: { providerID: 'opencode', id: 'big-pickle' },
            content: [
              { type: 'reasoning', text: 'greet' },
              {
                type: 'tool',
                id: 'call_1',
                name: 'shell',
                state: {
                  status: 'completed',
                  input: { command: 'echo hi' },
                  content: [{ type: 'text', text: 'hi\n' }],
                  metadata: { exit: 0 },
                },
              },
              {
                type: 'tool',
                id: 'call_2',
                name: 'shell',
                state: { status: 'error', input: { command: 'false' }, error: { type: 'unknown', message: 'boom' } },
              },
              { type: 'text', text: 'hi' },
            ],
          },
          { id: 'msg_i', type: 'idle', outcome: 'succeeded' },
        ],
      },
    }),
  )
  const agents = { opencode: { binary: await fakeBin('fake-opencode.ts'), env: { FAKE_OPENCODE_SESSIONS: file } } }
  const { c, s, events } = await imported(home, 'opencode', 'ses_oc', { agents })
  expect(s.title).toBe('Greeting probe')
  expect(events.filter((e) => e.type === 'user').length).toBe(126) // all 250 + 3 messages: two pages and a bit
  expect(events.slice(-9)).toEqual([
    { type: 'user', text: 'say hi' },
    { type: 'turn_start', turn: 126 },
    { type: 'thinking', text: 'greet' },
    { type: 'tool_call', id: 'call_1', name: 'shell', input: { command: 'echo hi' } },
    { type: 'tool_result', id: 'call_1', output: 'hi\n', isError: false },
    { type: 'tool_call', id: 'call_2', name: 'shell', input: { command: 'false' } },
    { type: 'tool_result', id: 'call_2', output: 'boom', isError: true },
    { type: 'assistant_text', text: 'hi' },
    { type: 'turn_end', turn: 126, model: 'opencode/big-pickle' },
  ])
  await expect(c.call('session.import', { agent: 'opencode', agentSessionId: 'ses_none' })).rejects.toThrow(
    'opencode session ses_none not found',
  )
  c.close()
})

test('import: a session whose messages cannot be read still makes the chat, saying so', async () => {
  const dir = await repo()
  const home = await temp()
  claudeTranscript(home, CL2, dir, [
    { type: 'summary', summary: 'kept', cwd: dir, sessionId: CL2 },
    '{garbage',
    'more garbage',
  ])
  const { c, s, events } = await imported(home, 'claude', CL2)
  expect(s.title).toBe('kept')
  expect(events).toEqual([
    { type: 'error', message: expect.stringContaining("could not read the claude session's history") },
  ])
  c.close()
})

test('workspace.remove refuses chats created meanwhile; double removes share one run', async () => {
  const src = await repo()
  const server = await start(await temp())
  const c = await client(server.path)
  const s = await chat(c, src, 'worktree', { prompt: 'x' })
  await waitStatus(c, s.id, 'idle')
  const w = s.workspace
  const rm1 = c.call('workspace.remove', { id: w.id })
  const late = c.call('session.create', { workspace: w.id, agent: 'claude', permission: 'bypass' })
  const rm2 = c.call('workspace.remove', { id: w.id })
  await expect(late).rejects.toThrow(/being removed/)
  expect(await Promise.all([rm1, rm2])).toEqual([{}, {}])
  expect(await c.call('session.list')).toEqual([])
  expect(await c.call('workspace.list')).toEqual([])
  await Bun.sleep(20)
  expect(c.notes.filter((n) => n.method === 'workspaceRemoved').length).toBe(1)

  const w2 = await c.call<Workspace>('workspace.create', { project: w.projectId, mode: 'folder' })
  const t = await c.call<Session>('session.create', { workspace: w2.id, agent: 'claude', permission: 'bypass' })
  expect(
    await Promise.all([c.call('session.remove', { session: t.id }), c.call('session.remove', { session: t.id })]),
  ).toEqual([{}, {}])
  c.close()
})

test('workspace.create vs project.remove: never leaves an orphan workspace or worktree', async () => {
  const src = await repo()
  const home = await temp()
  const server = await start(home)
  const c = await client(server.path)
  // create starts first (awaits git), remove completes meanwhile: create rolls back.
  let p = await c.call<Project>('project.add', { path: src })
  const create = c.call('workspace.create', { project: p.id, mode: 'worktree', name: 'race' })
  await c.call('project.remove', { id: p.id })
  await expect(create).rejects.toThrow(/no project|being removed/)
  expect(await c.call('workspace.list')).toEqual([])
  expect(await git(src, ['branch', '--list', 'duckdock/*'])).toBe('')
  expect(await git(src, ['worktree', 'list'])).not.toContain(join(home, 'wt'))
  // remove (force, with a workspace) starts first: create is refused.
  p = await c.call<Project>('project.add', { path: src })
  await c.call('workspace.create', { project: p.id, mode: 'worktree' })
  const rm = c.call('project.remove', { id: p.id, force: true })
  await expect(c.call('workspace.create', { project: p.id, mode: 'folder' })).rejects.toThrow(/being removed/)
  await rm
  expect(await c.call('workspace.list')).toEqual([])
  c.close()
})

test('workspace.remove keeps an adopted branch; validates name/branch; missing dir is a clear error', async () => {
  const src = await repo()
  await git(src, ['branch', 'duckdock/x'])
  const gone = await temp()
  const server = await start(await temp())
  const c = await client(server.path)
  const p = await c.call<Project>('project.add', { path: src })
  const w = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree', name: 'x' })
  expect(w.branch).toBe('duckdock/x')
  await c.call('workspace.remove', { id: w.id })
  expect((await git(src, ['branch', '--list', 'duckdock/*'])).trim()).toBe('duckdock/x')

  for (const bad of [{ name: 5 }, { name: 'n'.repeat(101) }, { branch: 1 }]) {
    await expect(c.call('workspace.create', { project: p.id, mode: 'worktree', ...bad })).rejects.toThrow(
      /must be a string/,
    )
  }

  const q = await c.call<Project>('project.add', { path: gone })
  const f = await c.call<Workspace>('workspace.create', { project: q.id, mode: 'folder' })
  await rm(gone, { recursive: true, force: true })
  for (const [m, extra] of [
    ['workspace.read', { path: 'a' }],
    ['workspace.files', {}],
    ['workspace.status', {}],
    ['workspace.diff', {}],
  ] as const) {
    await expect(c.call(m, { id: f.id, ...extra })).rejects.toThrow(`workspace dir missing: ${f.dir}`)
  }
  c.close()
})

test('session.remove: send/reclaim/approve meanwhile are refused and leave no live adapter', async () => {
  const src = await repo()
  let alive = 0
  const counting: typeof fake = async (o) => {
    const a = await fake(o)
    alive++
    return { ...a, stop: async () => (alive--, a.stop()) }
  }
  const server = (await startServer(await temp(), () => counting))!
  servers.push(server)
  const c = await client(server.path)
  for (const late of ['session.send', 'session.reclaim', 'session.approve']) {
    const s = await chat(c, src, 'folder', { prompt: 'x' })
    await waitStatus(c, s.id, 'idle')
    expect(alive).toBe(1)
    // remove stops the adapter, then awaits git; the late call lands in that window.
    const rm = c.call('session.remove', { session: s.id })
    const res = c.call(late, { session: s.id, text: 'y', id: 't1', decision: 'allow' })
    await expect(res).rejects.toThrow(/being removed|no session|no pending approval/)
    expect(await rm).toEqual({})
    expect(alive).toBe(0)
    await c.call('workspace.remove', { id: s.workspace.id })
  }
  c.close()
})

test('host.info: pid and busy; host.shutdown refuses while busy unless force', async () => {
  const dir = await repo(),
    home = await temp()
  let shut = 0
  const server = (await startServer(
    home,
    () => fake,
    () => void shut++,
  ))!
  servers.push(server)
  const c = await client(server.path)
  expect(await c.call('host.info')).toMatchObject({
    machine: (await c.call<{ id: string }>('library.state')).id,
    version: VERSION,
    pid: process.pid,
    busy: { sessions: 0, scripts: 0 },
  })
  const s = await chat(c, dir, 'folder', { permission: 'ask' })
  await c.call('session.send', { session: s.id, text: '?' }) // a secret question: a restart would not keep it
  await waitStatus(c, s.id, 'needs-approval')
  writeFileSync(join(home, 'library.json'), '{') // broken by hand: the host still answers
  expect((await c.call('host.info')).busy).toEqual({ sessions: 1, scripts: 0 })
  await expect(c.call('host.shutdown')).rejects.toThrow(
    'hostd is busy: 1 chats working or with background tasks, 0 running scripts',
  )
  expect(await c.call('host.shutdown', { force: true })).toEqual({})
  await until(() => shut, 2000, 'the shutdown')
  expect(shut).toBe(1)
  expect(existsSync(server.path)).toBe(false)
})
