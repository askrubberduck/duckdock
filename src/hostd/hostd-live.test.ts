// Liveness (ALIVE): hostd pings every connection and closes one that stays silent, with its offers; a relay's offerer
// that lets an ask time out is passed over.
import { afterEach, expect, test } from 'bun:test'

import { fake } from '../adapters/fake.ts'
import { ALIVE, type AdapterStart, type Session, type Workspace } from '../protocol.ts'
import { git } from './git.ts'
import { cleanup, client, commit, start, temp, until } from './hostd-harness.ts'
import { mcpLimits } from './mcp-run.ts'

const alive = { ...ALIVE },
  limits = { ...mcpLimits }
afterEach(async () => {
  Object.assign(ALIVE, alive)
  Object.assign(mcpLimits, limits)
  await cleanup()
})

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
    const ws: Workspace = await app.call('workspace.create', { project: p.id, mode: 'worktree', branch: 'eng-42-x' })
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
