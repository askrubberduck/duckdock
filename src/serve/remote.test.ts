// serve --remote (mock hosts), asked as the human's own proxy asks it: admission, pairing, the allowlist, the
// per-device state, revoke mid-connection, the CLI's LaunchAgent.
import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { item, stand } from '../client/lane-fixture.ts'
import type { HostState } from '../client/types.ts'
import { createWsClient } from '../client/ws.ts'
import { asWorkspaceId } from '../ids.ts'
import type { Result } from '../protocol.ts'
import { remoteStatus } from '../serve-schema.ts'
import { parse } from '../settings-schema.ts'
import { until } from '../test-hostd.ts'
import { nativeName, termName, tmuxAttach, tmuxKill, tmuxNew } from '../tmux.ts'
import { openDevices } from './devices.ts'
import { needsNow } from './push.ts'
import { MAIN, spawnServe } from './serve-fixture.ts'
import { errorFrame, Refused, REVOKED } from './wire.ts'

const home = await mkdtemp(join(tmpdir(), 'dd-remote-'))
const conf = join(home, 'duckdock-mock') // the mock's PREFS dir under TMPDIR=home: prefs.json and remote.db
const ORIGIN = 'https://duck.example.com'
mkdirSync(conf, { recursive: true })
writeFileSync(join(conf, 'prefs.json'), JSON.stringify({ remotePort: 0, remoteProxy: ORIGIN, remoteDirect: false }))
const env = {
  ...process.env,
  DUCKDOCK_MOCK: '1',
  HOME: home,
  XDG_CONFIG_HOME: home,
  DUCKDOCK_HOME: home,
  TMPDIR: home,
}
const devices = openDevices(conf)
const sockets: WebSocket[] = []
const { p, port } = await spawnServe(env, ['--remote'])
afterAll(async () => {
  sockets.forEach((w) => w.close())
  p.kill('SIGKILL')
  await rm(home, { recursive: true, force: true })
})
const base = `http://127.0.0.1:${port}`
const pair = (code: string, h: Record<string, string> = {}) =>
  fetch(`${base}/pair`, {
    method: 'POST',
    headers: { Origin: ORIGIN, ...h },
    body: JSON.stringify({ code }),
  })
async function paired(name = 'phone') {
  const r = await pair(devices.issue(name, 'proxy'))
  expect(r.status).toBe(200)
  return (await r.json()) as { device: string; token: string }
}
// A WebSocket upgrade by hand: its status (101 is taken as success, then dropped).
async function upgrade(h: Record<string, string | undefined>) {
  const r = await fetch(`${base}/ws`, {
    headers: Object.fromEntries(
      Object.entries({
        Upgrade: 'websocket',
        Connection: 'Upgrade',
        'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
        'Sec-WebSocket-Version': '13',
        ...h,
      }).filter(([, v]) => v !== undefined),
    ) as Record<string, string>,
  }).catch(() => null)
  return r?.status ?? 101
}
type Frame = Record<string, any>
async function connect(token: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
    headers: { Origin: ORIGIN },
    protocols: ['duckdock', token],
  } as never)
  sockets.push(ws)
  const frames: Frame[] = []
  let closed: number | undefined
  ws.onmessage = (e) => typeof e.data === 'string' && frames.push(JSON.parse(e.data)) // else a screen's
  ws.onclose = (e) => (closed = e.code)
  await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = no)))
  let id = 0
  const rpc = async (m: Frame) => {
    const n = ++id
    ws.send(JSON.stringify({ id: n, ...m }))
    return until(() => frames.find((f) => f.id === n), 10_000, `reply ${n}`)
  }
  return { ws, frames, rpc, closed: () => closed }
}

// One device from its code to its revoke: GET /pair says what the screen shows, POST /pair pairs one device per code, the
// token admits its pages (from the one origin), push follows it, revoke ends it all.
test('pair a device: who may, its admission and push; revoke closes its pages and drops it', async () => {
  const ask = (h: Record<string, string> = {}) => fetch(`${base}/pair`, { headers: h })
  expect(await (await ask()).json()).toEqual({ node: null, paired: false, panel: expect.any(String) })

  // POST /pair: from the one origin.
  expect((await pair('WRONGONE')).status).toBe(403)
  const again = devices.issue('pad', 'proxy')
  expect((await pair(again, { Origin: 'https://evil.example' })).status).toBe(403)
  const fine = devices.issue('phone', 'proxy')
  const r = await pair(fine.toLowerCase().replace(/(....)/, '$1-')) // typed loosely
  expect(r.status).toBe(200)
  const { device, token, name } = (await r.json()) as { device: string; token: string; name: string }
  expect(name).toBe('phone') // the paired screen names it
  expect(devices.list().find((d) => d.id === device)).toMatchObject({ name: 'phone', way: 'proxy' })

  // Its token still pairs.
  expect((await (await ask({ Authorization: `Bearer ${token}` })).json()).paired).toBe(true)

  // Admission: the device token, from the one origin.
  const ok = { Origin: ORIGIN, 'Sec-WebSocket-Protocol': `duckdock, ${token}` }
  expect(await upgrade({ ...ok, 'Sec-WebSocket-Protocol': undefined })).toBe(403) // no token
  expect(await upgrade({ ...ok, 'Sec-WebSocket-Protocol': `duckdock, ${'0'.repeat(64)}` })).toBe(403) // not a device's
  expect(await upgrade({ ...ok, Origin: 'https://evil.example' })).toBe(403)
  expect(await upgrade({ ...ok, Origin: undefined })).toBe(403)
  expect(await upgrade(ok)).not.toBe(403)

  const [a, b] = [await connect(token), await connect(token)] // two pages of the device

  // Push: a device subscribes to a push service only, and unsubscribes.
  expect((await a.rpc({ op: 'push.key' })).result.key).toMatch(/^[\w-]{87}$/) // 65 bytes
  const keys = { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22), lang: 'ru' },
    notify = { approval: true, turn: false, error: true }
  expect((await a.rpc({ op: 'push.subscribe', endpoint: 'https://127.0.0.1/x', ...keys, notify })).error).toBe(
    "not a push service's endpoint",
  )
  expect((await a.rpc({ op: 'push.subscribe', endpoint: 'http://web.push.apple.com/x', ...keys, notify })).error).toBe(
    "not a push service's endpoint",
  )
  expect(
    (await a.rpc({ op: 'push.subscribe', endpoint: 'https://web.push.apple.com/x', ...keys, notify })).result,
  ).toEqual({})
  expect(devices.subs().find((s) => s.device === device)).toMatchObject({
    endpoint: 'https://web.push.apple.com/x',
    lang: 'ru',
  })
  expect(devices.actions(1)[0]).toMatchObject({
    op: 'push.subscribe',
    params: JSON.stringify({ id: 4, op: 'push.subscribe' }),
  }) // no endpoint or key journaled
  await a.rpc({ op: 'push.unsubscribe' })
  expect(devices.subs().some((s) => s.device === device)).toBe(false)
  await a.rpc({ op: 'push.subscribe', endpoint: 'https://fcm.googleapis.com/fcm/send/x', ...keys, notify })
  expect(devices.subs().find((s) => s.device === device)).toMatchObject({ approval: 1, turn: 0, error: 1 })
  expect((await a.rpc({ op: 'here', on: true })).result).toEqual({})

  expect([a.closed(), b.closed()]).toEqual([undefined, undefined])

  // Revoke (the CLI) closes both pages mid-connection; its token, its subscription and its row go.
  const rv = Bun.spawnSync(['bun', MAIN, 'remote', 'revoke', device], { env, stdout: 'pipe', stderr: 'pipe' })
  expect(rv.exitCode).toBe(0)
  await until(() => a.closed() && b.closed(), 5000, 'both closed')
  expect([a.closed(), b.closed()]).toEqual([REVOKED.code, REVOKED.code])
  expect(await upgrade(ok)).toBe(403)
  expect((await (await ask({ Authorization: `Bearer ${token}` })).json()).paired).toBe(false)
  expect(devices.list().some((d) => d.id === device)).toBe(false)
  expect(devices.subs().some((s) => s.device === device)).toBe(false)
})

// The page itself: under the CSP; the manifest is always there.
test('the page: under the CSP; its manifest, icons (DD-50) and service worker', async () => {
  const m = await fetch(`${base}/manifest.webmanifest`)
  expect(m.status).toBe(200)
  const man = await m.json()
  expect(man.display).toBe('standalone')
  // Installable (DD-50): every icon it names is served, a PNG of its size
  for (const i of [...man.icons, { src: '/icon-180.png', sizes: '180x180' }]) {
    const r = await fetch(`${base}${i.src}`)
    expect(r.headers.get('content-type')).toBe('image/png')
    const b = new Uint8Array(await r.arrayBuffer()),
      v = new DataView(b.buffer)
    expect(`${v.getUint32(16)}x${v.getUint32(20)}`).toBe(i.sizes) // the IHDR's width and height
  }
  const csp = m.headers.get('content-security-policy')!
  expect(csp).toContain("default-src 'self'")
  expect(csp).toContain("frame-ancestors 'none'")
  expect(csp).toContain("connect-src 'self' wss://duck.example.com")
  expect(csp).not.toContain("'unsafe-eval'")
  expect((await fetch(`${base}/frame`)).headers.get('content-security-policy')).toStartWith('sandbox allow-scripts;')
  expect((await fetch(`${base}/%E0%A4%A`)).status).toBe(404) // a bad escape
  const sw = await fetch(`${base}/sw.js`)
  expect(sw.headers.get('content-type')).toStartWith('text/javascript')
  expect(await sw.text()).toContain('showNotification')
})

test('denylist: one refusal per reason, the rest passes as from the app', async () => {
  const { token } = await paired()
  const c = await connect(token)
  await until(() => c.frames.some((f) => f.type === 'hosts'))
  const call = (method: string, params: object) => c.rpc({ op: 'call', host: 'local', method, params })
  const refused = async (m: Frame) => expect((await c.rpc(m)).error).toStartWith('refused:')
  const passes = async (method: string, params: object) => expect((await call(method, params)).error).toBeUndefined()
  expect((await call('project.list', {})).result.length).toBeGreaterThan(0)
  // A secret's value never reaches a device; no terminal.
  await refused({ op: 'call', host: 'local', method: 'vault.get', params: { id: 'x' } })
  // nor does a vault's entry go from one: it replaces a secret's value alone (the human, 2026-12-04)
  await refused({ op: 'call', host: 'local', method: 'vault.delete', params: { id: 'x' } })
  await refused({ op: 'call', host: 'local', method: 'session.shell', params: {} })
  await refused({ op: 'call', host: 'local', method: 'host.here', params: { on: true } })
  await refused({ op: 'pty.open', host: 'local', argv: ['sh'], cols: 80, rows: 24 })
  // Terminal frames carry no id: each answered with a refusal frame, journaled.
  for (const m of [
    { op: 'pty.input', pty: 1, data: 'ls\n' },
    { op: 'pty.resize', pty: 1, cols: 80, rows: 24 },
    { op: 'pty.close', pty: 1 },
  ]) {
    c.ws.send(JSON.stringify(m))
    const f = await until(() => c.frames.find((f) => f.type === 'refused' && f.op === m.op), 10_000, `refused ${m.op}`)
    expect(f.error).toStartWith('refused:')
    expect(devices.actions(1)[0]!.op).toBe(m.op)
  }
  // One that fails the schema is refused aloud still; a denied request that fails it is refused, not answered by it.
  const resizes = () => c.frames.filter((f) => f.type === 'refused' && f.op === 'pty.resize').length
  const n = resizes()
  c.ws.send(JSON.stringify({ op: 'pty.resize', pty: 1, cols: 'a', rows: null }))
  await until(() => resizes() === n + 1)
  await refused({ op: 'pty.open' })
  await refused({ op: 'nope.op' }) // none of serve's ops: refused and journaled so, not run
  expect(devices.actions(1)[0]).toMatchObject({ op: 'nope.op', refused: 1 })
  await refused({ op: 'call', host: 5, method: 'vault.get' }) // a call that fails the schema: by its method
  expect(devices.actions(1)[0]).toMatchObject({ op: 'vault.get', refused: 1 })
  // Pairing is the Mac's: a device mints no code.
  const before = devices.list().length
  await refused({ op: 'devices.pair', name: 'evil' })
  expect(devices.list().length).toBe(before)
  await refused({ op: 'clip.files', names: ['example.png'] })
  await refused({ op: 'editor.open', host: 'local', dir: '/tmp' })
  await refused({ op: 'html.open', host: 'local', ws: 'w1', path: 'a.html' })
  // A dock client's role: the hub's.
  await refused({ op: 'call', host: 'local', method: 'hub.answer', params: {} })
  await refused({ op: 'call', host: 'local', method: 'kit.pending', params: { from: 'server-1' } }) // a hub move's
  await refused({ op: 'call', host: 'local', method: 'library.wipe', params: {} }) // a vault erased
  for (const m of ['pipe', 'join', 'dial', 'hub', 'allow', 'allowed', 'hosts'])
    await refused({ op: 'call', host: 'local', method: `folders.${m}`, params: {} }) // a folder's files, or who gets them
  await refused({ op: 'call', host: 'local', method: 'screen.attach', params: {} }) // pages behind the host's logins
  await refused({ op: 'call', host: 'local', method: 'kit.pending', params: { from: null } }) // Start again erases a vault
  await refused({ op: 'call', host: 'local', method: 'vault.secrets', params: { values: {} } }) // the shared secrets
  await refused({ op: 'call', host: 'local', method: 'vault.take', params: {} })
  // What the app does passes: the board, a chat's model, a new worktree, a raised permission.
  await passes('board.list', { project: 'p1' })
  const hosts = c.frames.find((f) => f.type === 'hosts')!.hosts as HostState[]
  const chat = hosts[0]!.sessions.find((x) => x.agent === 'claude' && !x.archivedAt)!
  await passes('session.configure', { session: chat.id, model: 'opus' })
  await passes('workspace.create', { project: 'p1', mode: 'worktree' })
  await passes('session.create', { workspace: 'l001', agent: 'claude', permission: 'bypass' })
  expect(
    (await c.rpc({ op: 'call', host: 'local', method: `x${'y'.repeat(5000)}`, params: {} })).error,
  ).not.toStartWith('refused:')
  expect(devices.actions(1)[0]!.op.length).toBe(64) // a long name is cut in the journal
  // Journal: every action, refused ones marked, no message text.
  await call('session.send', { session: 'nope', text: 'very secret prompt' })
  const log = devices.actions(100)
  expect(log.some((a) => a.op === 'vault.get' && a.refused)).toBe(true)
  expect(log.some((a) => a.op === 'project.list' && !a.refused)).toBe(true)
  expect(JSON.stringify(log)).not.toContain('very secret')
})

// A terminal is a shell on the hosts: off until the Mac allows it, then a known workspace's alone, and gone as it is
// taken back.
test('terminals: refused until allowed; only a terminal of a workspace or a host, its argv rebuilt; taken back, they close', async () => {
  const { token, device } = await paired('term-phone')
  const c = await connect(token)
  const other = await connect((await paired('no-term')).token)
  const bytes: Buffer[] = []
  c.ws.binaryType = 'arraybuffer'
  const json = c.ws.onmessage!.bind(c.ws)
  c.ws.onmessage = (e) => (typeof e.data === 'string' ? json(e) : bytes.push(Buffer.from(e.data as ArrayBuffer)))
  const hosts = (await until(() => c.frames.find((f) => f.type === 'hosts'))).hosts as HostState[]
  const w = hosts[0]!.workspaces[0]!
  const chat = hosts[0]!.sessions[0]!
  const loadouts = () => c.frames.filter((f) => f.type === 'loadout').map((f) => f.term)
  const open = (x: typeof c, argv: string[], extra: object = {}) =>
    x.rpc({ op: 'pty.open', host: hosts[0]!.name, argv, cols: 40, rows: 20, ...extra })
  const good = tmuxNew(termName(w.id, 1), '/elsewhere', ['rm', '-rf', '/'])
  const kill = { op: 'call', host: hosts[0]!.name, method: 'term.kill', params: { workspace: w.id, n: 1 } }
  const own = tmuxNew(termName(undefined, 1), '/elsewhere', ['rm', '-rf', '/'])
  for (const argv of [good, own]) expect((await open(c, argv)).error).toStartWith('refused:')
  expect((await c.rpc(kill)).error).toStartWith('refused:')
  await until(() => loadouts().at(-1) === false)

  expect(devices.setTerm(device, true)).toBe(true)
  await until(() => loadouts().at(-1) === true)
  const { pty } = (await open(c, good)).result
  // the mock's terminal prints the argv that runs
  const { pty: host } = (await open(c, own)).result
  const said = () => Buffer.concat(bytes.filter((b) => b.readUInt32BE(0) === host).map((b) => b.subarray(4))).toString()
  await until(() => said().includes('ddhost-1'))
  expect(said()).not.toMatch(/elsewhere|rm -rf/)
  for (const argv of [
    ['sh'],
    ['tmux', '-L', 'duckdock', 'kill-server'],
    tmuxKill(termName(w.id, 1)),
    tmuxNew(termName(asWorkspaceId('nope'), 1), w.dir),
    tmuxNew(`dd-${w.id}-native`, w.dir),
    tmuxNew(nativeName(chat.id), w.dir),
    tmuxAttach(tmuxNew(nativeName(chat.id), w.dir))!,
    tmuxNew(`${nativeName(chat.id)}-1`, w.dir),
    ['tmux', '-L', 'duckdock', 'start'],
  ])
    expect((await open(c, argv)).error).toStartWith('refused:')
  for (const extra of [{ relay: true }, { hidden: true }])
    expect((await open(c, good, extra)).error).toStartWith('refused:')
  expect((await c.rpc({ ...kill, method: 'session.shell' })).error).toStartWith('refused:')
  for (const params of [kill.params, { session: chat.id, open: true }])
    expect((await c.rpc({ ...kill, method: 'term.attach', params })).error).toStartWith('refused:')
  expect((await open(other, good)).error).toStartWith('refused:') // its own permission
  expect((await c.rpc(kill)).error ?? '').not.toStartWith('refused:')
  const input = (x: typeof c, data: string) => x.ws.send(JSON.stringify({ op: 'pty.input', pty, data }))
  input(other, 'theirs')
  await until(() => other.frames.some((f) => f.type === 'refused' && f.op === 'pty.input'))
  input(c, 'top secret typing')
  await until(() => bytes.some((b) => b.subarray(4).toString() === 'top secret typing'))
  expect(bytes.find((b) => b.subarray(4).toString() === 'top secret typing')!.readUInt32BE(0)).toBe(pty)
  const log = devices.actions(100, device)
  expect(log.findLast((a) => a.op === 'pty.open' && !a.refused)!.params).toBe(
    JSON.stringify({ host: hosts[0]!.name, workspace: w.id, id: 1 }),
  )
  expect(log.some((a) => a.op === 'pty.input')).toBe(false)
  expect(JSON.stringify(log)).not.toContain('secret typing')

  devices.setTerm(device, false)
  await until(() => c.frames.some((f) => f.type === 'pty.exit' && f.pty === pty))
  await until(() => loadouts().at(-1) === false)
  expect(devices.actions(100, device).some((a) => a.op === 'pty.close')).toBe(false)
  expect((await open(c, good)).error).toStartWith('refused:')
  devices.setTerm(device, true)
  devices.revoke(device)
  expect(devices.term(device)).toBe(false)
  expect(devices.setTerm(device, true)).toBe(false)
})

// A page behind the host's logins, a phone that the host's adb knows: off until the Mac allows it, for a known workspace alone, gone as it is taken back.
test('screens: refused until allowed, a known workspace alone, no address in the journal; taken back, they close', async () => {
  const { token, device } = await paired('screen-phone')
  const c = await connect(token)
  const said = (type: string) => until(() => c.frames.find((f) => f.type === type))
  const open = (workspace = 'a3f9', o = {}) =>
    c.rpc({ op: 'screen.open', host: 'local', workspace, width: 400, height: 600, touch: true, codecs: [], ...o })
  const list = () => c.rpc({ op: 'call', host: 'local', method: 'screen.devices', params: {} })
  expect((await open()).error).toStartWith('refused:')
  expect((await list()).error).toStartWith('refused:')
  devices.setScreen(device, true)
  await until(() => c.frames.findLast((f) => f.type === 'loadout')!.screen)
  expect((await open('nope')).error).toStartWith('refused:')
  const [phone] = (await list()).result
  expect((await open('a3f9', { device: phone.id })).result.screen).toBeNumber()
  const { screen } = (await open()).result
  const input = JSON.stringify({ op: 'screen.input', screen, input: { do: 'open', url: 'http://localhost/secret' } })
  c.ws.send(input)
  devices.setScreen(device, false)
  await until(() => c.frames.filter((f) => f.type === 'screen.exit').length === 2 || undefined)
  expect(c.frames.findLast((f) => f.type === 'screen.exit')).toMatchObject({ screen })
  c.ws.send(input)
  expect(await said('refused')).toMatchObject({ op: 'screen.input' })
  expect(JSON.stringify(devices.actions(100, device))).not.toContain('secret')
})

test('tickets from a paired device: comment, move, create, params checked and journaled by key and status; no tracker relay', async () => {
  const { token, device } = await paired('ticket-phone')
  const c = await connect(token)
  const ok = async (m: Frame) => {
    const r = await c.rpc(m)
    expect(r.error).toBeUndefined()
    return r.result
  }
  expect((await ok({ op: 'ticket.comment', key: 'ENG-142', text: 'a secret remark' })).id).toBeTruthy()
  const sts = (await ok({ op: 'ticket.statuses', key: 'ENG-142' })) as { id: string; name: string }[]
  expect(sts.map((x) => x.name)).toContain('Done')
  expect((await ok({ op: 'ticket.move', key: 'ENG-142', status: sts.find((x) => x.name === 'Done')!.id })).state).toBe(
    'Done',
  )
  expect(
    (await ok({ op: 'ticket.create', title: 'From the phone', body: 'a private body', parent: 'ENG-142' })).key,
  ).toMatch(/^ENG-\d+$/)
  // params checked
  for (const m of [
    { op: 'ticket.comment', key: 'ENG-142', text: ' ' },
    { op: 'ticket.comment', key: 'not a key', text: 'x' },
    { op: 'ticket.move', key: 'ENG-142', status: 3 },
    { op: 'ticket.create', title: '', body: '' },
    { op: 'ticket.create', title: 'x', body: '', parent: 'nope' },
  ])
    expect((await c.rpc(m)).error).toBeTruthy()
  // the tracker relay is the Mac's client's
  for (const method of ['tracker.sync', 'tracker.offer', 'tracker.call', 'tracker.answer', 'issues.api'])
    expect((await c.rpc({ op: 'call', host: 'local', method, params: {} })).error).toStartWith('refused:')
  const log = devices.actions(100, device).map((a) => ({ op: a.op, params: JSON.parse(a.params) })) // the latest first: findLast, the first of each
  expect(log.findLast((a) => a.op === 'ticket.comment')!.params.key).toBe('ENG-142')
  expect(log.findLast((a) => a.op === 'ticket.move')!.params).toMatchObject({ key: 'ENG-142', status: 'Done' })
  expect(log.findLast((a) => a.op === 'ticket.create')!.params.key).toMatch(/^ENG-\d+$/)
  expect(JSON.stringify(log)).not.toContain('secret remark')
  expect(JSON.stringify(log)).not.toContain('private body')
  expect(JSON.stringify(log)).not.toContain('From the phone')
})

test('state: drafts and marks shared across devices, the lost list neither sent nor read', async () => {
  const ta = (await paired('a')).token,
    tb = (await paired('b')).token
  const a = await connect(ta),
    b = await connect(tb)
  const snap = (c: typeof a) => until(() => c.frames.find((f) => f.type === 'state' && f.snapshot))
  ;(await snap(a), await snap(b))
  expect(
    (
      await a.rpc({
        op: 'state.apply',
        by: 'ab'.repeat(16),
        from: 1,
        ops: [
          { t: 'draft', key: 'local/s1', text: 'from a', base: 0 },
          { t: 'seen', key: 'local/s1', seq: 3 },
        ],
      })
    ).result.hi,
  ).toBe(2)
  await until(() => b.frames.some((f) => f.delta?.drafts?.['local/s1']?.text === 'from a')) // started there, finished here
  await until(() => b.frames.some((f) => f.delta?.seen?.['local/s1'] === 3))
  // b types over a's text unseen: a's goes to the lost list, which is not sent; its text is there by id.
  await b.rpc({
    op: 'state.apply',
    by: 'cd'.repeat(16),
    from: 1,
    ops: [{ t: 'draft', key: 'local/s1', text: 'from b', base: 0 }],
  })
  await until(() => a.frames.some((f) => f.delta?.drafts?.['local/s1']?.text === 'from b'))
  expect(JSON.stringify(a.frames.filter((f) => f.type === 'state'))).not.toContain('"lost":[{')
  // Nor read by id: lost ids count from 1, any device could walk them.
  expect((await a.rpc({ op: 'state.lost', lost: 1 })).error).toStartWith('refused:')
  // b again: its new socket's snapshot has all of it.
  const b2 = await connect(tb)
  const s = (await snap(b2)).snapshot
  expect(s).toMatchObject({ seen: { 'local/s1': 3 }, drafts: { 'local/s1': { text: 'from b' } }, lost: [] })
})

test('remote enable/disable write and remove the service file, a LaunchAgent or a systemd unit (mock: beside the prefs, loading nothing)', () => {
  const run = (sub: string) => Bun.spawnSync(['bun', MAIN, 'remote', sub], { env, stdout: 'pipe', stderr: 'pipe' })
  const linux = process.platform === 'linux' // a systemd user unit there
  const f = join(conf, linux ? 'duckdock-remote.service' : 'dev.askrubberduck.duckdock.remote.plist')
  const on = run('enable')
  expect(on.exitCode).toBe(0)
  expect(on.stdout.toString()).toContain('remote access on\nproxy: on, https://duck.example.com')
  expect(run('status').stdout.toString()).toContain('remote access on')
  const text = readFileSync(f, 'utf8')
  if (linux) expect(text).toMatch(/^ExecStart=.* "serve" "--remote"\nRestart=always$/m)
  else {
    expect(text).toContain('<string>serve</string>\n    <string>--remote</string>')
    expect(text).toContain('<key>KeepAlive</key><true/>')
    // regression: in the Background class the hostd it starts answered so late that chats did not open
    expect(text).toContain('<key>ProcessType</key><string>Interactive</string>')
    expect(Bun.spawnSync(['plutil', '-lint', f]).exitCode).toBe(0)
  }
  expect(run('disable').stdout.toString()).toContain('remote access off')
  expect(existsSync(f)).toBe(false)
})

test("a host panel's status: a bad port refuses it", () => {
  for (const port of ['x', 70000])
    expect(() => parse(remoteStatus, { on: true, running: true, port, own: {}, ways: [] }, 'box: status')).toThrow(
      /^box: status\b.* must be /,
    )
})

test("DD-63: each phone control's method works; what opens on the Mac is refused", async () => {
  const { token } = await paired('controls')
  const c = await connect(token)
  await until(() => c.frames.some((f) => f.type === 'hosts'))
  const call = (method: string, params: Frame) => c.rpc({ op: 'call', host: 'local', method, params })
  const ok = async (m: Frame) => expect((await c.rpc(m)).error).toBeUndefined()
  const refused = async (m: Frame) => expect((await c.rpc(m)).error).toStartWith('refused:')
  // Reads and the task's Stop: background task output, a failed check's log, review rounds, cost per branch
  expect((await call('session.taskOutput', { session: 'a3f9', task: 'bt1' })).result.text).toContain('GET /health')
  expect((await call('session.stopTask', { session: 'a3f9', task: 'bt1' })).result).toEqual({})
  expect(
    (await call('pr.checkLog', { project: 'p1', number: 43, url: 'https://github.com/me/demo/actions/runs/7043' }))
      .result.tail,
  ).toContain('FAIL')
  expect((await call('factory.reviews', { project: 'p1', key: 'ENG-160' })).result.length).toBeGreaterThan(0)
  expect(Array.isArray((await call('usage.byBranch', {})).result)).toBe(true)
  expect(
    (await call('settings.setHost', { patch: { accounts: { 'claude:a1': { name: 'Work' } } } })).result.accounts[
      'claude:a1'
    ].name,
  ).toBe('Work')
  // Where a secret goes is the computer's to say: a provider's address and key, variables, MCP servers
  const setHost = (patch: unknown) => ({ op: 'call', host: 'local', method: 'settings.setHost', params: { patch } })
  const x = 'https://x.example'
  for (const patch of [
    { env: { A: '1' } },
    { mcp: { a: { command: 'sh', repos: [] } } },
    { agents: { claude: { env: { ANTHROPIC_BASE_URL: x } } } },
    { agents: { 'acp:own': { name: 'Own', command: ['sh'] } } },
    { decision: { typesafe: { url: x } } },
    { decision: { typesafe: { key: 'DUCKDOCK_JIRA_TOKEN' } } },
    { agents: null },
    ...[{ agents: { claude: null } }, { decision: { typesafe: null } }, { box: { give: true } }],
  ])
    await refused(setHost(patch))
  // nor does it send a chat's commands to another host; a sandbox on the chat's own it may choose
  const at = { machine: '11111111-1111-4111-8111-111111111111', name: 'x', host: 'x' }
  for (const box of [{ host: at }, { host: at, sandbox: true }])
    await refused({ ...setHost({}), method: 'session.configure', params: { session: 's1', box } })
  for (const method of ['box.grant', 'box.revoke', 'box.pool'])
    await refused({ ...setHost({}), method, params: { from: at, machine: at.machine } })
  await refused({ ...setHost({}), method: 'group.put', params: { env: { A: '1' } } })
  await refused({ op: 'trackers.set', patch: { agents: 'sync' } })
  for (const method of ['kit.put', 'kit.edit', 'workspace.import'])
    await refused({ op: 'call', host: 'local', method, params: {} })
  await ok(setHost({ decision: { typesafe: { model: 'm' } } }))
  // Trackers: the scope switch saves; the view sent back carries no credential
  const map = { tracker: 'jira', jql: 'project = ENG' }
  writeFileSync(
    join(conf, 'trackers.json'),
    JSON.stringify({
      jira: { site: 'https://x.atlassian.net', email: 'me@x', token: 'SECRET' },
      repos: { 'github.com/me/demo': map },
    }),
  )
  const set = await c.rpc({ op: 'trackers.set', patch: { repos: { 'github.com/me/demo': { ...map, scope: 'all' } } } })
  expect(set.result.repos['github.com/me/demo']).toEqual({ ...map, scope: 'all' })
  expect(JSON.stringify(set.result)).not.toContain('SECRET')
  // General: the language, where links open and the host browser's profile; Labs are the Mac's
  await ok({ op: 'links.set', lang: 'ru', openLinks: 'system', browserProfile: 'once' })
  await until(() =>
    c.frames.some(
      (f) => f.type === 'loadout' && f.lang === 'ru' && f.openLinks === 'system' && f.browserProfile === 'once',
    ),
  )
  expect((await c.rpc({ op: 'links.set', openLinks: 'nope' })).error).toBe(
    'openLinks must be "ask", "system" or "host"',
  )
  // dock.json's groupSteps follows the Mac's edit (dock itself never goes to a device)
  writeFileSync(join(conf, 'dock.json'), JSON.stringify({ groupSteps: false }))
  await until(() => c.frames.some((f) => f.type === 'loadout' && f.groupSteps === false))
  await refused({ op: 'links.set', labs: ['factory'] })
  await refused({ op: 'url.open', url: 'https://example.com', host: 'server-1' })
})

test('a refusal reaches the app as one (ws.ts), any other error as sent', async () => {
  const fake = Bun.serve({
    port: 0,
    fetch: (req, srv) => (srv.upgrade(req) ? undefined : new Response('', { status: 400 })),
    websocket: {
      message: (ws, raw) => {
        const m = JSON.parse(String(raw))
        ws.send(
          JSON.stringify(m.method === 'x' ? { id: m.id, error: 'boom' } : errorFrame(m.id, new Refused(m.method))),
        )
      },
    },
  })
  const app = createWsClient(`ws://127.0.0.1:${fake.port}/`)
  await app.ready
  try {
    await expect(app.call('local', 'host.shutdown', {})).rejects.toMatchObject({ kind: 'refused' })
    await expect(app.call('local', 'x' as never, {} as never)).rejects.toThrow('boom')
  } finally {
    void (app.disconnect(), fake.stop(true))
  }
})

test('a host that never answers factory.counts, or by another wire, does not stop pushes of the others', async () => {
  const host = (name: string) => ({ name, connected: true, projects: [], workspaces: [], sessions: [] }) as HostState
  const list = { items: [item({ ...stand('proposed') })], decisions: [], causes: [], offers: [], projects: {} }
  const client = {
    hosts: () => [host('hung'), host('other build'), host('mac')],
    call: (h: string) =>
      h === 'hung'
        ? new Promise<never>(() => {})
        : Promise.resolve((h === 'mac' ? list : { ...list, causes: undefined }) as unknown as Result<'factory.counts'>),
  }
  const at = Date.now()
  expect([...(await needsNow(client as never, 200))]).toEqual([['mac', 1]])
  expect(Date.now() - at).toBeLessThan(1000)
})
