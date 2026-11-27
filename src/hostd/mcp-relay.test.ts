// Project MCP servers in a chat (mcp-relay.ts, mcp-run.ts): the chat of a repo a server lists gets it as
// `duckdock mcp --relay`, whose calls run on this host's own server, else on the connection that offered it (a hub).
import { afterEach, expect, test } from 'bun:test'
import { join } from 'node:path'

import { fake } from '../adapters/fake.ts'
import { createClient } from '../client/conn.ts'
import { asSessionId } from '../ids.ts'
import { type AdapterStart, isKind, type Session, type Workspace } from '../protocol.ts'
import { setEnv } from '../test-hostd.ts'
import { git } from './git.ts'
import { cleanup, client, commit, start, temp, until } from './hostd-harness.ts'
import { createMcpRelay } from './mcp-relay.ts'
import { createMcpRunner, mcpLimits, type McpRunner } from './mcp-run.ts'

afterEach(cleanup)

const ECHO = join(import.meta.dir, '../fixtures/echo-mcp.ts')

// A chat in a repo of origin; its agent's start.
async function chat(home: string, origin: string) {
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

// The agent's side of a server spec: initialize, then each message; the replies to them, by id.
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
const call = { method: 'tools/call', params: { name: 'echo', arguments: { x: 1 } } }

test("a host's own server: the repo's chat gets it, its env's secret resolved", async () => {
  const home = await temp()
  const { app, open } = await chat(home, 'https://github.com/acme/app.git')
  await app.call('secret.set', { name: 'TAG', value: 'tag-secret-value' })
  await app.call('settings.setHost', {
    patch: {
      mcp: {
        echo: {
          command: process.execPath,
          args: [ECHO],
          env: { ECHO_TAG: '${secret:TAG}' },
          repos: ['git@github.com:acme/app.git'],
        },
        other: { command: process.execPath, args: [ECHO], repos: ['https://github.com/acme/other'] },
      },
    },
  })
  const s = await open()
  expect(Object.keys(s.servers ?? {})).toEqual(['echo'])
  const [init, list, out] = await talk(s.servers!.echo!, [{ method: 'tools/list' }, call])
  expect(init.result.serverInfo.name).toBe('echo')
  expect(list.result.tools.map((t: { name: string }) => t.name)).toEqual(['echo'])
  expect(out.result).toEqual({ content: [{ type: 'text', text: '{"x":1} ${secret:TAG}' }] }) // masked: a transcript's
  app.close()
}, 30_000)

test("the app's servers under the host's: the host's of a name wins whole; one whose secret this host lacks is not run, and its chat is told", async () => {
  const home = await temp()
  const { app, open } = await chat(home, 'https://github.com/acme/app.git')
  const repos = ['https://github.com/acme/app']
  await app.call('settings.dock', {
    dock: {
      mcp: {
        echo: { command: process.execPath, args: [ECHO], repos },
        same: { command: process.execPath, args: [ECHO], repos: ['https://github.com/acme/other'] },
        locked: { command: process.execPath, args: [ECHO], env: { T: '${secret:LINEAR_TOKEN}' }, repos },
      },
    },
  })
  await app.call('settings.setHost', {
    patch: { mcp: { same: { command: process.execPath, args: [ECHO], env: { ECHO_TAG: 'host' }, repos } } },
  })
  expect((await app.call('settings.get', {})).mcpMissing).toEqual({ locked: ['LINEAR_TOKEN'] })
  const s = await open()
  expect(Object.keys(s.servers ?? {}).toSorted()).toEqual(['echo', 'same'])
  const [, out] = await talk(s.servers!.same!, [call])
  expect(out.result).toEqual({ content: [{ type: 'text', text: '{"x":1} host' }] })
  expect(app.notes.filter((n) => n.method === 'notice').map((n) => n.params.text)).toEqual([
    'MCP server locked not started: secret LINEAR_TOKEN missing on this host',
  ])
  await app.call('secret.set', { name: 'LINEAR_TOKEN', value: 'lin-value' })
  expect((await app.call('settings.get', {})).mcpMissing).toBeUndefined()
  app.close()
}, 30_000)

test('a rotated secret (its env resolving to another value) starts the server again: the next call sees the new value', async () => {
  const home = await temp()
  let tag = 'old'
  const runner = createMcpRunner(
    () => ({
      echo: { command: process.execPath, args: [ECHO], env: { ECHO_TAG: '${secret:TAG}' }, repos: ['acme/app'] },
    }),
    () => ({ env: { ECHO_TAG: tag }, secrets: {} }), // settings.ts mcpEnv, its secret as now stored
    home,
  )
  const text = async () =>
    ((await runner.call('echo', 'tools/call', call.params, 'acme/app')) as { content: { text: string }[] }).content[0]!
      .text
  try {
    expect(await text()).toBe('{"x":1} old')
    tag = 'new'
    expect(await text()).toBe('{"x":1} new')
  } finally {
    runner.stop()
  }
}, 30_000)

test("an offered server runs where it was offered (a hub's via connection), not on this host's of the name for another repo; gone with it", async () => {
  const home = await temp()
  const { app, open } = await chat(home, 'https://github.com/acme/app.git')
  await app.call('settings.setHost', {
    patch: { mcp: { far: { command: process.execPath, args: [ECHO], repos: ['https://github.com/acme/other'] } } },
  })
  const was = process.env.DUCKDOCK_HOME
  process.env.DUCKDOCK_HOME = home
  const asked: [string, string][] = []
  const hub = createClient(['local'], undefined, undefined, {
    config: join(home, 'none'),
    mcp: {
      servers: () => [{ name: 'far', repos: ['https://github.com/acme/app'] }],
      call: async (server, method) => (
        asked.push([server, method]),
        { content: [{ type: 'text', text: 'from the hub' }] }
      ),
    },
  })
  try {
    await until(() => hub.hosts()[0]?.connected, 10_000)
    await hub.trackersChanged?.()
    const s = await open()
    expect(Object.keys(s.servers ?? {})).toEqual(['far'])
    const [, out] = await talk(s.servers!.far!, [call])
    expect(out.result).toEqual({ content: [{ type: 'text', text: 'from the hub' }] })
    expect(asked).toEqual([['far', 'tools/call']])
    await hub.removeHost('local')
    await until(async () => (await talk(s.servers!.far!, [call]))[1].result.isError, 5000)
    expect((await talk(s.servers!.far!, [call]))[1].result.content[0].text).toBe(
      'MCP server far is not available to this chat now',
    )
  } finally {
    await hub.removeHost('local')
    setEnv('DUCKDOCK_HOME', was)
    app.close()
  }
}, 30_000)

test("an offerer's server that never answers a tools/call: unknown reaches the chat, and the same call is not sent again", async () => {
  const home = await temp()
  const { app, open } = await chat(home, 'https://github.com/acme/app.git')
  const was = { env: process.env.DUCKDOCK_HOME, limits: { ...mcpLimits } }
  process.env.DUCKDOCK_HOME = home
  Object.assign(mcpLimits, { startMs: 5000, callMs: 300, backMs: 0 }) // the hub's runner gives up long before the relay
  const runner = createMcpRunner(
    () => ({ far: { command: process.execPath, args: [ECHO], repos: ['https://github.com/acme/app'] } }),
    (env) => ({ env, secrets: {} }),
    home,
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
function unit() {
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

test('a silent offerer: tools/list goes to the next one; tools/call ends unknown and goes to no other', () =>
  quick(async () => {
    const { r, asked, relay } = unit()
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
    const { r, asked, relay, here } = unit()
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
  const { r, asked, relay, here, end } = unit()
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
