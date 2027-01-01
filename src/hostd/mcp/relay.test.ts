// Project MCP servers in a chat (mcp/relay.ts, mcp/run.ts): the chat of a repo a server lists gets it as
// `duckdock mcp --relay`, whose calls run on this host's own server, else on the connection that offered it (a hub).
import { afterEach, expect, test } from 'bun:test'
import { join } from 'node:path'

import { fake } from '../../adapters/fake.ts'
import { createClient } from '../../client/hosts/conn.ts'
import { git } from '../../node/git.ts'
import type { AdapterStart, Session, Workspace } from '../../protocol.ts'
import { asHelperId } from '../../protocol/ids.ts'
import { setEnv } from '../../test-hostd.ts'
import { cleanup, client, commit, start, temp, until } from '../hostd-harness.ts'
import { createMcpRunner } from './run.ts'

afterEach(cleanup)

const ECHO = join(import.meta.dir, '../../fixtures/echo-mcp.ts')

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

test("a server for all repos serves a folder without git and a helper's conversation; one for a repo does not", async () => {
  const starts: AdapterStart[] = []
  const app = await client((await start(await temp(), async (o) => (starts.push(o), fake(o)))).path)
  const echo = { command: process.execPath, args: [ECHO] }
  await app.call('settings.setHost', {
    patch: { mcp: { all: { ...echo, repos: ['*'] }, one: { ...echo, repos: ['https://github.com/acme/app'] } } },
  })
  const p = await app.call('project.add', { path: await temp() })
  const ws: Workspace = await app.call('workspace.create', { project: p.id, mode: 'folder' })
  const s: Session = await app.call('session.create', { workspace: ws.id, agent: 'claude', permission: 'bypass' })
  const id = asHelperId(crypto.randomUUID())
  await app.call('helper.new', {
    helper: { id, name: 'H', prompt: '-', agent: 'claude', permission: 'ask', maxUsd: 5 },
  })
  const bot = (await app.call('helper.list', {})).state![id]!.talk!
  for (const [i, session] of [s.id, bot].entries()) {
    await app.call('session.send', { session, text: 'hi' })
    const { servers } = await until(() => starts[i], 3000)
    expect(Object.keys(servers ?? {})).toEqual(['all'])
    const [, out] = await talk(servers!.all!, [call])
    expect(out.result.content[0].text).toStartWith('{"x":1}')
  }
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
    () => ({ env: { ECHO_TAG: tag }, secrets: {} }), // settings/settings.ts mcpEnv, its secret as now stored
    home,
    (v) => v,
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
