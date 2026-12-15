// What a host asks of the connections that offered a relay, a tracker or an MCP server: the newest first, a silent
// one passed over for a read but never for a write (unknown), a client lost with its pings, and a write's rid that
// a retry runs once.
import { Database } from 'bun:sqlite'
import { afterEach, describe, expect, test } from 'bun:test'
import { join } from 'node:path'

import { fake } from '../adapters/fake.ts'
import { createClient } from '../client/conn.ts'
import { asSessionId } from '../ids.ts'
import { type AdapterStart, ALIVE, isKind, type Session, type TodoItem, type Workspace } from '../protocol.ts'
import { setEnv } from '../test-hostd.ts'
import type { TodoNotes } from './db.ts'
import { git } from './git.ts'
import { cleanup, client, commit, start, temp, until } from './hostd-harness.ts'
import { createMcpRelay } from './mcp-relay.ts'
import { createMcpRunner, mcpLimits, type McpRunner } from './mcp-run.ts'
import { createOnce } from './once.ts'
import { createTrackers, NO_CLIENT, trackerLimits } from './trackers.ts'

const alive = { ...ALIVE },
  limits = { ...mcpLimits }
afterEach(async () => {
  Object.assign(ALIVE, alive)
  Object.assign(mcpLimits, limits)
  await cleanup()
})

describe('tracker relay', () => {
  const session = (todos?: TodoItem[]) =>
    ({
      id: 's1',
      workspace: { id: 'w1', projectId: 'p1', branch: 'plain', ticket: { key: 'ENG-7', tracker: 'linear' } },
      todos,
    }) as Session
  // createTrackers with fake connections (strings) and settings; asks recorded by connection.
  function trackerUnit(
    o: {
      synced?: object
      trusted?: boolean | Error // an Error: settings.trusted throws it
      fetch?: any
      factory?: boolean
      write?: (...a: unknown[]) => Promise<unknown>
      todos?: TodoItem[]
      hub?: string
    } = {},
  ) {
    const asked: { to: string; p: any }[] = [],
      notes = new Map<string, TodoNotes>()
    const t = createTrackers<string>({
      home: '/h',
      settings: {
        trackers: () => (o.synced ?? {}) as any,
        trusted: () => {
          if (o.trusted instanceof Error) throw o.trusted
          return o.trusted ?? true
        },
      },
      session: (id) => (id === 's1' ? session(o.todos) : null),
      origin: () => 'git@github.com:acme/web.git',
      ask: (to, p) => asked.push({ to, p }),
      hub: (s) => s === o.hub,
      note: (ws) => notes.get(ws) ?? {},
      setNote: (ws, v) => notes.set(ws, v),
      factory: () => !!o.factory,
      ...(o.write && { write: o.write }),
      fetch: o.fetch,
      once: createOnce(new Database(':memory:')),
    })
    return { t, asked, notes, o }
  }

  test('relay: the ask goes only to the last connection that offered; answer, timeout, no client, a closed client', async () => {
    const { t, asked } = trackerUnit()
    t.offer({ on: true }, 'a')
    t.offer({ on: true }, 'b')
    t.offer({ on: false }, 'b')
    const token = t.spec(asSessionId('s1'), true)!.env.DUCKDOCK_MCP_TOKEN!
    const r = t.call({ token, op: 'comment', args: { text: 'hi' } })
    expect(asked).toEqual([
      {
        to: 'a',
        p: {
          id: expect.any(String),
          op: 'comment',
          args: { key: 'ENG-7', tracker: 'linear', origin: 'git@github.com:acme/web.git', text: 'hi' },
          trusted: true,
        },
      },
    ])
    expect(() => t.answer({ id: asked[0]!.p.id, result: 1 }, 'b')).toThrow('no tracker ask') // only from the one asked
    t.answer({ id: asked[0]!.p.id, result: { ok: 1 } }, 'a')
    expect(await r).toEqual({ ok: 1 })

    const failing = t.call({ token, op: 'get' })
    t.answer({ id: asked[1]!.p.id, error: 'linear: 404' }, 'a')
    await expect(failing).rejects.toThrow('linear: 404')

    const was = trackerLimits.askMs
    trackerLimits.askMs = 50
    try {
      await expect(t.call({ token, op: 'get' })).rejects.toThrow('no answer from the duckdock client in 0.05 s')
    } finally {
      trackerLimits.askMs = was
    }
    const pending = t.call({ token, op: 'search' })
    t.closed('a')
    await expect(pending).rejects.toThrow('the duckdock client disconnected')
    await expect(t.call({ token, op: 'search' })).rejects.toThrow(NO_CLIENT)
  })

  test('relay: a client that offers again is the newest again', async () => {
    const { t, asked } = trackerUnit()
    t.offer({ on: true }, 'a')
    t.offer({ on: true }, 'b')
    t.offer({ on: true }, 'a') // a reconnected client's sync offers again
    const token = t.spec(asSessionId('s1'), true)!.env.DUCKDOCK_MCP_TOKEN!
    const r = t.call({ token, op: 'get' })
    expect(asked.map((x) => x.to)).toEqual(['a'])
    t.answer({ id: asked[0]!.p.id, result: { ok: 1 } }, 'a')
    expect(await r).toEqual({ ok: 1 })
  })

  test('relay: the newest offerer silent: a read goes on to the other, the next ask to it first; a write is not asked again (DD-98)', async () => {
    const { t, asked } = trackerUnit()
    t.offer({ on: true }, 'app')
    t.offer({ on: true }, 'panel') // the newest: asked first, never answers
    const token = t.spec(asSessionId('s1'), true)!.env.DUCKDOCK_MCP_TOKEN!
    const was = trackerLimits.askMs
    trackerLimits.askMs = 50
    try {
      const r = t.call({ token, op: 'get' })
      await until(() => asked.length === 2)
      expect(asked.map((a) => a.to)).toEqual(['panel', 'app'])
      t.answer({ id: asked[1]!.p.id, result: { key: 'ENG-7' } }, 'app')
      expect(await r).toEqual({ key: 'ENG-7' })

      const next = t.call({ token, op: 'search' }) // the silent one is no longer first
      expect(asked[2]!.to).toBe('app')
      t.answer({ id: asked[2]!.p.id, result: [] }, 'app')
      expect(await next).toEqual([])

      t.offer({ on: true }, 'panel2')
      expect(await t.call({ token, op: 'comment', args: { text: 'hi' } }).catch((x) => x)).toMatchObject({
        kind: 'unknown',
        message: 'no answer from the duckdock client in 0.05 s: the ticket comment may have run',
      })
      expect(asked.slice(3).map((a) => a.to)).toEqual(['panel2']) // a write: the silent client may still run it, no other is asked

      t.offer({ on: false }, 'app')
      t.offer({ on: false }, 'panel2')
      await expect(t.call({ token, op: 'get' })).rejects.toThrow('no answer from the duckdock client in 0.05 s') // the last left: asked, it times out
      expect(asked.at(-1)!.to).toBe('panel')
    } finally {
      trackerLimits.askMs = was
    }
  })

  test("a hub's tracker offer is asked before a client's that offered later; the client still serves a read when the hub is silent", async () => {
    const { t, asked } = trackerUnit({ hub: 'hub' })
    t.offer({ on: true }, 'hub')
    t.offer({ on: true }, 'app') // the newest, still behind the hub
    const token = t.spec(asSessionId('s1'), true)!.env.DUCKDOCK_MCP_TOKEN!
    const r = t.call({ token, op: 'get' })
    expect(asked.map((a) => a.to)).toEqual(['hub'])
    t.answer({ id: asked[0]!.p.id, result: { key: 'ENG-7' } }, 'hub')
    expect(await r).toEqual({ key: 'ENG-7' })
    const was = trackerLimits.askMs
    trackerLimits.askMs = 50
    try {
      const read = t.call({ token, op: 'get' })
      await until(() => asked.length === 3)
      expect(asked.slice(1).map((a) => a.to)).toEqual(['hub', 'app'])
      t.answer({ id: asked[2]!.p.id, result: { key: 'ENG-7' } }, 'app')
      expect(await read).toEqual({ key: 'ENG-7' })
      const next = t.call({ token, op: 'search' }) // the silent hub is no longer first
      expect(asked[3]!.to).toBe('app')
      t.answer({ id: asked[3]!.p.id, result: [] }, 'app')
      await next
      t.offer({ on: true }, 'hub') // back: first again
      void t.call({ token, op: 'search' }).catch(() => {})
      expect(asked[4]!.to).toBe('hub')
    } finally {
      trackerLimits.askMs = was
    }
  })

  // DD-98 on the whole path: the desktop serve and serve --remote both offer; the newest (the panel) never answers. The
  // agent's ticket_get is answered by the other, and the next call goes to it first.
  test("hostd: two offering clients, the newest silent: an agent's ticket_get is answered by the other", async () => {
    const home = await temp(),
      src = await temp()
    await git(src, ['init', '-q', '-b', 'main'])
    await commit(src, 'init', '--allow-empty')
    const starts: AdapterStart[] = []
    const server = await start(home, async (o) => (starts.push(o), fake(o)))
    const app = await client(server.path),
      panel = await client(server.path)
    await app.call('tracker.offer', { on: true })
    await panel.call('tracker.offer', { on: true }) // the newest offerer: asked first
    const p = await app.call('project.add', { path: src })
    const ws: Workspace = await app.call('workspace.create', {
      project: p.id,
      mode: 'worktree',
      branch: 'eng-42-login',
      ticket: { key: 'ENG-42', tracker: 'linear' },
    })
    const s: Session = await app.call('session.create', { workspace: ws.id, agent: 'claude', permission: 'bypass' })
    await app.call('session.send', { session: s.id, text: 'hi' })
    await until(() => starts.length > 0)
    const mcp = starts[0]!.mcp!
    expect(mcp.env.DUCKDOCK_MCP_TICKETS).toBe('1')
    const was = trackerLimits.askMs
    trackerLimits.askMs = 300
    const asks = (c: typeof app) => c.notes.filter((n) => n.method === 'tracker.ask').map((n) => n.params)
    try {
      const sh = Bun.spawn([mcp.command, ...mcp.args], {
        env: { ...process.env, ...mcp.env },
        stdin: 'pipe',
        stdout: 'pipe',
      })
      void sh.stdin.write(
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ticket_get', arguments: {} } })
          + '\n',
      )
      void sh.stdin.flush()
      await until(() => asks(panel).length === 1)
      await until(() => asks(app).length === 1, 5000) // the panel let it time out: asked of the app
      expect(asks(app)[0]).toMatchObject({ op: 'get', args: { key: 'ENG-42' } })
      await app.call('tracker.answer', {
        id: asks(app)[0].id,
        result: {
          ticket: { key: 'ENG-42', title: 'Login', url: 'https://l/ENG-42', state: 'Todo' },
          body: 'the body',
          comments: [],
        },
      })
      void sh.stdin.end()
      const out = JSON.parse((await new Response(sh.stdout).text()).split('\n')[0]!)
      expect(out.result.isError).toBeFalsy()
      expect(out.result.content[0].text).toContain('ENG-42')

      const next = app.call('tracker.call', { token: mcp.env.DUCKDOCK_MCP_TOKEN, op: 'get' })
      await until(() => asks(app).length === 2)
      expect(asks(panel).length).toBe(1) // the silent one is no longer first
      await app.call('tracker.answer', { id: asks(app)[1].id, result: { ok: 1 } })
      expect(await next).toEqual({ ok: 1 })
    } finally {
      trackerLimits.askMs = was
      app.close()
      panel.close()
    }
  })

  test("an agent's ticket_create retried with its rid makes one set of tickets", async () => {
    const { t, asked } = trackerUnit()
    t.offer({ on: true }, 'a')
    const token = t.spec(asSessionId('s1'), true)!.env.DUCKDOCK_MCP_TOKEN!
    const create = { token, op: 'create' as const, rid: 'r1', args: { items: [{ ref: 'a', title: 'A', body: '' }] } }
    const first = t.call(create)
    const again = t.call(create) // asked again while the first runs
    expect(asked[0]!.p.rid).toBe('s1:r1')
    t.answer({ id: asked[0]!.p.id, result: { created: ['ENG-9'] } }, 'a')
    expect([await first, await again]).toEqual([{ created: ['ENG-9'] }, { created: ['ENG-9'] }])
    expect(await t.call(create)).toEqual({ created: ['ENG-9'] }) // and after it
    expect(asked).toHaveLength(1)
    // Its client gone mid-ask: the write may have run, so the retry gets unknown and asks no other client.
    const cut = { ...create, rid: 'r2' }
    const lost = t.call(cut).catch((x) => x)
    t.offer({ on: true }, 'b')
    t.closed('a')
    expect(isKind(await lost, 'unknown')).toBe(true)
    expect(isKind(await t.call(cut).catch((x) => x), 'unknown')).toBe(true)
    expect(asked.map((x) => x.to)).toEqual(['a', 'a'])
    // A line chat's, through the line's write: once too.
    let writes = 0
    const line = trackerUnit({ factory: true, write: async () => ({ created: [`ENG-${++writes}`] }) })
    const lt = line.t.spec(asSessionId('s1'), true)!.env.DUCKDOCK_MCP_TOKEN!
    const lc = { ...create, token: lt }
    expect([await line.t.call(lc), await line.t.call(lc)]).toEqual([{ created: ['ENG-1'] }, { created: ['ENG-1'] }])
    expect(writes).toBe(1)
    // The line's write failing (a rule's write mid-way, or thrown at once): unknown, and its retry writes nothing.
    for (const fail of [
      async () => Promise.reject(new Error('jira: 502')),
      () => {
        throw new Error('refused')
      },
    ]) {
      let tries = 0
      const bad = trackerUnit({ factory: true, write: (() => (tries++, fail())) as never })
      const bc = { ...create, token: bad.t.spec(asSessionId('s1'), true)!.env.DUCKDOCK_MCP_TOKEN! }
      expect(isKind(await bad.t.call(bc).catch((x) => x), 'unknown')).toBe(true)
      expect(isKind(await bad.t.call(bc).catch((x) => x), 'unknown')).toBe(true)
      expect(tries).toBe(1)
    }
    t.closed('b')
  })

  test('two ticket_comment calls with the same body and two rids make two comments', async () => {
    const { t, asked } = trackerUnit()
    t.offer({ on: true }, 'a')
    const token = t.spec(asSessionId('s1'), true)!.env.DUCKDOCK_MCP_TOKEN!
    const comment = (rid: string) => t.call({ token, op: 'comment', rid, args: { text: 'Done.' } })
    const one = comment('r1'),
      two = comment('r2')
    for (const [i, a] of asked.entries()) t.answer({ id: a.p.id, result: { id: `c${i}` } }, 'a')
    expect([await one, await two]).toEqual([{ id: 'c0' }, { id: 'c1' }])
    expect(asked.map((a) => a.p.rid)).toEqual(['s1:r1', 's1:r2'])
  })

  test("a write's late answer is kept for a retry with its rid", async () => {
    const { t, asked } = trackerUnit()
    t.offer({ on: true }, 'a')
    const token = t.spec(asSessionId('s1'), true)!.env.DUCKDOCK_MCP_TOKEN!
    const comment = { token, op: 'comment', rid: 'r1', args: { text: 'Done.' } } as const
    const was = trackerLimits.askMs
    trackerLimits.askMs = 50
    try {
      expect(isKind(await t.call(comment).catch((x) => x), 'unknown')).toBe(true)
      expect(isKind(await t.call(comment).catch((x) => x), 'unknown')).toBe(true) // no answer yet: not asked again
      t.answer({ id: asked[0]!.p.id, result: { id: 'c1' } }, 'a') // the late answer
      expect(await t.call(comment)).toEqual({ id: 'c1' })
      expect(asked).toHaveLength(1)
      // An error answer may come after a part was written: unknown too, and its retry asks nothing.
      const failed = { ...comment, rid: 'r2' }
      const first = t.call(failed).catch((x) => x)
      t.answer({ id: asked[1]!.p.id, error: 'jira: 502' }, 'a')
      expect(await first).toMatchObject({ kind: 'unknown', message: 'jira: 502' })
      expect(isKind(await t.call(failed).catch((x) => x), 'unknown')).toBe(true)
      expect(asked).toHaveLength(2)
    } finally {
      trackerLimits.askMs = was
    }
  })
})

// Liveness (ALIVE): hostd pings every connection and closes one that stays silent, with its offers; a relay's offerer
// that lets an ask time out is passed over.
describe('MCP server relay', () => {
  // A hostd, two clients, a chat in a repo of origin: the agent's start (its MCP specs) once open() sent it a message.
  async function rig(origin = 'https://github.com/acme/app.git') {
    const home = await temp(),
      src = await temp()
    await git(src, ['init', '-q', '-b', 'main'])
    await git(src, ['remote', 'add', 'origin', origin])
    await commit(src, 'init', '--allow-empty')
    const starts: AdapterStart[] = []
    const server = await start(home, async (o) => (starts.push(o), fake(o)))
    const app = await client(server.path),
      panel = await client(server.path)
    const open = async () => {
      const p = await app.call('project.add', { path: src })
      const ws: Workspace = await app.call('workspace.create', {
        project: p.id,
        mode: 'worktree',
        branch: 'eng-42-x',
        ticket: { key: 'ENG-42', tracker: 'linear' },
      })
      const s: Session = await app.call('session.create', { workspace: ws.id, agent: 'claude', permission: 'bypass' })
      await app.call('session.send', { session: s.id, text: 'hi' })
      return until(() => starts[0], 3000)
    }
    return { app, panel, open }
  }

  // The agent's side of a server spec: each message after initialize; the replies, by id.
  async function talk(spec: { command: string; args: string[]; env: Record<string, string> }, msgs: object[]) {
    const sh = Bun.spawn([spec.command, ...spec.args], {
      env: { ...process.env, ...spec.env },
      stdin: 'pipe',
      stdout: 'pipe',
    })
    const all = [{ method: 'initialize', params: { protocolVersion: '2025-06-18' } }, ...msgs]
    for (const [i, m] of all.entries()) void sh.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i + 1, ...m }) + '\n')
    void sh.stdin.end()
    const lines = (await new Response(sh.stdout).text())
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l))
    return all.map((_, i) => lines.find((l) => l.id === i + 1))
  }
  const asks = (c: { notes: { method: string; params: any }[] }, method: string) =>
    c.notes.filter((n) => n.method === method).map((n) => n.params)

  test("a client that stops answering pings loses its tracker offer within 45 s; an agent's ticket_get is answered by the other client", async () => {
    Object.assign(ALIVE, { pingMs: 200, deadMs: 300 }) // a ping tick's lag (up to pingMs) would show
    const { app, panel, open } = await rig()
    await app.call('tracker.offer', { on: true })
    await panel.call('tracker.offer', { on: true }) // the newest: asked first
    const mcp = (await open()).mcp!
    expect(mcp.env.DUCKDOCK_MCP_TICKETS).toBe('1')
    app.on((m) => {
      if (m.method !== 'tracker.ask') return
      void app.call('tracker.answer', {
        id: m.params.id,
        result: {
          ticket: { key: 'ENG-42', title: 'X', url: 'https://l/ENG-42', state: 'Todo' },
          body: 'b',
          comments: [],
        },
      })
    })
    await Bun.sleep(ALIVE.deadMs * 2) // a client that answers stays
    expect(panel.closed()).toBe(false)
    panel.mute() // hung: no pong, no line
    const at = Date.now()
    await until(() => panel.closed(), 3000, 'the hung client closed')
    expect(Date.now() - at).toBeLessThan(ALIVE.deadMs + 150) // from its last pong, at most deadMs: not a ping tick later
    const [, out] = await talk(mcp, [{ method: 'tools/call', params: { name: 'ticket_get', arguments: {} } }])
    expect(out.result.isError).toBeFalsy()
    expect(out.result.content[0].text).toContain('ENG-42')
    expect(asks(panel, 'tracker.ask')).toEqual([])
    expect(asks(app, 'tracker.ask')).toMatchObject([{ op: 'get', args: { key: 'ENG-42' } }])
    app.close()
  }, 30_000)

  test('a hung offerer of an MCP server is passed over for the next one', async () => {
    Object.assign(mcpLimits, { startMs: 0, callMs: 300, backMs: 0 })
    const { app, panel, open } = await rig()
    const far = [{ name: 'far', repos: ['https://github.com/acme/app'] }]
    await app.call('mcp.offer', { servers: far })
    await panel.call('mcp.offer', { servers: far }) // the newest; it never answers an ask
    app.on((m) => {
      if (m.method !== 'mcp.ask') return
      const result =
        m.params.method === 'tools/list'
          ? { tools: [{ name: 'echo' }] }
          : { content: [{ type: 'text', text: 'from app' }] }
      void app.call('mcp.answer', { id: m.params.id, result })
    })
    const s = await open()
    const [, list] = await talk(s.servers!.far!, [{ method: 'tools/list' }])
    expect(list.result.tools).toEqual([{ name: 'echo' }]) // the panel timed out: asked of the app at once
    const [, call] = await talk(s.servers!.far!, [{ method: 'tools/call', params: { name: 'echo', arguments: {} } }])
    expect(call.result).toEqual({ content: [{ type: 'text', text: 'from app' }] }) // the silent one is no longer first
    expect(asks(panel, 'mcp.ask').map((a) => a.method)).toEqual(['tools/list'])
    expect(asks(app, 'mcp.ask').map((a) => a.method)).toEqual(['tools/list', 'tools/call'])
    app.close()
    panel.close()
  }, 30_000)

  const ECHO = join(import.meta.dir, '../fixtures/echo-mcp.ts')

  // A chat in a repo of origin; its agent's start.
  async function repoChat(home: string, origin: string) {
    const src = await temp()
    await git(src, ['init', '-q', '-b', 'main'])
    await git(src, ['remote', 'add', 'origin', origin])
    await commit(src, 'init', '--allow-empty')
    const starts: AdapterStart[] = []
    const app = await client((await start(home, async (o) => (starts.push(o), fake(o)))).path)
    const open = async () => {
      const p = await app.call('project.add', { path: src })
      const ws: Workspace = await app.call('workspace.create', { project: p.id, mode: 'worktree', branch: 'x' })
      const s: Session = await app.call('session.create', { workspace: ws.id, agent: 'claude', permission: 'bypass' })
      await app.call('session.send', { session: s.id, text: 'hi' })
      return until(() => starts[0], 3000)
    }
    return { app, open }
  }

  test("an offerer's server that never answers a tools/call: unknown reaches the chat, and the same call is not sent again", async () => {
    const home = await temp()
    const { app, open } = await repoChat(home, 'https://github.com/acme/app.git')
    const was = { env: process.env.DUCKDOCK_HOME, limits: { ...mcpLimits } }
    process.env.DUCKDOCK_HOME = home
    Object.assign(mcpLimits, { startMs: 5000, callMs: 300, backMs: 0 }) // the hub's runner gives up long before the relay
    const runner = createMcpRunner(
      () => ({ far: { command: process.execPath, args: [ECHO], repos: ['https://github.com/acme/app'] } }),
      (env) => ({ env, secrets: {} }),
      home,
      (v) => v,
    )
    let calls = 0
    const hub = createClient(['local'], undefined, undefined, {
      config: join(home, 'none'),
      mcp: { servers: runner.servers, call: (...a) => (calls++, runner.call(...a)) },
    })
    try {
      await until(() => hub.hosts()[0]?.connected, 10_000)
      await hub.trackersChanged?.()
      const s = await open()
      const hang = { method: 'tools/call', params: { name: 'echo', arguments: { hang: true } } }
      const [, first] = await talk(s.servers!.far!, [hang])
      const [, again] = await talk(s.servers!.far!, [hang]) // after the first ended
      for (const r of [first, again]) expect(r.result.content[0].text).toContain('may have run')
      expect(calls).toBe(1)
    } finally {
      runner.stop()
      await hub.removeHost('local')
      setEnv('DUCKDOCK_HOME', was.env)
      Object.assign(mcpLimits, was.limits)
      app.close()
    }
  }, 30_000)

  // createMcpRelay with no server of this host's and fake connections (strings); asks recorded by connection.
  function mcpUnit() {
    const asked: { to: string; id: string; method: string }[] = []
    let live = true // the chat's token
    const here = { serves: false, calls: 0 } // this host's own server of the name, and the calls it ran
    const r = createMcpRelay<string>({
      run: {
        servers: () => [],
        serves: () => here.serves,
        call: async () => ({ here: ++here.calls }),
      } as unknown as McpRunner,
      who: (t) => (live && t === 'tok' ? asSessionId('s1') : undefined),
      origin: () => 'https://github.com/acme/app',
      allowed: () => true,
      skipped: () => [],
      note: () => {},
      ask: (to, p) => asked.push({ to, id: p.id, method: p.method }),
    })
    for (const s of ['app', 'panel']) r.offer({ servers: [{ name: 'far', repos: ['https://github.com/acme/app'] }] }, s)
    const relay = (method: 'tools/list' | 'tools/call', x = 1) =>
      r.relay({ token: 'tok', server: 'far', method, params: { name: 'echo', arguments: { x } } })
    return { r, asked, relay, here, end: () => (live = false) }
  }
  // mcpLimits at a few ms for fn
  async function quick(fn: () => Promise<void>) {
    const was = { ...mcpLimits }
    Object.assign(mcpLimits, { startMs: 0, callMs: 50, backMs: 0 })
    try {
      await fn()
    } finally {
      Object.assign(mcpLimits, was)
    }
  }

  test('a server of repos ["*"] reaches a chat of any origin, never a reviewer or role chat', () => {
    const cases: [origin: string, allowed: boolean, servers: string[] | undefined][] = [
      ['https://github.com/acme/app.git', true, ['all', 'app']],
      ['git@gitlab.com:other/repo.git', true, ['all']],
      ['https://github.com/acme/app.git', false, undefined], // a reviewer's or a role's
    ]
    for (const [origin, allowed, servers] of cases) {
      const r = createMcpRelay<string>({
        run: { servers: () => [], serves: () => false } as unknown as McpRunner,
        who: () => undefined,
        origin: () => origin,
        allowed: () => allowed,
        skipped: () => [],
        note: () => {},
        ask: () => {},
      })
      r.offer(
        {
          servers: [
            { name: 'all', repos: ['*'] },
            { name: 'app', repos: ['github.com/acme/app'] },
          ],
        },
        'hub',
      )
      const got = r.specs(asSessionId('s1'), { command: 'duckdock', args: ['mcp'], env: {} })
      expect([origin, allowed, got && Object.keys(got).sort()]).toEqual([origin, allowed, servers])
    }
  })

  test('a silent offerer: tools/list goes to the next one; tools/call ends unknown and goes to no other', () =>
    quick(async () => {
      const { r, asked, relay } = mcpUnit()
      const list = relay('tools/list')
      await until(() => asked.length === 2)
      expect(asked.map((a) => a.to)).toEqual(['panel', 'app'])
      r.answer({ id: asked[1]!.id, result: { tools: [] } }, 'app')
      expect(await list).toEqual({ tools: [] })

      r.offer({ servers: [{ name: 'far', repos: ['https://github.com/acme/app'] }] }, 'panel') // the newest again
      const e = await relay('tools/call').catch((x) => x)
      expect(isKind(e, 'unknown')).toBe(true)
      await Bun.sleep(100)
      expect(asked.slice(2).map((a) => a.to)).toEqual(['panel'])
    }))

  test("the same tools/call after unknown makes no second server call: it gets the first one's late answer", () =>
    quick(async () => {
      const { r, asked, relay, here } = mcpUnit()
      expect(isKind(await relay('tools/call').catch((x) => x), 'unknown')).toBe(true)
      here.serves = true // this host's own server now: the open call still waits for its first answer
      // its arguments' keys in another order: the same call
      const again = r.relay({
        token: 'tok',
        server: 'far',
        method: 'tools/call',
        params: { arguments: { x: 1 }, name: 'echo' },
      })
      r.answer({ id: asked[0]!.id, result: { content: [] } }, 'panel') // the first one's, late
      expect(await again).toEqual({ content: [] })
      expect(asked).toHaveLength(1)
      expect(here.calls).toBe(0)
      here.serves = false
      // answered: the same call asked again runs again; a late answer with no one waiting goes to the next one
      expect(isKind(await relay('tools/call').catch((x) => x), 'unknown')).toBe(true)
      expect(asked).toHaveLength(2)
      r.answer({ id: asked[1]!.id, result: { n: 2 } }, 'app')
      expect(await relay('tools/call')).toEqual({ n: 2 })
      expect(asked).toHaveLength(2)
    }))

  test("the same tools/call after its offerer closed unanswered is refused unknown for the chat's token; other args run", async () => {
    const { r, asked, relay, here, end } = mcpUnit()
    const first = relay('tools/call')
    r.closed('panel')
    expect(isKind(await first.catch((x) => x), 'unknown')).toBe(true)
    expect(isKind(await relay('tools/call').catch((x) => x), 'unknown')).toBe(true)
    here.serves = true // nor on this host's own server
    expect(isKind(await relay('tools/call').catch((x) => x), 'unknown')).toBe(true)
    expect(here.calls).toBe(0)
    here.serves = false
    expect(asked).toHaveLength(1)
    const other = relay('tools/call', 2)
    expect(asked.map((a) => a.to)).toEqual(['panel', 'app'])
    r.answer({ id: asked[1]!.id, result: { ok: 1 } }, 'app')
    expect(await other).toEqual({ ok: 1 })
    end()
    await expect(relay('tools/call')).rejects.toThrow('mcp.relay: invalid token')
  })
})
