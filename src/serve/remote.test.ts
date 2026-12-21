// serve --remote (mock hosts) with tailscale serve's header injected by hand: admission, pairing, the allowlist, the
// per-device state, revoke mid-connection, the CLI's LaunchAgent.
import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { ServerWebSocket } from 'bun'

import { item, stand } from '../client/lane-fixture.ts'
import { notServing } from '../client/look.ts'
import type { HostState } from '../client/types.ts'
import { createWsClient } from '../client/ws.ts'
import { setLang, t } from '../i18n/index.ts'
import { asWorkspaceId } from '../ids.ts'
import type { Result } from '../protocol.ts'
import { remoteStatus } from '../serve-schema.ts'
import { parse } from '../settings-schema.ts'
import { until } from '../test-hostd.ts'
import { nativeName, termName, tmuxAttach, tmuxKill, tmuxNew } from '../tmux.ts'
import { CODE_MS, openDevices } from './devices.ts'
import { nodeWhy, whyNotServed } from './front-tailscale.ts'
import type { Why } from './front.ts'
import { needsNow } from './push.ts'
import type { RemoteCause } from './remote-cli.ts'
import { MAIN, spawnServe } from './serve-fixture.ts'
import { errorFrame, Refused, REVOKED } from './wire.ts'

const home = await mkdtemp(join(tmpdir(), 'dd-remote-'))
const conf = join(home, 'duckdock-mock') // the mock's PREFS dir under TMPDIR=home: prefs.json and remote.db
const ORIGIN = 'https://mac.example.ts.net',
  LOGIN = 'me@example.com'
mkdirSync(conf, { recursive: true })
writeFileSync(join(conf, 'prefs.json'), JSON.stringify({ remotePort: 0, remoteOrigin: ORIGIN, remoteLogin: LOGIN }))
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
    headers: { 'Tailscale-User-Login': LOGIN, Origin: ORIGIN, ...h },
    body: JSON.stringify({ code }),
  })
async function paired(name = 'phone') {
  const r = await pair(devices.issue(name))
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
    headers: { 'Tailscale-User-Login': LOGIN, Origin: ORIGIN },
    protocols: ['duckdock', token],
  } as never)
  sockets.push(ws)
  const frames: Frame[] = []
  let closed: number | undefined
  ws.onmessage = (e) => frames.push(JSON.parse(String(e.data)))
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
// token admits its pages (tailscale login and token both, from the one origin), push follows it, revoke ends it all.
test('pair a device: its code, its token, its pages and push; revoke closes them and drops it', async () => {
  const ask = (h: Record<string, string> = {}) =>
    fetch(`${base}/pair`, { headers: { 'Tailscale-User-Login': LOGIN, ...h } })
  expect((await ask({ 'Tailscale-User-Login': '' })).status).toBe(403) // no tailnet login: the screen says so
  expect(await (await ask()).json()).toEqual({ node: 'mac', login: LOGIN, owner: true, paired: false })
  expect((await (await ask({ 'Tailscale-User-Login': 'guest@example.com' })).json()).owner).toBe(false)

  // POST /pair: one device per code, five minutes, the node owner's login only.
  const guest = devices.issue('pad')
  expect((await pair(guest, { 'Tailscale-User-Login': 'guest@example.com' })).status).toBe(403) // not the node owner
  expect((await pair(guest)).status).toBe(200)
  const code = devices.issue('pad')
  expect((await pair('WRONGONE')).status).toBe(403)
  expect((await pair(code)).status).toBe(200) // the wrong try left it
  const again = devices.issue('pad')
  expect((await pair(again, { Origin: 'https://evil.example' })).status).toBe(403)
  expect((await pair(devices.issue('pad'), { 'Tailscale-User-Login': '' })).status).toBe(403)
  const old = devices.issue('pad', Date.now() - CODE_MS - 1)
  expect((await pair(old)).status).toBe(403) // expired
  expect(devices.issue('x')).toMatch(/^[A-HJKMNP-Z2-9]{8}$/)
  const fine = devices.issue('phone')
  const r = await pair(fine.toLowerCase().replace(/(....)/, '$1-')) // typed loosely
  expect(r.status).toBe(200)
  const { device, token, name } = (await r.json()) as { device: string; token: string; name: string }
  expect(name).toBe('phone') // the paired screen names it
  expect(token).toMatch(/^[0-9a-f]{64}$/)
  expect((await pair(fine)).status).toBe(403) // reused
  expect(devices.list().find((d) => d.id === device)).toMatchObject({ name: 'phone', login: LOGIN })
  expect(readFileSync(join(conf, 'remote.db')).includes(Buffer.from(token))).toBe(false) // hashed

  // Its token still pairs, for its own login only.
  expect((await (await ask({ Authorization: `Bearer ${token}` })).json()).paired).toBe(true)
  expect(
    (await (await ask({ Authorization: `Bearer ${token}`, 'Tailscale-User-Login': 'guest@example.com' })).json())
      .paired,
  ).toBe(false) // another login's

  // Admission: tailscale login and device token both, from the one origin.
  const ok = { 'Tailscale-User-Login': LOGIN, Origin: ORIGIN, 'Sec-WebSocket-Protocol': `duckdock, ${token}` }
  expect(await upgrade({ ...ok, 'Tailscale-User-Login': undefined })).toBe(403) // no header: not through tailscale serve
  expect(await upgrade({ ...ok, 'Tailscale-User-Login': 'eve@example.com' })).toBe(403) // another tailnet login
  expect(await upgrade({ ...ok, 'Sec-WebSocket-Protocol': undefined })).toBe(403) // no token
  expect(await upgrade({ ...ok, 'Sec-WebSocket-Protocol': `duckdock, ${'0'.repeat(64)}` })).toBe(403) // not a device's
  expect(await upgrade({ ...ok, Origin: 'https://evil.example' })).toBe(403)
  expect(await upgrade({ ...ok, Origin: undefined })).toBe(403)
  expect(await upgrade(ok)).not.toBe(403)

  // Two pages of the device both get state.
  const [a, b] = [await connect(token), await connect(token)]
  for (const c of [a, b]) await until(() => c.frames.find((f) => f.type === 'state' && f.snapshot))

  // Push: a device subscribes to a push service only, and unsubscribes.
  expect((await a.rpc({ op: 'push.key' })).result.key).toMatch(/^[\w-]{87}$/) // 65 bytes
  const keys = { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22), lang: 'ru' }
  expect((await a.rpc({ op: 'push.subscribe', endpoint: 'https://127.0.0.1/x', ...keys })).error).toBe(
    "not a push service's endpoint",
  )
  expect((await a.rpc({ op: 'push.subscribe', endpoint: 'http://web.push.apple.com/x', ...keys })).error).toBe(
    "not a push service's endpoint",
  )
  expect((await a.rpc({ op: 'push.subscribe', endpoint: 'https://web.push.apple.com/x', ...keys })).result).toEqual({})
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
  await a.rpc({ op: 'push.subscribe', endpoint: 'https://fcm.googleapis.com/fcm/send/x', ...keys })
  expect(devices.subs().some((s) => s.device === device)).toBe(true)

  // Both pages get calls.
  const [ra, rb] = await Promise.all(
    [a, b].map((c) => c.rpc({ op: 'call', host: 'local', method: 'host.info', params: {} })),
  )
  expect([ra!.result, rb!.result]).toEqual([expect.anything(), expect.anything()])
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

// The page itself: tailnet only, under the CSP; the manifest is always there.
test('the page: tailnet only, under the CSP; its manifest, icons (DD-50) and service worker', async () => {
  expect((await fetch(`${base}/manifest.webmanifest`)).status).toBe(403)
  const m = await fetch(`${base}/manifest.webmanifest`, { headers: { 'Tailscale-User-Login': LOGIN } })
  expect(m.status).toBe(200)
  const man = await m.json()
  expect(man.display).toBe('standalone')
  // Installable (DD-50): every icon it names is served, a PNG of its size
  for (const i of [...man.icons, { src: '/icon-180.png', sizes: '180x180' }]) {
    const r = await fetch(`${base}${i.src}`, { headers: { 'Tailscale-User-Login': LOGIN } })
    expect(r.headers.get('content-type')).toBe('image/png')
    const b = new Uint8Array(await r.arrayBuffer()),
      v = new DataView(b.buffer)
    expect(`${v.getUint32(16)}x${v.getUint32(20)}`).toBe(i.sizes) // the IHDR's width and height
  }
  expect((await fetch(`${base}/icon-192.png`)).status).toBe(403)
  const csp = m.headers.get('content-security-policy')!
  expect(csp).toContain("default-src 'self'")
  expect(csp).toContain("frame-ancestors 'none'")
  expect(csp).toContain("connect-src 'self' wss://mac.example.ts.net")
  expect(csp).not.toContain("'unsafe-eval'")
  expect((await fetch(`${base}/%E0%A4%A`, { headers: { 'Tailscale-User-Login': LOGIN } })).status).toBe(404) // a bad escape
  const sw = await fetch(`${base}/sw.js`, { headers: { 'Tailscale-User-Login': LOGIN } })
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
  // A dock client's role: the hub's.
  await refused({ op: 'call', host: 'local', method: 'hub.answer', params: {} })
  await refused({ op: 'call', host: 'local', method: 'kit.pending', params: { from: 'server-1' } }) // a hub move's
  await refused({ op: 'call', host: 'local', method: 'library.wipe', params: {} }) // a vault erased
  for (const method of [
    'folders.pipe',
    'folders.join',
    'folders.dial',
    'folders.hub',
    'folders.allow',
    'folders.allowed',
    'folders.hosts',
  ])
    await refused({ op: 'call', host: 'local', method, params: {} }) // a folder's files, or who gets them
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
  for (const method of ['tracker.sync', 'tracker.offer', 'tracker.call', 'tracker.answer'])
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
  expect(on.stdout.toString()).toContain('remote access on, port 0, https://mac.example.ts.net')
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

test('nodeWhy and whyNotServed: each reason gives its why and its cause from the same input', () => {
  const ok = (out: unknown) => ({ ok: true, out: typeof out === 'string' ? out : JSON.stringify(out) })
  const certs = ok({ CertDomains: ['mac.example.ts.net'] })
  const proxy = (to: string) => ok(`https://mac.example.ts.net (tailnet only)\n|-- / proxy http://127.0.0.1:${to}`)
  const cases: [Why | undefined, string | undefined, RemoteCause | undefined][] = [
    [nodeWhy('Running', '', 'dd'), undefined, undefined],
    [nodeWhy('NeedsLogin', '', 'dd'), 'not signed in', { kind: 'login' }],
    [nodeWhy('NeedsMachineAuth', '', 'dd'), 'approve the device dd', { kind: 'approval', name: 'dd' }],
    [nodeWhy('Stopped', '', 'dd'), 'node is Stopped', { kind: 'node', text: 'Stopped' }],
    [nodeWhy(undefined, '', 'dd'), 'does not answer', { kind: 'node' }],
    [whyNotServed(ok({ CertDomains: null }), ok(''), 7787), 'HTTPS certificates are not enabled', { kind: 'https' }],
    [
      whyNotServed({ ok: false, out: 'tailscale not found' }, ok(''), 7787),
      'tailscale not found',
      { kind: 'node', text: 'tailscale not found' },
    ],
    [whyNotServed(certs, ok('No serve config'), 7787), 'tailscale serve --bg 7787', { kind: 'serve', port: 7787 }],
    [whyNotServed(certs, proxy('77870'), 7787), 'does not proxy', { kind: 'serve', port: 7787 }],
    [whyNotServed(certs, proxy('7787'), 7787), undefined, undefined],
  ]
  const got: unknown[] = cases.map(([w]) => w)
  expect(got).toEqual(
    cases.map(([, why, cause]) => (why === undefined ? undefined : { why: expect.stringContaining(why), cause })),
  )
})

test("a host panel's sign-in link that is not Tailscale's: the status still parses, no link or QR; a bad port refuses it", () => {
  const base = { on: true, running: true, port: 7787, own: {}, why: 'w' }
  const foreign = [
    { ...base, cause: { kind: 'login' as const }, login: 'javascript:alert(1)' },
    { ...base, cause: { kind: 'login' as const }, login: 'file:///etc/passwd' },
    { ...base, login: 'https://login.tailscale.com.evil.example/a/1' }, // a panel before 0.10.0: why and login alone
    { ...base, cause: { kind: 'login' as const }, login: 'https://hs.example.com/register/abc' }, // its own login server
  ]
  for (const s of foreign) {
    const st = parse(remoteStatus, s, 'box: status')
    expect([st.login, notServing(st)?.act]).toEqual([s.login, { kind: 'none' }])
  }
  // Turned off on a host with a custom login server: its answer parses, so the off holds.
  expect(parse(remoteStatus, { ...foreign[3], on: false, running: false }, 'box: status').on).toBe(false)
  for (const s of [
    { ...base, cause: { kind: 'serve', port: '7787; rm -rf ~' } },
    { ...base, port: 'x' },
    { ...base, port: 70000 },
  ])
    expect(() => parse(remoteStatus, s, 'box: status')).toThrow(/^box: status\b.* must be /)
  // A panel before 0.10.0 with Tailscale's link: its sign-in QR stays.
  const old = { ...base, login: 'https://login.tailscale.com/a/1a2b' }
  expect(notServing(parse(remoteStatus, old, 'box: status'))).toMatchObject({
    note: t('devices.access.login'),
    act: { kind: 'qr', url: old.login },
  })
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
    { decision: { typesafe: { url: x } } },
    { decision: { typesafe: { key: 'DUCKDOCK_JIRA_TOKEN' } } },
    { typesafe: { url: x } },
    { agents: null },
    { agents: { claude: null } },
    { decision: { typesafe: null } },
  ])
    await refused(setHost(patch))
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

// The push phrase's language is told again on each connect (main.tsx's up: pushLang), so one picked offline catches up.
test("a paired device's client: up on the first connect and again on each reconnect", async () => {
  const opened: ServerWebSocket<unknown>[] = []
  const fake = Bun.serve({
    port: 0,
    fetch: (req, srv) => (srv.upgrade(req) ? undefined : new Response('', { status: 400 })),
    websocket: { open: (ws) => void opened.push(ws), message() {} },
  })
  let ups = 0
  const app = createWsClient(`ws://127.0.0.1:${fake.port}/`, {
    token: 't',
    revoked() {},
    paired: async () => true,
    up: () => void ups++,
  })
  try {
    await app.ready
    await until(() => ups === 1)
    opened[0]!.close(1001, 'serve restarts') // the socket dropped: the client reconnects by itself
    await until(() => opened.length === 2 && ups === 2, 10_000, 'up on reconnect')
  } finally {
    void (app.disconnect(), fake.stop(true))
  }
}, 20_000)

test('a refusal reaches the app in its language (ws.ts), any other error as sent', async () => {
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
    setLang('ru')
    await expect(app.call('local', 'host.shutdown', {})).rejects.toMatchObject({
      kind: 'refused',
      message: t('devices.refused', { what: 'host.shutdown' }),
    })
    expect(t('devices.refused', { what: 'y' })).not.toContain('not allowed')
    await expect(app.call('local', 'x' as never, {} as never)).rejects.toThrow('boom')
  } finally {
    void (setLang('en'), app.disconnect(), fake.stop(true))
  }
})

test('one host that never answers factory.counts does not stop pushes of the others', async () => {
  const host = (name: string) => ({ name, connected: true, projects: [], workspaces: [], sessions: [] }) as HostState
  const list = { items: [item({ ...stand('proposed') })], decisions: [], lessons: [], projects: {} }
  const client = {
    hosts: () => [host('hung'), host('mac')],
    call: (h: string) =>
      h === 'hung' ? new Promise<never>(() => {}) : Promise.resolve(list as unknown as Result<'factory.counts'>),
  }
  const at = Date.now()
  expect([...(await needsNow(client as never, 200))]).toEqual([['mac', 1]])
  expect(Date.now() - at).toBeLessThan(1000)
})
