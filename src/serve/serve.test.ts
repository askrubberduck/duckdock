import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { ServerWebSocket } from 'bun'

import { findBrowsers } from '../client/hostlogin.ts'
import type { Slot } from '../client/models.ts'
import { loginCmd } from '../client/native.ts'
import { readHostBrowser, readLabs, readLoadout, readOpenLinks, writeLoadout } from '../client/prefs.ts'
import type { ClientUpdate } from '../client/types.ts'
import { createWsClient, wsLimits } from '../client/ws.ts'
import { asProjectId, asSessionId } from '../ids.ts'
import { type Session, type SessionEvent, VERSION } from '../protocol.ts'
import { more, until } from '../test-hostd.ts'
import { CODE_MS, openDevices } from './devices.ts'
import { sendFrame } from './handlers.ts'

const MAIN = join(import.meta.dir, '../main.ts')
const home = await mkdtemp(join(tmpdir(), 'dd-serve-'))
// Any ssh the mock runs leaves this mark (deploy, info and logins all go through DUCKDOCK_SSH).
const sshMark = join(home, 'ssh-ran')
writeFileSync(join(home, 'ssh'), `#!/bin/sh\necho "$@" >>${sshMark}\nexit 1\n`, { mode: 0o755 })
const env = {
  ...process.env,
  DUCKDOCK_MOCK: '1',
  HOME: home,
  XDG_CONFIG_HOME: home,
  DUCKDOCK_HOME: home,
  TMPDIR: home,
  DUCKDOCK_SSH: join(home, 'ssh'),
}
const procs: Bun.Subprocess[] = []
const clients: ReturnType<typeof createWsClient>[] = []
afterAll(async () => {
  clients.forEach((c) => c.disconnect())
  procs.forEach((p) => p.kill('SIGKILL'))
  await rm(home, { recursive: true, force: true })
})

async function serve() {
  const p = Bun.spawn(['bun', MAIN, 'serve'], { env, stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' })
  procs.push(p)
  const reader = p.stdout.getReader()
  let line = ''
  while (!line.includes('\n')) line += await more(reader, 'serve')
  reader.releaseLock()
  const { port, token } = JSON.parse(line) as { port: number; token: string }
  return { p, port, token, url: `ws://127.0.0.1:${port}/?token=${token}` }
}
const connect = async (url: string) => {
  const c = createWsClient(url)
  clients.push(c)
  await c.ready
  return c
}
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

const s = await serve()

test('admission: token and origin', async () => {
  await expect(createWsClient(`ws://127.0.0.1:${s.port}/?token=nope`).ready).rejects.toThrow()
  const hostile = await fetch(`http://127.0.0.1:${s.port}/?token=${s.token}`, {
    headers: {
      Origin: 'https://evil.example',
      Upgrade: 'websocket',
      Connection: 'Upgrade',
      'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
      'Sec-WebSocket-Version': '13',
    },
  })
  expect(hostile.status).toBe(403)
})

// Counts the sockets ws.ts opens while fn runs, its backoff at a tenth.
async function counting(fn: () => Promise<void>) {
  const WS = globalThis.WebSocket,
    retryMs = wsLimits.retryMs
  wsLimits.retryMs = 25
  let opens = 0
  globalThis.WebSocket = class extends WS {
    constructor(...a: ConstructorParameters<typeof WS>) {
      super(...a)
      opens++
    }
  } as typeof WS
  try {
    await fn()
  } finally {
    globalThis.WebSocket = WS
    wsLimits.retryMs = retryMs
  }
  return opens
}

test('two live pages both get state, hosts and their own replies; neither gets BUSY', async () => {
  const pages = [createWsClient(s.url), createWsClient(s.url)]
  clients.push(...pages)
  const got = pages.map(() => [] as ClientUpdate['type'][])
  pages.forEach((c, i) => c.on((u) => void got[i]!.push(u.type)))
  await Promise.all(pages.map((c) => c.ready))
  await until(() => got.every((g) => g.includes('state') && g.includes('hosts') && g.includes('loadout')))
  const [a, b] = pages as [ReturnType<typeof createWsClient>, ReturnType<typeof createWsClient>]
  const [la, lb] = await Promise.all([a.call('local', 'session.list', {}), b.call('local', 'session.list', {})])
  expect(la.length).toBeGreaterThan(0)
  expect(lb).toEqual(la)
  let out = ''
  const pty = await b.openPty(
    'local',
    ['sh', '-c', 'read x; echo got-$x'],
    80,
    24,
    (d) => (out += new TextDecoder().decode(d)),
    () => {},
  )
  pty.write('b\n')
  await until(() => out.includes('got-b'))
  await Bun.sleep(200)
  expect(pages.map((c) => c.connected())).toEqual([true, true])
  expect(got.flat()).not.toContain('notice')
  pages.forEach((c) => c.disconnect())
  await Bun.sleep(50)
})

test('a page gets the hosts once, then a turn as row frames, each seq one more', async () => {
  const ws = new WebSocket(s.url)
  const frames: {
    type: string
    seq?: number
    host?: string
    hosts?: { sessions: Session[] }[]
    event?: SessionEvent
  }[] = []
  ws.onmessage = (e) => void frames.push(JSON.parse(e.data))
  const state = () => frames.filter((f) => f.type === 'hosts' || f.type === 'host' || f.type === 'row')
  const snap = await until(() => state()[0])
  expect(snap.type).toBe('hosts')
  const chat = snap.hosts![0]!.sessions.find((x) => x.status === 'idle' && !x.archivedAt && !x.workspace.archivedAt)!
  ws.send(
    JSON.stringify({
      op: 'call',
      id: 1,
      host: 'local',
      method: 'session.send',
      params: { session: chat.id, text: 'hi' },
    }),
  )
  await until(() => frames.some((f) => f.event?.session === chat.id && f.event.type === 'turn_end'), 15_000)
  const after = state().slice(1)
  expect(after.map((f) => f.seq)).toEqual(after.map((_, i) => snap.seq! + 1 + i))
  expect(after.some((f) => f.type === 'hosts')).toBe(false)
  expect(after.filter((f) => f.type === 'row' && f.host === 'local').length).toBeGreaterThan(3)
  ws.close()
})

test('a seq gap closes the page: it reconnects and folds rows onto the new snapshot', async () => {
  const host = (sessions: Session[]) => ({ name: 'h', connected: true, projects: [], workspaces: [], sessions })
  const row = (id: string) => ({ id: asSessionId(id), title: id }) as Session
  let opens = 0
  const fake = Bun.serve({
    port: 0,
    fetch: (req, srv) => (srv.upgrade(req) ? undefined : new Response('no', { status: 400 })),
    websocket: {
      message() {},
      open(ws) {
        const n = ++opens
        ws.send(JSON.stringify({ type: 'hosts', seq: 10 * n, hosts: [host([row('a')])] }))
        ws.send(JSON.stringify({ type: 'row', seq: 10 * n + 1, host: 'h', change: { session: row('b') } }))
        if (n === 1) ws.send(JSON.stringify({ type: 'row', seq: 13, host: 'h', change: { session: row('lost') } }))
      },
    },
  })
  const retryMs = wsLimits.retryMs
  wsLimits.retryMs = 25
  try {
    const c = await connect(`ws://127.0.0.1:${fake.port}/`)
    await until(() => opens === 2 && c.connected() && c.hosts()[0]?.connected)
    expect(c.hosts()[0]!.sessions.map((x) => x.title)).toEqual(['a', 'b'])
    c.disconnect()
  } finally {
    wsLimits.retryMs = retryMs
    void fake.stop(true)
  }
})

test('a PTY flood to a page that stops reading ends that PTY with the reason: the socket and the other PTY live', async () => {
  const p = Bun.spawn(['bun', MAIN, 'serve'], {
    env: { ...env, DUCKDOCK_TEST_BACKPRESSURE: String(1 << 20) },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'inherit',
  })
  procs.push(p)
  const reader = p.stdout.getReader()
  let line = ''
  while (!line.includes('\n')) line += await more(reader, 'serve')
  reader.releaseLock()
  const { port, token } = JSON.parse(line) as { port: number; token: string }
  const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${token}`)
  const ids: number[] = []
  let out = '',
    stalled = false,
    closed = false
  const exits = new Map<number, { code: number; reason?: string }>()
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data))
    if (m.result?.pty) ids[m.id] = m.result.pty
    if (m.type === 'pty.exit') exits.set(m.pty, { code: m.code, reason: m.reason })
    if (m.type !== 'pty.data') return
    out += Buffer.from(m.data, 'base64').toString()
    if (!stalled && out.includes('x')) ((stalled = true), Bun.sleepSync(3000)) // the page reads nothing meanwhile
  }
  ws.onclose = () => (closed = true)
  await new Promise((r) => (ws.onopen = r))
  const open = (id: number, cmd: string) =>
    ws.send(JSON.stringify({ op: 'pty.open', id, host: 'local', argv: ['sh', '-c', cmd], cols: 80, rows: 24 }))
  open(1, 'sleep 4; echo alive; exec sleep 30')
  open(2, `tr '\\0' x </dev/zero`) // no end of its own
  await until(() => exits.has(ids[2]!) || closed, 30_000, 'the flood to end')
  await until(() => out.includes('alive') || closed, 10_000, 'the other PTY')
  expect({ closed, flood: exits.get(ids[2]!), other: exits.has(ids[1]!) }).toEqual({
    closed: false,
    flood: { code: -1, reason: 'overflow' },
    other: false,
  })
  ws.close()
  p.kill('SIGKILL')
}, 60_000)

test('a frame Bun drops past its backpressure limit cuts the socket: no page keeps a row it never got', async () => {
  // The same burst over a small limit: through sendFrame, and with a bare send as serve did before.
  const burst = async (send: (ws: ServerWebSocket<unknown>, s: string) => unknown) => {
    const statuses: number[] = []
    const fake = Bun.serve({
      port: 0,
      fetch: (req, srv) => (srv.upgrade(req) ? undefined : new Response('no', { status: 400 })),
      websocket: {
        backpressureLimit: 1024,
        closeOnBackpressureLimit: false,
        message() {},
        open(ws) {
          const big = 'x'.repeat(1 << 20)
          for (let i = 0; i < 4; i++) send(ws, big)
          statuses.push(ws.send('probe')) // past the limit still: dropped
        },
      },
    })
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${fake.port}/`)
      let closed = false
      ws.onclose = () => (closed = true)
      await until(() => statuses.length)
      await until(() => closed, 500).catch(() => {}) // a socket left open stays open: 500 ms; a closed one ends it
      return { closed, statuses }
    } finally {
      void fake.stop(true)
    }
  }
  const bare = await burst((ws, s) => ws.send(s))
  expect(bare).toEqual({ closed: false, statuses: [0] }) // the hole: a frame dropped, the page none the wiser
  expect((await burst(sendFrame)).closed).toBe(true)
})

test('a page that stops answering pings is closed with its own PTYs; the other page keeps its PTYs', async () => {
  const quick = Bun.spawn(['bun', MAIN, 'serve'], {
    env: { ...env, DUCKDOCK_TEST_ALIVE: '100,600' },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'inherit',
  })
  procs.push(quick)
  const reader = quick.stdout.getReader()
  let line = ''
  while (!line.includes('\n')) line += await more(reader, 'serve')
  reader.releaseLock()
  const { port, token } = JSON.parse(line) as { port: number; token: string }
  const url = `ws://127.0.0.1:${port}/?token=${token}`
  const argv = ['sh', '-c', 'echo pid-$$; exec sleep 30']
  const pidOf = (s: string) => Number(/pid-(\d+)/.exec(s)?.[1])

  const hung = new WebSocket(url) // answers no ping
  let gone = false
  hung.onclose = () => void (gone = true)
  let hungOut = ''
  hung.onmessage = (e) => {
    const m = JSON.parse(String(e.data))
    if (m.type === 'pty.data') hungOut += atob(m.data)
  }
  await new Promise((r) => (hung.onopen = r))
  hung.send(JSON.stringify({ id: 1, op: 'pty.open', host: 'local', argv, cols: 80, rows: 24 }))

  const live = await connect(url)
  let out = ''
  await live.openPty(
    'local',
    argv,
    80,
    24,
    (d) => (out += new TextDecoder().decode(d)),
    () => {},
  )
  await until(() => pidOf(hungOut) && pidOf(out), 5000, 'both pids')
  await until(() => gone, 3000, 'the hung page closed')
  await until(() => !alive(pidOf(hungOut)), 3000, "the hung page's pty killed")
  await Bun.sleep(700)
  expect(alive(pidOf(out))).toBe(true)
  expect(live.connected()).toBe(true)
  live.disconnect()
  quick.kill('SIGKILL')
}, 20_000)

test('ws client: a socket accepted then closed at once counts as a failed attempt (backoff)', async () => {
  const flaky = Bun.serve({
    port: 0,
    fetch: (req, srv) => (srv.upgrade(req, { data: undefined }) ? undefined : new Response('no')),
    websocket: { open: (ws) => ws.close(), message() {} },
  })
  const opens = await counting(async () => {
    const c = createWsClient(`ws://127.0.0.1:${flaky.port}/`)
    await c.ready.catch(() => {})
    await Bun.sleep(150)
    c.disconnect()
  })
  void flaky.stop(true)
  expect(opens).toBeLessThanOrEqual(3) // at 0, 25 and 75 ms (25, 50 apart) in 150 ms; without the backoff ~6
})

test('ws client (remote): an upgrade refused (a device revoked while its socket was down) stops once /pair says no', async () => {
  const refusing = Bun.serve({ port: 0, fetch: () => new Response('forbidden', { status: 403 }) }) // what the page sees: 1006
  const url = `ws://127.0.0.1:${refusing.port}/ws`
  let pairs = true,
    revoked = 0,
    asked = 0
  const c = createWsClient(url, { token: 'tok', revoked: () => void revoked++, paired: async () => (asked++, pairs) })
  clients.push(c)
  await c.ready.catch(() => void c.reconnect()) // as main.tsx: keep retrying
  await until(() => asked >= 2, 5000, 'the question again') // the Mac away, the token fine: it keeps trying
  expect(revoked).toBe(0)
  pairs = false
  await until(() => revoked, 5000, 'the stop')
  const n = asked
  await Bun.sleep(600)
  expect([revoked, asked]).toEqual([1, n]) // stopped: no more tries, revoked once
  void refusing.stop(true)
})

test('serve ignores non-object frames and bad pty input', async () => {
  const ws = new WebSocket(s.url)
  await new Promise((r) => (ws.onopen = r))
  const got: any[] = []
  ws.onmessage = (e) => got.push(JSON.parse(e.data))
  const reply = async (id: number) => (await until(() => got.some((m) => m.id === id)), got.find((m) => m.id === id))
  ws.send(
    JSON.stringify({
      id: 1,
      op: 'pty.open',
      host: 'local',
      argv: ['sh', '-c', 'read x; echo got-$x'],
      cols: 80,
      rows: 24,
    }),
  )
  const { pty } = (await reply(1)).result
  for (const f of [
    'null',
    '5',
    '"x"',
    '[]',
    JSON.stringify({ op: 'pty.input', pty, data: 5 }),
    JSON.stringify({ op: 'pty.resize', pty, cols: 'a', rows: null }),
  ])
    ws.send(f)
  ws.send(JSON.stringify({ op: 'pty.input', pty, data: 'hi\n' }))
  await until(() => got.some((m) => m.type === 'pty.data' && atob(m.data).includes('got-hi')))
  ws.send(JSON.stringify({ id: 2, op: 'call', host: 'local', method: 'session.list', params: {} }))
  expect((await reply(2)).result).toEqual(expect.any(Array))
  ws.close()
  await Bun.sleep(50)
})

test('hosts, calls, live events, alias validation', async () => {
  const c = await connect(s.url)
  await until(() => c.hosts().length > 0)
  expect(c.hosts().map((h) => h.name)).toContain('local')
  const list = await c.call('local', 'session.list', {})
  expect(list.map((x) => x.id)).toContain(asSessionId('b004'))
  await expect(c.call('nope', 'session.list', {})).rejects.toThrow('unknown host nope')
  await expect(c.addHost('-oProxyCommand=x')).rejects.toThrow('invalid host alias')
  await expect(
    c.openPty(
      '-oProxyCommand=x',
      ['true'],
      80,
      24,
      () => {},
      () => {},
    ),
  ).rejects.toThrow('unknown host')

  const got: SessionEvent[] = []
  c.on((u) => u.type === 'event' && got.push(u.event))
  await c.call('local', 'session.events', { session: asSessionId('b004'), since: 0 })
  await c.call('local', 'session.send', { session: asSessionId('b004'), text: 'ping' })
  await until(() => got.some((e) => e.type === 'user' && e.text === 'ping'))
  c.disconnect()
})

test('editor.open: validates, builds argv (mock never spawns)', async () => {
  const c = await connect(s.url)
  await until(() => c.hosts().length > 0)
  await expect(c.openEditor('local', 'rel/dir')).rejects.toThrow('absolute')
  await expect(c.openEditor('local', '/x', undefined, 'vim' as 'code')).rejects.toThrow('unknown editor')
  await expect(c.openEditor('local', '/x', '../etc/passwd')).rejects.toThrow('escapes')
  await expect(c.openEditor('nope', '/x')).rejects.toThrow('unknown host')
  const r = await c.openEditor('server-1', '/srv/app', 'src/a.ts', 'code').catch((e) => e.message as string)
  if (typeof r === 'string') expect(r).toBe('code not found on PATH')
  else expect(r.argv).toEqual(['code', '--remote', 'ssh-remote+server-1', '/srv/app', '-g', '/srv/app/src/a.ts'])
  await expect(c.openEditor('local', '/x', undefined, 'custom', '  ')).rejects.toThrow('empty')
  const cu = await c.openEditor('server-1', '/my dir', 'a b.ts', 'custom', 'subl  --host={host} {file};rm {dir}')
  expect(cu.argv).toEqual(['subl', '--host=server-1', '/my dir/a b.ts;rm', '/my dir'])
  c.disconnect()
})

test('url.open: http(s) only, argv without a shell (mock never spawns)', async () => {
  const c = await connect(s.url)
  await expect(c.openUrl('javascript:alert(1)')).rejects.toThrow('refusing')
  await expect(c.openUrl('file:///etc/passwd')).rejects.toThrow('refusing')
  await expect(c.openUrl('not a url')).rejects.toThrow('invalid URL')
  const r = await c.openUrl('https://example.com/a b?q=1;rm -rf')
  expect(r.argv).toEqual([
    process.platform === 'darwin' ? 'open' : 'xdg-open',
    'https://example.com/a%20b?q=1;rm%20-rf',
  ])
  // No url: a bare browser through a remote host only (the host menu's Open a browser)
  await until(() => c.hosts().some((h) => h.name === 'server-1'))
  expect(await c.openUrl(undefined, { host: 'server-1' })).toEqual({ argv: [] })
  await expect(c.openUrl(undefined, { host: 'local' })).rejects.toThrow('invalid URL')
  // url.forward (a view's port for the app's iframe): a local one as is; a remote one forwards (forward.test), not in mock
  expect(await c.forwardPort('local', 4321)).toEqual({ port: 4321 })
  await expect(c.forwardPort('local', 0)).rejects.toThrow('invalid port')
  expect(await c.unforwardPort('local', 4321, 1)).toEqual({}) // none held: nothing to close
  c.disconnect()
})

test('pty: size, input, resize, exit code', async () => {
  const c = await connect(s.url)
  const run = async (argv: string[], cols: number, rows: number) => {
    let out = ''
    let code: number | undefined
    const dec = new TextDecoder()
    const pty = await c.openPty(
      'local',
      argv,
      cols,
      rows,
      (b) => (out += dec.decode(b, { stream: true })),
      (n) => (code = n),
    )
    return { pty, out: () => out, code: () => code }
  }
  const a = await run(['sh', '-c', 'stty size; read x; echo got-$x'], 90, 20)
  await until(() => a.out().includes('20 90'))
  a.pty.write('hi\n')
  await until(() => a.code() !== undefined)
  expect(a.out()).toContain('got-hi')
  expect(a.code()).toBe(0)

  const b = await run(['sh', '-c', 'read x; stty size; exit 3'], 80, 24)
  b.pty.resize(100, 30)
  await Bun.sleep(100) // resize and input are separate frames; keep them ordered for the shell
  b.pty.write('\n')
  await until(() => b.code() !== undefined)
  expect(b.out()).toContain('30 100')
  expect(b.code()).toBe(3)

  // The child must own the pty as its controlling terminal: SIGWINCH on resize, SIGINT on ctrl-c.
  const w = await run(['sh', '-c', "trap 'echo winch' WINCH; echo ready; while :; do sleep 0.1; done"], 80, 24)
  await until(() => w.out().includes('ready'))
  w.pty.resize(120, 35)
  await until(() => w.out().includes('winch'))
  w.pty.write('\x03')
  await until(() => w.code() !== undefined)
  expect(w.code()).toBe(130)
  c.disconnect()
})

test("host.add (mock): a second add of an alias in flight is refused, the first's block kept", async () => {
  const c = await connect(s.url)
  try {
    const raw = 'Host twice\n  HostName 10.0.0.8'
    const [a, b] = await Promise.allSettled([
      c.addHost('twice', () => {}, raw),
      c.addHost('twice', () => {}, 'Host twice\n  HostName 10.0.0.9'),
    ])
    expect(a.status).toBe('fulfilled')
    expect(b).toMatchObject({ status: 'rejected', reason: { message: 'twice is being added already' } })
    expect((await c.sshHost('twice')).raw).toBe(raw)
    await c.removeHost('twice')
  } finally {
    c.disconnect()
  }
})

test("ssh.host.check (mock): a check from a socket gone (a reload) never reaches the next UI's check of the same id", async () => {
  const old = await connect(s.url)
  void old.checkSsh({ alias: 'pi' }, () => {}).catch(() => {}) // id 1, still running when its page goes
  await Bun.sleep(50)
  old.disconnect()
  await Bun.sleep(50)
  const c = await connect(s.url)
  try {
    const steps: string[] = []
    expect(await c.checkSsh({ alias: 'pi' }, (x) => steps.push(`${x.step} ${x.state}`))).toBe(true) // id 1 as well
    expect(steps).toEqual([
      'resolve run',
      'resolve ok',
      'connect run',
      'connect ok',
      'platform run',
      'platform ok',
      'hostd run',
      'hostd ok',
      'admin run',
      'admin ok',
    ])
  } finally {
    c.disconnect()
  }
})

test('pty (mock): tmux and ssh never spawn; tmux new is a local shell', async () => {
  const c = await connect(s.url)
  await until(() => c.hosts().length > 1)
  let out = ''
  let code: number | undefined
  const dec = new TextDecoder()
  const pty = await c.openPty(
    'server-1',
    ['tmux', 'new', '-A', '-s', 'dd-mocktest', '-c', '/Users/me/code/demo'],
    80,
    24,
    (b) => (out += dec.decode(b, { stream: true })),
    (n) => (code = n),
  )
  await until(() => out.includes('[mock] tmux new'))
  const kids = (await Bun.$`pgrep -P ${s.p.pid}`.nothrow().text()).split('\n').filter(Boolean)
  const argvs = await Promise.all(kids.map((k) => Bun.$`ps -o command= -p ${k}`.nothrow().text()))
  expect(argvs.some((a) => /^sh\b/.test(a))).toBe(true)
  expect(argvs.filter((a) => /^(\S*\/)?(tmux|ssh)\b/.test(a))).toEqual([])
  pty.write('exit 4\n')
  await until(() => code !== undefined)
  expect(code).toBe(4)
  const has = await new Promise<number>(
    (res) => void c.openPty('local', ['tmux', 'has-session', '-t', 'dd-mocktest'], 80, 24, () => {}, res),
  )
  expect(has).toBe(1)
  c.disconnect()
})

test('host.add (mock): no ssh deploy, no hosts file; the host joins', async () => {
  const c = await connect(s.url)
  await until(() => c.hosts().length > 0)
  try {
    const logs: string[] = []
    await c.addHost('devbox', (l) => logs.push(l))
    expect(existsSync(sshMark)).toBe(false)
    expect(existsSync(join(home, 'duckdock', 'hosts'))).toBe(false) // XDG_CONFIG_HOME=home
    expect(logs.join('\n')).toContain('[mock]')
    await until(() => c.hosts().some((h) => h.name === 'devbox'))
    await c.removeHost('devbox')
  } finally {
    c.disconnect()
  }
})

test('ssh hosts (mock): aliases marked added, a block saved, a check streamed step by step to its failure', async () => {
  const c = await connect(s.url)
  try {
    const aliases = await c.sshAliases()
    expect(aliases.find((a) => a.alias === 'server-1')).toMatchObject({
      own: true,
      added: true,
      port: 2222,
      jump: 'bastion',
    })
    expect(aliases.find((a) => a.alias === 'pi')).toMatchObject({ own: false, added: false, port: 2201 })
    await expect(c.setSshHost('box', 'Host other')).rejects.toThrow()
    await c.setSshHost('box', 'Host box\n  HostName 10.0.0.2\n  IdentityFile ~/.ssh/id_rsa')
    expect(await c.sshHost('box')).toEqual({
      raw: 'Host box\n  HostName 10.0.0.2\n  IdentityFile ~/.ssh/id_rsa',
      own: true,
      bin: undefined,
    })
    expect((await c.sshHost('pi')).own).toBe(false)
    const steps: string[] = []
    expect(
      await c.checkSsh({ alias: 'box' }, (x) => steps.push(`${x.step} ${x.state}${x.why ? `: ${x.why}` : ''}`)),
    ).toBe(false)
    expect(steps).toEqual(['resolve run', 'resolve ok', 'connect run', 'connect fail: Permission denied (publickey).'])
    expect(existsSync(sshMark)).toBe(false)
  } finally {
    c.disconnect()
  }
})

test('ssh hosts (mock): two checks at once each get their own steps only', async () => {
  const c = await connect(s.url)
  try {
    await c.setSshHost('bad-key', 'Host bad-key\n  HostName 10.0.0.3\n  IdentityFile ~/.ssh/id_rsa')
    const a: string[] = [],
      b: string[] = []
    const [okA, okB] = await Promise.all([
      c.checkSsh({ alias: 'pi' }, (x) => a.push(`${x.step} ${x.state}`)),
      c.checkSsh({ alias: 'bad-key' }, (x) => b.push(`${x.step} ${x.state}`)),
    ])
    expect([okA, okB]).toEqual([true, false])
    expect(a.filter((x) => !x.endsWith('run'))).toEqual([
      'resolve ok',
      'connect ok',
      'platform ok',
      'hostd ok',
      'admin ok',
    ])
    expect(b.filter((x) => !x.endsWith('run'))).toEqual(['resolve ok', 'connect fail'])
  } finally {
    c.disconnect()
  }
})

test('ssh.host.check (mock): a check whose UI is gone is cancelled; its later steps never run', async () => {
  const c = await connect(s.url)
  try {
    const steps: string[] = [],
      ac = new AbortController(),
      t0 = performance.now()
    const ok = c.checkSsh({ alias: 'pi' }, (x) => steps.push(`${x.step} ${x.state}`), ac.signal)
    await until(() => steps.includes('connect run'))
    ac.abort()
    expect(await ok).toBe(false)
    expect(performance.now() - t0).toBeLessThan(800) // the mock's connect alone takes 812 ms
    await Bun.sleep(900)
    expect(steps).toEqual(['resolve run', 'resolve ok', 'connect run'])
  } finally {
    c.disconnect()
  }
})

test('host.add, ssh.host.set and host.rm of one alias run one at a time, in order', async () => {
  const c = await connect(s.url)
  try {
    const add = c.addHost('queued', () => {}, 'Host queued\n  HostName 10.0.0.8') // the mock's deploy: 200 ms
    await Bun.sleep(20)
    await c.removeHost('queued') // after the add, not during it: the host and its block both go
    await add
    expect(c.hosts().some((h) => h.name === 'queued')).toBe(false)
    expect((await c.sshHost('queued')).own).toBe(false)
  } finally {
    c.disconnect()
  }
})

test('host.add (mock): a failed deploy takes its new block back, or puts the one it replaced back; host.rm drops the block', async () => {
  const c = await connect(s.url)
  try {
    const failing = 'Host gone\n  HostName 10.0.0.4\n  IdentityFile ~/.ssh/id_rsa' // the mock's deploy fails for id_rsa
    await expect(c.addHost('gone', () => {}, failing)).rejects.toThrow('Permission denied')
    expect((await c.sshHost('gone').catch(() => ({ own: false }))).own).toBe(false) // New host takes the name again
    await c.setSshHost('kept', 'Host kept\n  HostName 10.0.0.5')
    await expect(
      c.addHost('kept', () => {}, 'Host kept\n  HostName 10.0.0.6\n  IdentityFile ~/.ssh/id_rsa'),
    ).rejects.toThrow()
    expect((await c.sshHost('kept')).raw).toBe('Host kept\n  HostName 10.0.0.5')
    await c.addHost('kept', () => {}, 'Host kept\n  HostName 10.0.0.7')
    await until(() => c.hosts().some((h) => h.name === 'kept'))
    await c.removeHost('kept')
    expect((await c.sshHost('kept')).own).toBe(false)
  } finally {
    c.disconnect()
  }
})

test('pty (mock): logins never run, the GitHub one included', async () => {
  const c = await connect(s.url)
  await until(() => c.hosts().length > 0)
  try {
    for (const kind of ['claude', 'gh'] as const) {
      let out = ''
      const dec = new TextDecoder()
      await new Promise(
        (res) =>
          void c.openPty(
            'local',
            loginCmd(kind, '/nonexistent/bin/' + kind),
            200,
            24,
            (b) => (out += dec.decode(b, { stream: true })),
            res,
          ),
      )
      expect([kind, out.includes('[mock]')]).toEqual([kind, true]) // the mock's echo, not the command
    }
  } finally {
    c.disconnect()
  }
}, 15000)

test("pty (mock): a login's page comes to the UI as an ask, not into its terminal; url.open answers it", async () => {
  const c = await connect(s.url)
  await until(() => c.hosts().length > 0)
  try {
    const asks: Extract<ClientUpdate, { type: 'openAsk' }>[] = [],
      ended: number[] = []
    c.on((u) => void (u.type === 'openAsk' ? asks.push(u) : u.type === 'ptyExit' && ended.push(u.pty)))
    let out = ''
    const dec = new TextDecoder()
    const done = new Promise(
      (res) =>
        void c.openPty(
          'server-1',
          loginCmd('claude'),
          200,
          24,
          (b) => (out += dec.decode(b, { stream: true })),
          res,
          true,
        ),
    )
    await until(() => asks.length > 0)
    const { url, pty } = asks[0]!
    expect(asks).toEqual([{ type: 'openAsk', host: 'server-1', pty, url: 'https://example.com/login/mock' }])
    expect(await c.openUrl(url, { pty })).toEqual({ argv: [] }) // through the host: that login's tunnel
    expect(await c.openUrl(url)).toEqual({ argv: [process.platform === 'darwin' ? 'open' : 'xdg-open', url] }) // my browser
    expect(ended).toEqual([])
    await done
    expect(ended).toEqual([pty]) // the app drops that login's asks still open
    expect(out).toContain('[mock] claude auth login')
    expect(out).not.toContain('1337;Duckdock')
    await expect(c.openUrl(url, { pty })).rejects.toThrow('the login has ended')
  } finally {
    c.disconnect()
  }
}, 15000)

test("a dropped socket ends the UI's PTYs: each one's ptyExit, so a login's open asks go", async () => {
  const c = await connect(s.url)
  await until(() => c.hosts().length > 0)
  const ended: number[] = []
  c.on((u) => void (u.type === 'ptyExit' && ended.push(u.pty)))
  let exit = 0
  await c.openPty(
    'server-1',
    loginCmd('claude'),
    200,
    24,
    () => {},
    (code) => void (exit = code),
    true,
  )
  c.disconnect()
  await until(() => ended.length > 0)
  expect(ended.length).toBe(1)
  expect(exit).toBe(-1)
})

test('links.set: Settings › Open links and the browser through the host land in the prefs file the TUI reads, and come back with the loadout', async () => {
  const c = await connect(s.url)
  const file = join(home, 'duckdock-mock', 'prefs.json')
  try {
    const got: Extract<ClientUpdate, { type: 'loadout' }>[] = []
    c.on((u) => void (u.type === 'loadout' && got.push(u)))
    await c.setLinks({ openLinks: 'system' })
    await until(() => got.some((u) => u.openLinks === 'system'))
    expect(readOpenLinks(file)).toBe('system')
    expect(got.at(-1)!.browserProfile).toBe('host') // the default
    expect(got.at(-1)!.browsers).toEqual(findBrowsers().map(({ id, name }) => ({ id, name }))) // this machine's, to pick from
    expect(got.at(-1)).toMatchObject({ version: VERSION, prefsFile: file }) // Settings › About
    await c.setLinks({ hostBrowser: 'brave', browserProfile: 'shared' })
    await until(() => got.at(-1)?.browserProfile === 'shared')
    expect(got.at(-1)).toMatchObject({ openLinks: 'system', hostBrowser: 'brave', browserProfile: 'shared' })
    expect(readHostBrowser(file)).toEqual({ browser: 'brave', profile: 'shared' })
    expect(readOpenLinks(file)).toBe('system') // one key set, the others kept
    await expect(c.setLinks({ openLinks: 'nope' as never })).rejects.toThrow('invalid openLinks')
    await expect(c.setLinks({ browserProfile: 'nope' as never })).rejects.toThrow('invalid browserProfile')
    await expect(c.setLinks({ hostBrowser: '../x' })).rejects.toThrow('invalid hostBrowser')
    expect(readHostBrowser(file).browser).toBe('brave')
    await c.setLinks({ labs: ['factory'] }) // Labs
    await until(() => got.at(-1)?.labs?.includes('factory'))
    expect(readLabs(file)).toEqual(['factory'])
    await expect(c.setLinks({ labs: ['nope'] as never })).rejects.toThrow('invalid labs')
    writeFileSync(file, JSON.stringify({ hostBrowser: 'typo', browserProfile: 'weird' })) // a hand edit: ignored
    expect(readHostBrowser(file)).toEqual({ browser: undefined, profile: 'host' })
    await c.setLinks({ openLinks: 'ask', browserProfile: 'host' })
  } finally {
    c.disconnect()
  }
})

test('trackers: set lands in trackers.json (0600), get and set answer without secrets; mock tickets list and view', async () => {
  const c = await connect(s.url)
  try {
    const file = join(home, 'duckdock-mock', 'trackers.json')
    const key = 'lin_api_serveSECRET789',
      token = 'ATATTserveJIRA000'
    expect(await c.tickets.config()).toEqual({ repos: {}, agents: 'relay' })
    const set = await c.tickets.configure({
      linear: { apiKey: key },
      jira: { site: 'https://acme.atlassian.net', email: 'me@acme.com', token },
    })
    expect(set).toEqual({
      linear: { set: true },
      jira: { site: 'https://acme.atlassian.net', email: 'me@acme.com', set: true },
      repos: {},
      agents: 'relay',
    })
    expect(JSON.stringify(await c.tickets.config())).not.toMatch(/SECRET|JIRA000/)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(file, 'utf8')).linear.apiKey).toBe(key)
    await expect(c.tickets.configure({ jira: { site: 'http://plain.example' } })).rejects.toThrow('https')
    expect(await c.tickets.configure({ linear: null })).not.toHaveProperty('linear')
    // Settings › Trackers › Repositories: its originKey as is, a whole entry per save (its jql kept), null deletes
    const before = await c.tickets.config()
    expect(
      (
        await c.tickets.configure({
          repos: { 'github.com/a/b': { tracker: 'jira', project: 'DD', jql: 'project = DD' } },
        })
      ).repos,
    ).toEqual({ 'github.com/a/b': { tracker: 'jira', project: 'DD', jql: 'project = DD' } })
    expect(
      (await c.tickets.configure({ repos: { 'github.com/a/b': { tracker: 'linear', team: 'ENG' } } })).repos,
    ).toEqual({ 'github.com/a/b': { tracker: 'linear', team: 'ENG' } })
    const after = await c.tickets.configure({ repos: { 'github.com/a/b': null } })
    expect(after).toEqual(before)
    expect((await c.tickets.test('jira')).user).toBe('Me (mock)')
    const l = await c.tickets.list('git@github.com:me/demo.git')
    expect(l.tickets.map((x) => x.key)).toContain('ENG-142')
    expect((await c.tickets.view('ENG-142')).ticket.title).toBe('Fix the login redirect loop')
  } finally {
    c.disconnect()
  }
})

test('devices (Settings › Devices): a code, the paired list, revoke, in remote.db beside the prefs', async () => {
  const c = await connect(s.url)
  try {
    const db = openDevices(join(home, 'duckdock-mock'))
    expect(await c.devices.list()).toEqual([])
    const at = Date.now(),
      a = await c.devices.pair('  iPhone  ')
    expect(a.code).toMatch(/^[A-HJKMNP-Z2-9]{8}$/)
    expect(a.expires).toBeGreaterThanOrEqual(at + CODE_MS)
    expect(db.pair(a.code, 'me@x')!.name).toBe('iPhone') // as the phone would, through serve --remote
    expect(db.pair((await c.devices.pair('')).code, 'me@x')!.name).toBe('device')
    const list = await c.devices.list(),
      d = list.find((x) => x.name === 'iPhone'),
      e = list.find((x) => x.name === 'device')
    expect(d).toMatchObject({ login: 'me@x', seen: null })
    await expect(c.devices.revoke('nope')).rejects.toThrow('no device nope')
    await c.devices.revoke(d!.id)
    expect([(await c.devices.list()).map((x) => x.id), db.valid(d!.id)]).toEqual([[e!.id], false])
    db.close()
    // Remote access (mock: the plist, on Linux the systemd unit, beside the prefs; no launchctl, systemctl or tailscale).
    const plist = join(
      home,
      'duckdock-mock',
      process.platform === 'linux' ? 'duckdock-remote.service' : 'dev.askrubberduck.duckdock.remote.plist',
    )
    expect((await c.devices.status()).on).toBe(false)
    expect((await c.devices.setOn(true)).on).toBe(true)
    expect(existsSync(plist)).toBe(true)
    expect((await c.devices.setOn(false)).on).toBe(false)
    expect(existsSync(plist)).toBe(false)
  } finally {
    c.disconnect()
  }
})

test('stdin EOF: serve exits and takes its children along', async () => {
  const t = await serve()
  const c = await connect(t.url)
  let pid = 0
  let out = ''
  await c.openPty(
    'local',
    ['sh', '-c', 'sleep 100 & echo bg=$!; sleep 100'],
    80,
    24,
    (b) => (out += new TextDecoder().decode(b)),
    () => {},
  )
  await until(() => /bg=\d+/.test(out))
  pid = Number(/bg=(\d+)/.exec(out)![1])
  const kids = (await Bun.$`pgrep -P ${t.p.pid}`.nothrow().text()).split('\n').filter(Boolean).map(Number)
  expect(kids.length).toBeGreaterThan(0)
  const t0 = Date.now()
  void t.p.stdin.end()
  await t.p.exited
  expect(Date.now() - t0).toBeLessThan(2000)
  await until(() => [...kids, pid].every((k) => !alive(k)), 100, 'the children gone').catch(() => {})
  for (const k of [...kids, pid]) expect(alive(k)).toBe(false)
})

test('workspace.move: runs in serve, progress as log frames, diverged as a result', async () => {
  const c = await connect(s.url)
  await until(() => c.hosts().length > 1)
  const w = await c.call('local', 'workspace.create', {
    project: asProjectId('p1'),
    mode: 'worktree',
    name: 'mv',
    branch: 'feat/mv',
  })
  const log: string[] = []
  const r = await c.moveWorkspace('local', 'server-1', { workspace: w.id, project: asProjectId('p5') }, (l) =>
    log.push(l),
  )
  expect(r).toMatchObject({
    workspace: { branch: 'feat/mv', movedFrom: { host: 'local', workspace: w.id } },
    missingSecrets: ['CODEX_API_KEY', 'GITHUB_TOKEN'],
  })
  expect(log).toContain('archiving on local…')
  await until(
    () =>
      !!c
        .hosts()
        .find((h) => h.name === 'local')
        ?.workspaces.find((x) => x.id === w.id)?.movedTo,
  )
  await c.call('local', 'workspace.remove', { id: w.id })
  const again = await c.call('local', 'workspace.create', {
    project: asProjectId('p1'),
    mode: 'worktree',
    branch: 'feat/mv',
  })
  expect(await c.moveWorkspace('local', 'server-1', { workspace: again.id, project: asProjectId('p5') })).toEqual({
    diverged: 'feat/mv',
  })
  const renamed = await c.moveWorkspace('local', 'server-1', {
    workspace: again.id,
    project: asProjectId('p5'),
    onDiverged: 'rename',
  })
  expect(renamed).toMatchObject({ workspace: { branch: 'feat/mv-moved-1' } })
  await expect(c.moveWorkspace('local', 'nope', { workspace: again.id, project: asProjectId('p5') })).rejects.toThrow(
    'unknown host nope',
  )
  c.disconnect()
})

test("loadout: the app's edit lands in the TUI's file; a TUI edit reaches the app", async () => {
  const file = join(home, 'duckdock-mock', 'prefs.json') // mock: under TMPDIR, never the user's config
  const got: (Slot[] | undefined)[] = []
  const c = createWsClient(s.url)
  clients.push(c)
  c.on((u) => void (u.type === 'loadout' && got.push(u.loadout)))
  await c.ready
  await until(() => got.length > 0)
  expect(got[0]).toBeUndefined() // never set: empty
  const app: Slot[] = [
    { agent: 'claude', model: 'opus', effort: 'high' },
    { agent: 'codex', model: 'gpt', fast: true },
  ]
  await c.setLoadout(app)
  expect(readLoadout(file)).toEqual(app) // what a TUI on this machine reads
  await expect(c.setLoadout([{ agent: 'vim', model: 'x' }] as never)).rejects.toThrow('invalid loadout')
  expect(readLoadout(file)).toEqual(app)
  await Bun.sleep(400)
  expect(got.length).toBe(1) // its own write is not echoed back
  const tui: Slot[] = [{ agent: 'opencode', model: 'a/b' }]
  writeLoadout(tui, file)
  await until(() => got.length === 2)
  expect(got[1]).toEqual(tui)
  await rm(file)
  await until(() => got.length === 3)
  await c.setLoadout([{ agent: 'codex', model: 'gpt', effort: '', fast: false, extra: 1 } as Slot])
  expect(readFileSync(file, 'utf8')).toBe(
    '{\n  "loadout": [\n    {\n      "agent": "codex",\n      "model": "gpt"\n    }\n  ]\n}\n',
  ) // normalized
})

test('dock.get: dock.json as the settings forms show it, or why it does not parse; sent again on connect and on every change; a take only into an empty one', async () => {
  const file = join(home, 'duckdock-mock', 'dock.json')
  const got: Extract<ClientUpdate, { type: 'dock' }>[] = []
  const c = await connect(s.url)
  c.on((u) => void (u.type === 'dock' && got.push(u)))
  try {
    expect(await c.getDock()).toEqual({ dock: {}, missing: true })
    mkdirSync(join(home, 'duckdock-mock'), { recursive: true })
    writeFileSync(file, '{}')
    expect(await c.getDock()).toEqual({ dock: {} }) // there, empty: not missing
    writeFileSync(file, JSON.stringify({ branchPrefix: 'x/' }))
    await until(() => got.some((g) => 'dock' in g && g.dock.branchPrefix === 'x/'))
    // A host's copy taken back: refused once the file has settings, which stay.
    await expect(c.setDock({ branchPrefix: 'host/' }, true)).rejects.toThrow('has app settings now')
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ branchPrefix: 'x/' })
    writeFileSync(file, '{ broken')
    await until(() => got.some((g) => 'error' in g))
    expect(got.at(-1)).toEqual({ type: 'dock', error: expect.stringContaining(`${file}: `) })
    expect(await c.getDock()).toEqual({ error: expect.stringContaining(`${file}: `) })
  } finally {
    await rm(file, { force: true })
    c.disconnect()
  }
})

// The self-update's tab is a pty on this Mac: it runs with the local hostd off.
test('pty.open on local runs with the local host off', async () => {
  const own = join(home, 'local-off')
  mkdirSync(own)
  const p = Bun.spawn(['bun', MAIN, 'serve'], {
    env: { ...env, HOME: own, XDG_CONFIG_HOME: own, DUCKDOCK_HOME: own, TMPDIR: own },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'inherit',
  })
  procs.push(p)
  const reader = p.stdout.getReader()
  let line = ''
  while (!line.includes('\n')) line += await more(reader, 'serve')
  reader.releaseLock()
  const { port, token } = JSON.parse(line) as { port: number; token: string }
  const c = await connect(`ws://127.0.0.1:${port}/?token=${token}`)
  await until(() => c.hosts().some((h) => h.name === 'local'))
  await c.enableHost('local', false)
  await until(() => !c.hosts().some((h) => h.name === 'local'))
  let code: number | undefined
  await c.openPty(
    'local',
    ['true'],
    80,
    24,
    () => {},
    (x) => (code = x),
  )
  await until(() => code !== undefined, 5000, 'the exit')
  expect(code).toBe(0)
  c.disconnect()
  p.kill('SIGKILL')
}, 20_000)
