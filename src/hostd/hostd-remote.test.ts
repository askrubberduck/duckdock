import { Database } from 'bun:sqlite'
import { afterEach, expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { fakeSends } from '../adapters/fake.ts'
import type { Session, SessionEvent } from '../protocol.ts'
import { chat, cleanup, client, manual, PNG, repo, servers, start, temp, until, waitStatus } from './hostd-harness.ts'
import { keychainService, remoteDeps } from './remote.ts'

afterEach(cleanup)

// Remote Control through a fake bridge and a fake login: what hostd hands claude.ai, and what comes back.
function fakeBridge(token: () => string | null = () => 'fake-oauth') {
  const b = {
    tokens: 0,
    creates: [] as { title: string; cwd?: string }[],
    attaches: [] as { sessionId: string; initialSequenceNum?: number; epoch?: number }[],
    out: [] as any[], // writes, control requests, results, states and cancels, in order
    closed: 0,
    seq: 0,
    reconnects: [] as unknown[],
    opts: undefined as any, // the last attach's callbacks
    create: (): any => 'cse_fake1',
    mint: (): any => ({
      worker_jwt: 'jwt',
      api_base_url: 'https://fake',
      expires_in: 14400,
      worker_epoch: b.attaches.length + 1,
    }),
  }
  remoteDeps.token = async () => (b.tokens++, token())
  remoteDeps.bridge = async () =>
    ({
      createCodeSession: async (
        _base: string,
        _t: string,
        title: string,
        _ms: number,
        _tags?: string[],
        _git?: unknown,
        cwd?: string,
      ) => (b.creates.push({ title, cwd }), b.create()),
      fetchRemoteCredentials: async () => b.mint(),
      attachBridgeSession: async (o: any) => {
        b.attaches.push({ sessionId: o.sessionId, initialSequenceNum: o.initialSequenceNum, epoch: o.epoch })
        b.opts = o
        return {
          sessionId: o.sessionId,
          getSequenceNum: () => b.seq,
          getEpoch: () => o.epoch,
          isConnected: () => true,
          write: (m: any) => b.out.push({ write: m }),
          sendResult: () => b.out.push({ result: true }),
          sendControlRequest: (r: any) => b.out.push({ ask: r }),
          sendControlResponse: () => {},
          sendControlCancelRequest: (id: string) => b.out.push({ cancel: id }),
          reconnectTransport: async (r: unknown) => void b.reconnects.push(r),
          reportState: (s: string) => b.out.push({ state: s }),
          reportMetadata: () => {},
          reportDelivery: () => {},
          flush: async () => {},
          close: () => void b.closed++,
        }
      },
    }) as never
  return b
}

// The messages written, one line each.
const texts = (b: ReturnType<typeof fakeBridge>) =>
  b.out.flatMap((o) => {
    if (!o.write) return []
    const w = o.write,
      c = w.message.content,
      x = typeof c === 'string' ? { type: 'text', text: c } : c[0]
    const sub = w.parent_tool_use_id ? `[${w.parent_tool_use_id}] ` : ''
    return [
      sub
        + (x.type === 'text'
          ? `${w.type}: ${x.text}`
          : x.type === 'tool_use'
            ? `tool_use ${x.name} ${JSON.stringify(x.input)}`
            : x.type === 'tool_result'
              ? `tool_result${x.is_error ? ' error' : ''}: ${x.content}`
              : x.type === 'thinking'
                ? `thinking: ${x.thinking}`
                : x.type),
    ]
  })

const realDeps = { ...remoteDeps }

afterEach(() => void Object.assign(remoteDeps, realDeps))

test('remote: on mirrors redacted events; a message, an approval answer and an interrupt from claude.ai act on the chat; off closes', async () => {
  const b = fakeBridge()
  const c = await client((await start(await temp())).path)
  await c.call('secret.set', { name: 'API_KEY', value: 'sk-remote-5ecret' })
  const s = await chat(c, await temp(), 'folder', { permission: 'ask' })
  const on = await c.call<Session>('session.remote', { session: s.id, on: true })
  expect(on.remote).toBe('https://claude.ai/code/cse_fake1')
  expect(b.creates).toEqual([{ title: s.title, cwd: s.workspace.dir }])
  expect(b.attaches).toEqual([{ sessionId: 'cse_fake1', initialSequenceNum: undefined, epoch: 1 }])
  expect(b.tokens).toBe(1) // the login read once: kept for the credentials (a read spawns `security`)

  // Typed here: mirrored, the secret redacted; the approval goes out as a prompt and is answered there.
  await c.call('session.send', { session: s.id, text: 'use sk-remote-5ecret' })
  await until(() => b.out.some((o) => o.ask))
  expect(JSON.stringify(b.out)).not.toContain('sk-remote-5ecret')
  expect(texts(b)).toEqual([
    'user: use ${secret:API_KEY}',
    'assistant: echo: use ${secret:API_KEY}',
    'tool_use write {"file":"fake.txt","text":"use ${secret:API_KEY}"}',
  ])
  const ask = b.out.find((o) => o.ask).ask
  expect(ask).toMatchObject({
    type: 'control_request',
    request: {
      subtype: 'can_use_tool',
      tool_name: 'write',
      input: { file: 'fake.txt', text: 'use ${secret:API_KEY}' },
    },
  })
  expect(b.out.findLast((o) => o.state)).toEqual({ state: 'requires_action' })
  b.opts.onPermissionResponse({
    type: 'control_response',
    response: { subtype: 'success', request_id: ask.request_id, response: { behavior: 'allow' } },
  })
  await waitStatus(c, s.id, 'idle')
  await until(() => b.out.some((o) => o.result))
  expect(b.out.some((o) => o.cancel)).toBe(false) // answered there: nothing to dismiss
  expect(
    (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).find(
      (e) => e.type === 'approval_resolved',
    ),
  ).toMatchObject({ id: ask.request_id, decision: 'allow' })

  // Typed on claude.ai: a turn of the chat, its user event not echoed back; then interrupted from there.
  b.out.length = 0
  fakeSends.length = 0
  await b.opts.onInboundMessage({
    type: 'user',
    message: { role: 'user', content: 'from the web' },
    client_platform: 'web_claude_ai',
  })
  expect(fakeSends.map((x) => x.text)).toEqual(['from the web'])
  expect(
    (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).findLast((e) => e.type === 'user'),
  ).toMatchObject({ text: 'from the web' })
  await until(() => b.out.some((o) => o.ask))
  expect(texts(b)).toEqual([
    'assistant: echo: from the web',
    'tool_use write {"file":"fake.txt","text":"from the web"}',
  ])
  b.opts.onInterrupt()
  await waitStatus(c, s.id, 'idle')

  const off = await c.call<Session>('session.remote', { session: s.id, on: false })
  expect(off.remote).toBeUndefined()
  expect(b.closed).toBe(1)
  const n = b.out.length
  await c.call('session.send', { session: s.id, text: 'not mirrored' })
  await waitStatus(c, s.id, 'needs-approval')
  expect(b.out.length).toBe(n)
})

test("remote: Claude chats alone: another agent's is refused, a switch to one ends the mirror, a row of an older hostd goes at the start", async () => {
  const b = fakeBridge()
  const home = await temp()
  let server = await start(home)
  let c = await client(server.path)
  const s = await chat(c, await temp(), 'folder')
  await c.call('session.send', { session: s.id, text: 'hi' })
  await waitStatus(c, s.id, 'idle')
  const { lastSeq } = (await c.call<Session[]>('session.list')).find((x) => x.id === s.id)!
  const f = await c.call<Session>('session.fork', { session: s.id, seq: lastSeq })
  await c.call('session.remote', { session: f.id, on: true })
  const now = await c.call<Session>('session.configure', { session: f.id, agent: 'codex' })
  expect([now.agent, now.remote, b.closed]).toEqual(['codex', undefined, 1])
  // switched while claude.ai still makes the session: nothing attaches
  await c.call('session.configure', { session: f.id, agent: 'claude' })
  const made = Promise.withResolvers<string>()
  b.create = () => made.promise
  const on = c.call<Session>('session.remote', { session: f.id, on: true })
  await until(() => b.creates.length === 2)
  await c.call('session.configure', { session: f.id, agent: 'codex' })
  made.resolve('cse_late')
  expect((await on).remote).toBeUndefined()
  await expect(c.call('session.remote', { session: f.id, on: true })).rejects.toThrow('only a Claude chat can use it')
  expect([b.creates.length, b.attaches.length]).toEqual([2, 1])

  await server.stop()
  servers.splice(servers.indexOf(server), 1)
  const db = new Database(join(home, 'state.db'))
  db.query('UPDATE sessions SET remote = ? WHERE id = ?').run(JSON.stringify({ id: 'cse_old', seq: 3 }), f.id)
  db.close()
  server = await start(home)
  c = await client(server.path)
  expect((await c.call<Session[]>('session.list')).find((x) => x.id === f.id)!.remote).toBeUndefined()
  expect(b.attaches.length).toBe(1)
  const es = await c.call<SessionEvent[]>('session.events', { session: f.id, since: 0 })
  expect(es.filter((e) => e.type === 'error').length).toBe(3) // said at each switch and at the start
})

test('remote: a hostd restart attaches again from the saved sequence number', async () => {
  const b = fakeBridge()
  const home = await temp()
  let server = await start(home)
  let c = await client(server.path)
  const s = await chat(c, await temp(), 'folder')
  await c.call('session.remote', { session: s.id, on: true })
  b.seq = 42
  await server.stop()
  servers.splice(servers.indexOf(server), 1)
  server = await start(home)
  c = await client(server.path)
  await until(() => b.attaches.length === 2)
  expect(b.attaches[1]).toEqual({ sessionId: 'cse_fake1', initialSequenceNum: 42, epoch: 2 })
  expect(b.creates.length).toBe(1)
  expect((await c.call<Session[]>('session.list'))[0]!.remote).toBe('https://claude.ai/code/cse_fake1')
  await c.call('session.send', { session: s.id, text: 'after restart' })
  await until(() => texts(b).includes('assistant: echo: after restart'))
})

// The credentials file watched is the configured claude home's (CLAUDE_CONFIG_DIR in the host's env), not ~/.claude.
test("remote: a login written to the configured claude home's credentials is read again", async () => {
  const b = fakeBridge(),
    homes: string[] = []
  remoteDeps.token = async (home: string, service: string) => (
    b.tokens++,
    homes.push(`${home} ${service}`),
    'fake-oauth'
  )
  const dir = await temp()
  writeFileSync(join(dir, '.credentials.json'), '{"a":1}')
  const c = await client((await start(await temp())).path)
  await c.call('settings.setHost', { patch: { env: { CLAUDE_CONFIG_DIR: dir } } })
  const s = await chat(c, await temp(), 'folder')
  await c.call('session.remote', { session: s.id, on: true })
  await c.call('session.remote', { session: s.id, on: false })
  writeFileSync(join(dir, '.credentials.json'), '{"account":"another"}')
  await c.call('session.remote', { session: s.id, on: true })
  expect([b.tokens, [...new Set(homes)]]).toEqual([2, [`${dir} ${keychainService({ CLAUDE_CONFIG_DIR: dir }, dir)}`]]) // the dir's keychain item
})

test('remote: a rejected login is read again once, then said in the chat and Remote stays off; no login at all likewise', async () => {
  const b = fakeBridge()
  b.create = () => ({ terminal: false, reason: 'oauth_rejected' })
  const c = await client((await start(await temp())).path)
  const s = await chat(c, await temp(), 'folder')
  const r = await c.call<Session>('session.remote', { session: s.id, on: true })
  expect(r.remote).toBeUndefined()
  expect(b.tokens).toBe(2)
  expect(b.attaches).toEqual([])
  const err = (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).findLast(
    (e) => e.type === 'error',
  )
  expect(err).toMatchObject({ message: expect.stringContaining('Remote Control: log in to claude.ai on') })

  // A worker token claude.ai refuses for good (attach at a restart, a renewal) turns Remote off the same way.
  b.create = () => 'cse_fake2'
  b.mint = () => ({ terminal: true, reason: 'session_stale_relogin' })
  expect((await c.call<Session>('session.remote', { session: s.id, on: true })).remote).toBeUndefined()
  expect(
    (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).findLast((e) => e.type === 'error'),
  ).toMatchObject({ message: expect.stringContaining('session_stale_relogin') })

  fakeBridge(() => null)
  expect((await c.call<Session>('session.remote', { session: s.id, on: true })).remote).toBeUndefined()
})

test("remote: what claude.ai or the SDK say on failure never reaches the chat; only duckdock's own words do", async () => {
  const b = fakeBridge(() => 'fake-oauth-T0KEN-value')
  const c = await client((await start(await temp())).path)
  const s = await chat(c, await temp(), 'folder')
  const errors = async () =>
    (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).filter((e) => e.type === 'error')
  b.create = () => {
    throw new Error('fetch failed: Authorization: Bearer fake-oauth-T0KEN-value')
  }
  expect((await c.call<Session>('session.remote', { session: s.id, on: true })).remote).toBeUndefined()
  b.create = () => ({
    terminal: true,
    reason: 'request_rejected',
    status: 400,
    detail: 'bad bearer fake-oauth-T0KEN-value',
  })
  expect((await c.call<Session>('session.remote', { session: s.id, on: true })).remote).toBeUndefined()
  const es = await errors()
  expect(es.length).toBe(2)
  expect(JSON.stringify(es)).not.toContain('T0KEN')
  expect(es[1]).toMatchObject({ message: expect.stringContaining('request_rejected') })
})

test("remote: the session's title and dir go to claude.ai redacted with today's secrets", async () => {
  const b = fakeBridge()
  const c = await client((await start(await temp())).path)
  const s = await chat(c, await temp(), 'folder')
  await c.call('session.rename', { session: s.id, title: 'deploy with hunter2hunter2' })
  await c.call('secret.set', { name: 'PW', value: 'hunter2hunter2' })
  await c.call('session.remote', { session: s.id, on: true })
  expect(b.creates).toEqual([{ title: 'deploy with ${secret:PW}', cwd: s.workspace.dir }])
})

test('remote: an enable still creating its claude.ai session attaches nothing once hostd stops or the chat is removed', async () => {
  for (const end of ['stop', 'remove'] as const) {
    const b = fakeBridge()
    const created = Promise.withResolvers<string>()
    b.create = () => created.promise
    const server = await start(await temp())
    const c = await client(server.path)
    const s = await chat(c, await temp(), 'folder')
    const on = c.call('session.remote', { session: s.id, on: true }).catch(() => null)
    await until(() => b.creates.length === 1)
    if (end === 'stop') await server.stop()
    else await c.call('session.remove', { session: s.id })
    created.resolve('cse_late')
    if (end === 'remove') await on
    await Bun.sleep(50)
    expect([end, b.attaches.length]).toEqual([end, 0])
  }
})

test("remote: archiving a chat's workspace turns its Remote off; a restart attaches nothing", async () => {
  const b = fakeBridge()
  const home = await temp()
  let server = await start(home)
  let c = await client(server.path)
  const s = await chat(c, await repo(), 'worktree')
  await c.call('session.remote', { session: s.id, on: true })
  await c.call('workspace.archive', { id: s.workspace.id })
  expect(b.closed).toBe(1)
  expect((await c.call<Session[]>('session.list'))[0]!.remote).toBeUndefined()
  await server.stop()
  servers.splice(servers.indexOf(server), 1)
  server = await start(home)
  c = await client(server.path)
  await Bun.sleep(50)
  expect(b.attaches.length).toBe(1)
})

test('remote: off wins over an on still creating its claude.ai session', async () => {
  const b = fakeBridge()
  const created = Promise.withResolvers<string>()
  b.create = () => created.promise
  const c = await client((await start(await temp())).path)
  const s = await chat(c, await temp(), 'folder')
  const on = c.call<Session>('session.remote', { session: s.id, on: true })
  await until(() => b.creates.length === 1)
  expect((await c.call<Session>('session.remote', { session: s.id, on: false })).remote).toBeUndefined()
  created.resolve('cse_late')
  expect((await on).remote).toBeUndefined()
  expect(b.attaches.length).toBe(0)
})

test('remote: the worker token is renewed before it ends; a closed bridge attaches again, and a quick second close turns Remote off unmirrored', async () => {
  const b = fakeBridge()
  const reconnects = b.reconnects
  remoteDeps.renewIn = () => 20
  const c = await client((await start(await temp())).path)
  const s = await chat(c, await temp(), 'folder')
  await c.call('session.remote', { session: s.id, on: true })
  await until(() => reconnects.length >= 1)
  expect(reconnects[0]).toEqual({ ingressToken: 'jwt', apiBaseUrl: 'https://fake', epoch: 2 }) // minted again
  remoteDeps.renewIn = () => 3_600_000

  // A token the server stopped taking (4094) right after attaching: attached again with fresh credentials.
  const before = b.attaches.length
  b.opts.onClose(4094)
  await until(() => b.attaches.length === before + 1)
  expect((await c.call<Session[]>('session.list'))[0]!.remote).toBe('https://claude.ai/code/cse_fake1')
  // That re-attach closing at once too: off, and its error line is not sent to claude.ai.
  const n = b.out.length
  b.opts.onClose(4094)
  await until(async () => (await c.call<Session[]>('session.list'))[0]!.remote === undefined)
  const es = await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  expect(es.findLast((e) => e.type === 'error')).toMatchObject({
    message: 'Remote Control: the claude.ai connection closed (4094)',
  })
  expect(b.out.slice(n).some((o) => o.write)).toBe(false)
})

test('remote: the whole chat goes out, its history first: thinking, tool calls with their output, subagent steps, shell runs', async () => {
  const b = fakeBridge()
  const m = manual()
  const c = await client((await start(await temp(), m.factory)).path)
  const s = await chat(c, await temp(), 'folder')
  await c.call('session.send', { session: s.id, text: 'first, with pw-0f-the-history' })
  m.emit({ type: 'assistant_text', text: 'hi' })
  m.emit({ type: 'turn_complete' })
  await waitStatus(c, s.id, 'idle')
  await c.call('secret.set', { name: 'OLD_PW', value: 'pw-0f-the-history' }) // stored before it was a secret
  await c.call('session.remote', { session: s.id, on: true })
  expect(texts(b)).toEqual(['user: first, with ${secret:OLD_PW}', 'assistant: hi']) // turned on mid-chat: the history went first
  expect(JSON.stringify(b.out)).not.toContain('pw-0f-the-history')

  b.out.length = 0
  await c.call('session.send', { session: s.id, text: 'second' })
  m.emit({ type: 'thinking', text: 'pondering' })
  m.emit({ type: 'tool_call', id: 'a1', name: 'Agent', input: { prompt: 'look' } })
  m.emit({ type: 'tool_call', id: 'g1', name: 'Grep', input: { pattern: 'x' }, parent: 'a1' })
  m.emit({ type: 'tool_result', id: 'g1', output: 'found x', isError: false, parent: 'a1' })
  m.emit({ type: 'tool_result', id: 'a1', output: 'done', isError: false })
  m.emit({ type: 'turn_complete' })
  await waitStatus(c, s.id, 'idle')
  await c.call('session.shell', { session: s.id, command: 'echo out; exit 3' })
  await until(() => texts(b).some((t) => t.startsWith('tool_result error')))
  expect(texts(b)).toEqual([
    'user: second',
    'thinking: pondering',
    'tool_use Agent {"prompt":"look"}',
    '[a1] tool_use Grep {"pattern":"x"}',
    '[a1] tool_result: found x',
    'tool_result: done',
    'tool_use Bash {"command":"echo out; exit 3"}',
    'tool_result error: out\n\n[exit 3]',
  ])
})

test("remote: from claude.ai, images go with a message; always where the agent offers it; a model and a title as a client's; no permission mode", async () => {
  const b = fakeBridge()
  const m = manual()
  const c = await client((await start(await temp(), m.factory)).path)
  const s = await chat(c, await temp(), 'folder', { permission: 'ask' })
  await c.call('session.remote', { session: s.id, on: true })
  await b.opts.onInboundMessage({
    type: 'user',
    message: {
      role: 'user',
      content: [
        { type: 'text', text: 'see this' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } },
      ],
    },
  })
  const user = (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).find(
    (e) => e.type === 'user',
  )
  expect(user).toMatchObject({ text: 'see this', images: [{ mime: 'image/png' }] })

  const ask = (id: string, always?: string) =>
    m.emit({ type: 'approval_request', id, tool: 'Bash', input: { command: 'npm test' }, ...(always && { always }) })
  const answer = (id: string) =>
    b.opts.onPermissionResponse({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: id,
        response: {
          behavior: 'allow',
          updatedPermissions: [
            { type: 'addRules', rules: [{ toolName: 'Bash' }], behavior: 'allow', destination: 'session' },
          ],
        },
      },
    })
  ask('q1', 'Bash commands starting with npm test')
  ask('q2')
  await until(() => b.out.filter((o) => o.ask).length === 2)
  const [q1, q2] = b.out.filter((o) => o.ask).map((o) => o.ask.request)
  expect(q1.permission_suggestions).toHaveLength(1)
  expect(q2).toMatchObject({ suppress_always_allow_rule: true })
  answer('q1')
  answer('q2')
  await until(() => m.seen.approved.length === 2)
  expect(m.seen.approved).toEqual([
    ['q1', 'always'],
    ['q2', 'allow'],
  ])

  expect(await b.opts.onSetModel('fake-big')).toEqual({ ok: true })
  expect(b.opts.onRenameSession('named on the web')).toEqual({ ok: true })
  expect(b.opts.onSetPermissionMode('plan')).toMatchObject({ ok: false })
  expect((await c.call<Session[]>('session.list'))[0]).toMatchObject({ model: 'fake-big', title: 'named on the web' })
})

test('remote: on during an approval asks it there too, its always kept; a resolved one is not asked again', async () => {
  const b = fakeBridge()
  const m = manual()
  const c = await client((await start(await temp(), m.factory)).path)
  const s = await chat(c, await temp(), 'folder', { permission: 'ask' })
  await c.call('session.send', { session: s.id, text: 'go' })
  m.emit({ type: 'approval_request', id: 'q0', tool: 'Bash', input: { command: 'ls' } })
  await waitStatus(c, s.id, 'needs-approval')
  await c.call('session.approve', { session: s.id, id: 'q0', decision: 'allow' })
  m.emit({
    type: 'approval_request',
    id: 'q1',
    tool: 'Bash',
    input: { command: 'npm test' },
    always: 'Bash commands starting with npm test',
  })
  await waitStatus(c, s.id, 'needs-approval')
  await c.call('session.remote', { session: s.id, on: true })
  const asks = b.out.filter((o) => o.ask).map((o) => o.ask.request)
  expect(asks).toMatchObject([
    { tool_use_id: 'q1', input: { command: 'npm test' }, permission_suggestions: [{ type: 'addRules' }] },
  ])
  expect(b.out.findLast((o) => o.state)).toEqual({ state: 'requires_action' })
  b.opts.onPermissionResponse({
    type: 'control_response',
    response: {
      subtype: 'success',
      request_id: 'q1',
      response: {
        behavior: 'allow',
        updatedPermissions: [
          { type: 'addRules', rules: [{ toolName: 'Bash' }], behavior: 'allow', destination: 'session' },
        ],
      },
    },
  })
  await until(() => m.seen.approved.length === 2)
  expect(m.seen.approved).toEqual([
    ['q0', 'allow'],
    ['q1', 'always'],
  ])
})

test("remote: a start's re-attach failing late, after off and a new on, leaves the new one alone", async () => {
  const b = fakeBridge()
  const home = await temp()
  let server = await start(home)
  let c = await client(server.path)
  const s = await chat(c, await temp(), 'folder')
  await c.call('session.remote', { session: s.id, on: true })
  await server.stop()
  servers.splice(servers.indexOf(server), 1)
  const blocked = Promise.withResolvers<never>()
  const mint = b.mint
  b.mint = () => blocked.promise
  server = await start(home) // its re-attach waits in the mint
  c = await client(server.path)
  await c.call('session.remote', { session: s.id, on: false })
  b.mint = mint
  b.create = () => 'cse_new'
  expect((await c.call<Session>('session.remote', { session: s.id, on: true })).remote).toBe(
    'https://claude.ai/code/cse_new',
  )
  const closed = b.closed
  blocked.reject(new Error('late'))
  await Bun.sleep(50)
  expect(b.closed).toBe(closed)
  expect((await c.call<Session[]>('session.list'))[0]!.remote).toBe('https://claude.ai/code/cse_new')
  expect(
    (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).filter((e) => e.type === 'error'),
  ).toEqual([])
})

test('remote: a malformed frame from claude.ai is said in the chat; hostd stays up', async () => {
  const b = fakeBridge()
  const c = await client((await start(await temp())).path)
  const s = await chat(c, await temp(), 'folder')
  await c.call('session.remote', { session: s.id, on: true })
  await b.opts.onInboundMessage({ type: 'user', message: { role: 'user' } })
  await b.opts.onInboundMessage({ type: 'user', message: { role: 'user', content: 5 } })
  await b.opts.onInboundMessage({ type: 'user' })
  b.opts.onPermissionResponse({ type: 'control_response' })
  const es = await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  expect(es.filter((e) => e.type === 'error').map((e) => (e as { message: string }).message)).toEqual(
    Array(3).fill('Remote Control: a message from claude.ai could not be read'),
  )
  expect((await c.call<Session[]>('session.list'))[0]!.remote).toBe('https://claude.ai/code/cse_fake1')
})

test('remote: a start that cannot reach claude.ai keeps Remote on and says so once; the next start attaches', async () => {
  const b = fakeBridge()
  const home = await temp()
  let server = await start(home)
  let c = await client(server.path)
  const s = await chat(c, await temp(), 'folder')
  await c.call('session.remote', { session: s.id, on: true })
  const restart = async () => {
    await server.stop()
    servers.splice(servers.indexOf(server), 1)
    server = await start(home)
    c = await client(server.path)
  }
  const mint = b.mint
  b.mint = () => null // offline: no answer
  await restart()
  const errors = async () =>
    (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).filter((e) => e.type === 'error')
  await until(async () => (await errors()).length)
  expect((await errors()).map((e) => (e as { message: string }).message)).toEqual([
    expect.stringContaining('Remote Control: not reconnected (claude.ai did not answer'),
  ])
  expect((await c.call<Session[]>('session.list'))[0]!.remote).toBe('https://claude.ai/code/cse_fake1')
  b.mint = mint
  await restart()
  await until(() => b.attaches.length === 2)
  expect(b.attaches[1]!.sessionId).toBe('cse_fake1')
})

// Claude Code's keychain item (2.1.330, its m8): the plain name for its default home; for a CLAUDE_CONFIG_DIR set, the
// first 8 hex of sha256 over the dir as given, NFC (shasum -a 256 of "/Users/x/.claude-work": 74ed04d5…);
// CLAUDE_SECURESTORAGE_CONFIG_DIR, when defined, decides instead: empty, plain; else its own hash.
test('keychainService: plain for the default home, suffixed by a CLAUDE_CONFIG_DIR, SECURESTORAGE first', () => {
  const work = '/Users/x/.claude-work'
  expect(keychainService({}, '/Users/x/.claude')).toBe('Claude Code-credentials')
  expect(keychainService({ CLAUDE_CONFIG_DIR: work }, work)).toBe('Claude Code-credentials-74ed04d5')
  // the same dir in NFD and NFC ("café", e and U+0301 against U+00E9): one item
  const nfd = '/Users/x/café',
    nfc = '/Users/x/café'
  expect(nfd).not.toBe(nfc)
  expect(keychainService({ CLAUDE_CONFIG_DIR: nfd }, nfd)).toBe(keychainService({ CLAUDE_CONFIG_DIR: nfc }, nfc))
  expect(keychainService({ CLAUDE_CONFIG_DIR: work, CLAUDE_SECURESTORAGE_CONFIG_DIR: '' }, work)).toBe(
    'Claude Code-credentials',
  )
  expect(keychainService({ CLAUDE_SECURESTORAGE_CONFIG_DIR: work }, '/Users/x/.claude')).toBe(
    'Claude Code-credentials-74ed04d5',
  )
})
