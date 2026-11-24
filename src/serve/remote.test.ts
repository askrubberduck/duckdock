// serve --remote (mock hosts) with tailscale serve's header injected by hand: admission, pairing, the allowlist, the
// per-device state, revoke mid-connection, the CLI's LaunchAgent.
import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { ServerWebSocket } from 'bun'

import { item } from '../client/lane-fixture.ts'
import type { HostState } from '../client/types.ts'
import { createWsClient } from '../client/ws.ts'
import { setLang, t } from '../i18n/index.ts'
import type { Result } from '../protocol.ts'
import { more, until } from '../test-hostd.ts'
import { CODE_MS, openDevices, whyNotServed } from './devices.ts'
import { needsNow } from './push.ts'
import { errorFrame, Refused, REVOKED } from './wire.ts'

const MAIN = join(import.meta.dir, '../main.ts')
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
const p = Bun.spawn(['bun', MAIN, 'serve', '--remote'], { env, stdout: 'pipe', stderr: 'inherit' })
afterAll(async () => {
  sockets.forEach((w) => w.close())
  p.kill('SIGKILL')
  await rm(home, { recursive: true, force: true })
})
const reader = p.stdout.getReader()
let line = ''
while (!line.includes('\n')) line += await more(reader, 'serve --remote')
reader.releaseLock()
const { port } = JSON.parse(line) as { port: number }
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

test('admission: tailscale login and device token both, from the one origin', async () => {
  const { token } = await paired()
  const ok = { 'Tailscale-User-Login': LOGIN, Origin: ORIGIN, 'Sec-WebSocket-Protocol': `duckdock, ${token}` }
  expect(await upgrade({ ...ok, 'Tailscale-User-Login': undefined })).toBe(403) // no header: not through tailscale serve
  expect(await upgrade({ ...ok, 'Tailscale-User-Login': 'eve@example.com' })).toBe(403) // another tailnet login
  expect(await upgrade({ ...ok, 'Sec-WebSocket-Protocol': undefined })).toBe(403) // no token
  expect(await upgrade({ ...ok, 'Sec-WebSocket-Protocol': `duckdock, ${'0'.repeat(64)}` })).toBe(403) // not a device's
  expect(await upgrade({ ...ok, Origin: 'https://evil.example' })).toBe(403)
  expect(await upgrade({ ...ok, Origin: undefined })).toBe(403)
  expect(await upgrade(ok)).not.toBe(403)
  // The page itself: tailnet only, under the CSP; the manifest is always there.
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
})

test('pairing: one try per code, five minutes, the login recorded', async () => {
  const guest = devices.issue('pad')
  expect((await pair(guest, { 'Tailscale-User-Login': 'guest@example.com' })).status).toBe(403) // not the node owner
  expect((await pair(guest)).status).toBe(200) // the guest's try did not use it up
  const code = devices.issue('pad')
  expect((await pair('WRONGONE')).status).toBe(403)
  expect((await pair(code)).status).toBe(403) // the wrong try used it up
  const again = devices.issue('pad')
  expect((await pair(again, { Origin: 'https://evil.example' })).status).toBe(403)
  expect((await pair(devices.issue('pad'), { 'Tailscale-User-Login': '' })).status).toBe(403)
  const fine = devices.issue('pad')
  const r = await pair(fine.toLowerCase().replace(/(....)/, '$1-')) // typed loosely
  expect(r.status).toBe(200)
  const { device, token } = await r.json()
  expect(token).toMatch(/^[0-9a-f]{64}$/)
  expect((await pair(fine)).status).toBe(403) // reused
  expect(devices.list().find((d) => d.id === device)).toMatchObject({ name: 'pad', login: LOGIN })
  expect(readFileSync(join(conf, 'remote.db')).includes(Buffer.from(token))).toBe(false) // hashed
  const old = devices.issue('pad', Date.now() - CODE_MS - 1)
  expect((await pair(old)).status).toBe(403) // expired
  expect(devices.issue('x')).toMatch(/^[A-HJKMNP-Z2-9]{8}$/)
})

test('GET /pair: the node, the login asking, whether it may pair, whether its token still pairs', async () => {
  const ask = (h: Record<string, string> = {}) =>
    fetch(`${base}/pair`, { headers: { 'Tailscale-User-Login': LOGIN, ...h } })
  expect((await ask({ 'Tailscale-User-Login': '' })).status).toBe(403) // no tailnet login: the screen says so
  expect(await (await ask()).json()).toEqual({ node: 'mac', login: LOGIN, owner: true, paired: false })
  expect((await (await ask({ 'Tailscale-User-Login': 'guest@example.com' })).json()).owner).toBe(false)
  const { device, token, name } = (await paired('phone')) as { device: string; token: string; name: string }
  expect(name).toBe('phone') // the paired screen names it
  expect((await (await ask({ Authorization: `Bearer ${token}` })).json()).paired).toBe(true)
  expect(
    (await (await ask({ Authorization: `Bearer ${token}`, 'Tailscale-User-Login': 'guest@example.com' })).json())
      .paired,
  ).toBe(false) // another login's
  devices.revoke(device)
  expect((await (await ask({ Authorization: `Bearer ${token}` })).json()).paired).toBe(false)
  expect(devices.list().some((d) => d.id === device)).toBe(false)
})

test('allowlist: hostd methods and serve ops off it are refused, rights never raised', async () => {
  const { token } = await paired()
  const c = await connect(token)
  await until(() => c.frames.some((f) => f.type === 'hosts'))
  const refused = async (m: Frame) => expect((await c.rpc(m)).error).toStartWith('refused:')
  expect(
    (await c.rpc({ op: 'call', host: 'local', method: 'project.list', params: {} })).result.length,
  ).toBeGreaterThan(0)
  await refused({ op: 'call', host: 'local', method: 'host.shutdown', params: {} })
  await refused({ op: 'call', host: 'local', method: 'session.shell', params: {} })
  await refused({ op: 'call', host: 'local', method: 'board.read', params: {} }) // an agent's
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
  await refused({ op: 'host.add', alias: 'x' })
  await refused({ op: 'trackers.set', patch: {} })
  await refused({ op: 'url.open', url: 'https://example.com' })
  await refused({ op: 'dock.get' }) // the app layer's file is the Mac's settings forms'
  // Pairing and revoking are the Mac's (Settings › Devices): a device can neither mint a code nor list or revoke devices.
  const before = devices.list().length
  await refused({ op: 'devices.pair', name: 'evil' })
  await refused({ op: 'devices.list' })
  await refused({ op: 'devices.revoke', device: devices.list()[0]!.id })
  await refused({ op: 'remote.status' }) // nor turn remote access off
  await refused({ op: 'remote.set', on: false })
  expect(devices.list().length).toBe(before)
  await refused({ op: 'call', host: 'local', method: 'session.configure', params: { session: 's1', model: 'opus' } })
  // Plan mode on only: off, or with anything else, would raise the chat's rights.
  await refused({ op: 'call', host: 'local', method: 'session.configure', params: { session: 's1', plan: false } })
  await refused({
    op: 'call',
    host: 'local',
    method: 'session.configure',
    params: { session: 's1', plan: true, permission: 'bypass' },
  })
  expect(
    (await c.rpc({ op: 'call', host: 'local', method: 'session.configure', params: { session: 's1', plan: true } }))
      .error ?? '',
  ).not.toStartWith('refused:')
  await refused({ op: 'call', host: 'local', method: 'workspace.git', params: { id: 'a3f9', op: 'abort' } })
  await refused({ op: 'call', host: 'local', method: 'tracker.sync', params: {} })
  // Rights raised another way than permission: env, options, anything the app does not send.
  await refused({
    op: 'call',
    host: 'local',
    method: 'session.create',
    params: { workspace: 'a3f9', agent: 'claude', env: { NODE_OPTIONS: '--require /tmp/x.js' } },
  })
  await refused({
    op: 'call',
    host: 'local',
    method: 'session.create',
    params: { workspace: 'a3f9', agent: 'claude', options: { agent: 'x' } },
  })
  await refused({
    op: 'call',
    host: 'local',
    method: 'session.create',
    params: { workspace: 'a3f9', agent: 'claude', options: { outputStyle: 'x', agent: 'y' } },
  })
  expect(
    (
      await c.rpc({
        op: 'call',
        host: 'local',
        method: 'session.create',
        params: { workspace: 'a3f9', agent: 'claude', options: { outputStyle: 'Explanatory' } },
      })
    ).error ?? '',
  ).not.toStartWith('refused:')
  await refused({
    op: 'call',
    host: 'local',
    method: 'session.create',
    params: { workspace: 'a3f9', agent: 'claude', handoffFrom: 's1' },
  })
  // A project's plan-mode default kept: a device may turn plan on, never off (false) nor back to unset (null).
  await refused({
    op: 'call',
    host: 'local',
    method: 'session.create',
    params: { workspace: 'a3f9', agent: 'claude', plan: false },
  })
  await refused({
    op: 'call',
    host: 'local',
    method: 'session.create',
    params: { workspace: 'a3f9', agent: 'claude', plan: null },
  })
  expect(
    (
      await c.rpc({
        op: 'call',
        host: 'local',
        method: 'session.create',
        params: { workspace: 'a3f9', agent: 'claude', plan: true },
      })
    ).error ?? '',
  ).not.toStartWith('refused:')
  // A plan's hand-off is as its approval: plan off goes from a chat whose plan waits, else not; a new workspace only
  // as a worktree of the chat's.
  const call = (method: string, params: object) => c.rpc({ op: 'call', host: 'local', method, params })
  const src = (await call('session.create', { workspace: 'a3f9', agent: 'claude', plan: true })).result
  const off = () => call('session.create', { workspace: 'a3f9', agent: 'claude', plan: false, from: src.id })
  expect((await off()).error).toStartWith('refused:') // no plan waits yet
  await refused({
    op: 'call',
    host: 'local',
    method: 'session.create',
    params: { workspace: 'a3f9', agent: 'claude', from: 's1' },
  })
  await call('session.send', { session: src.id, text: 'plan the retry' })
  let handed: { error?: string } = { error: 'refused:' }
  for (let i = 0; i < 50 && handed.error?.startsWith('refused:'); i++) (await Bun.sleep(100), (handed = await off()))
  expect(handed.error ?? '').not.toStartWith('refused:')
  await refused({ op: 'call', host: 'local', method: 'workspace.create', params: { project: 'p1', mode: 'folder' } })
  await refused({ op: 'call', host: 'local', method: 'workspace.create', params: { project: 'p1', mode: 'worktree' } })
  await refused({
    op: 'call',
    host: 'local',
    method: 'workspace.create',
    params: { project: 'p2', mode: 'worktree', from: 'a3f9' },
  }) // a3f9 is p1's
  expect(
    (await call('workspace.create', { project: 'p1', mode: 'worktree', from: 'a3f9' })).error ?? '',
  ).not.toStartWith('refused:')
  // A message's attachments go through blobs, from a device too.
  for (const method of ['blob.write', 'blob.read'])
    expect((await call(method, { token: 'x', offset: 0, data: '' })).error ?? '').not.toStartWith('refused:')
  expect((await c.rpc({ op: 'call', host: 'local', method: `x${'y'.repeat(5000)}`, params: {} })).error).toStartWith(
    'refused:',
  )
  expect(devices.actions(1)[0]!.op.length).toBe(64) // a long name is cut in the journal
  // legacy (l001) is unsafe: its chats default to ask, so bypass is a raise; demo (a3f9) defaults to bypass.
  await refused({
    op: 'call',
    host: 'local',
    method: 'session.create',
    params: { workspace: 'l001', agent: 'claude', permission: 'bypass' },
  })
  expect(
    (
      await c.rpc({
        op: 'call',
        host: 'local',
        method: 'session.create',
        params: { workspace: 'l001', agent: 'claude', permission: 'ask' },
      })
    ).result.permission,
  ).toBe('ask')
  expect(
    (
      await c.rpc({
        op: 'call',
        host: 'local',
        method: 'session.create',
        params: { workspace: 'l001', agent: 'claude' },
      })
    ).result.permission,
  ).toBe('ask')
  expect(
    (
      await c.rpc({
        op: 'call',
        host: 'local',
        method: 'session.create',
        params: { workspace: 'a3f9', agent: 'claude', permission: 'bypass' },
      })
    ).result.permission,
  ).toBe('bypass')
  expect((await c.rpc({ op: 'trackers.get' })).error).toBeUndefined()
  // Journal: every action, refused ones marked, no message text.
  await c.rpc({
    op: 'call',
    host: 'local',
    method: 'session.send',
    params: { session: 'nope', text: 'very secret prompt' },
  })
  const log = devices.actions(100)
  expect(log.some((a) => a.op === 'host.shutdown' && a.refused)).toBe(true)
  expect(log.some((a) => a.op === 'project.list' && !a.refused)).toBe(true)
  expect(JSON.stringify(log)).not.toContain('very secret')
})

test('a device gets the hosts once, then a turn as row frames', async () => {
  const { token } = await paired('rows')
  const c = await connect(token)
  const state = () => c.frames.filter((f) => f.type === 'hosts' || f.type === 'host' || f.type === 'row')
  const snap = await until(() => state()[0])
  expect(snap.type).toBe('hosts')
  const chat = (snap.hosts as HostState[])[0]!.sessions.find(
    (x) => x.status === 'idle' && !x.archivedAt && !x.workspace.archivedAt,
  )!
  expect(
    (await c.rpc({ op: 'call', host: 'local', method: 'session.send', params: { session: chat.id, text: 'hi' } }))
      .error,
  ).toBeUndefined()
  await until(
    () => c.frames.some((f) => f.type === 'event' && f.event.session === chat.id && f.event.type === 'turn_end'),
    15_000,
  )
  const after = state().slice(1)
  expect(after.map((f) => f.seq)).toEqual(after.map((_, i) => snap.seq + 1 + i))
  expect(after.some((f) => f.type === 'hosts')).toBe(false)
  expect(after.filter((f) => f.type === 'row').length).toBeGreaterThan(3)
  c.ws.close()
})

test('tickets from a paired device: comment, move, create, params checked and journaled by key and status; no tracker config or credential change', async () => {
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
  // tracker config and credentials stay the Mac's
  await c
    .rpc({ op: 'trackers.set', patch: { linear: { apiKey: 'lin_evil' } } })
    .then((r) => expect(r.error).toStartWith('refused:'))
  await c.rpc({ op: 'trackers.test', tracker: 'linear' }).then((r) => expect(r.error).toStartWith('refused:'))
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

test("revoke closes the device's socket mid-connection", async () => {
  const { device, token } = await paired('lost')
  const c = await connect(token)
  expect((await c.rpc({ op: 'call', host: 'local', method: 'host.info', params: {} })).result).toBeDefined()
  const r = Bun.spawnSync(['bun', MAIN, 'remote', 'revoke', device], { env, stdout: 'pipe', stderr: 'pipe' })
  expect(r.exitCode).toBe(0)
  expect(await until(() => c.closed(), 5000, 'the close')).toBe(REVOKED.code)
  const ok = { 'Tailscale-User-Login': LOGIN, Origin: ORIGIN, 'Sec-WebSocket-Protocol': `duckdock, ${token}` }
  expect(await upgrade(ok)).toBe(403)
})

test('two pages of one device both get state and calls; revoking the device closes both', async () => {
  const { device, token } = await paired('two')
  const [a, b] = [await connect(token), await connect(token)]
  for (const c of [a, b]) await until(() => c.frames.find((f) => f.type === 'state' && f.snapshot))
  const [ra, rb] = await Promise.all(
    [a, b].map((c) => c.rpc({ op: 'call', host: 'local', method: 'host.info', params: {} })),
  )
  expect([ra!.result, rb!.result]).toEqual([expect.anything(), expect.anything()])
  expect([a.closed(), b.closed()]).toEqual([undefined, undefined])
  const r = Bun.spawnSync(['bun', MAIN, 'remote', 'revoke', device], { env, stdout: 'pipe', stderr: 'pipe' })
  expect(r.exitCode).toBe(0)
  await until(() => a.closed() && b.closed(), 5000, 'both closed')
  expect([a.closed(), b.closed()]).toEqual([REVOKED.code, REVOKED.code])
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
    expect(Bun.spawnSync(['plutil', '-lint', f]).exitCode).toBe(0)
  }
  expect(run('disable').stdout.toString()).toContain('remote access off')
  expect(existsSync(f)).toBe(false)
})

test('whyNotServed: no tailnet HTTPS certificates, then no serve config, else none', () => {
  const ok = (out: unknown) => ({ ok: true, out: typeof out === 'string' ? out : JSON.stringify(out) })
  const certs = ok({ CertDomains: ['mac.example.ts.net'] })
  expect(whyNotServed(ok({ CertDomains: null }), ok(''), 7787)).toContain('HTTPS certificates are not enabled')
  expect(whyNotServed({ ok: false, out: 'tailscale not found' }, ok(''), 7787)).toContain('tailscale not found')
  expect(whyNotServed(certs, ok('No serve config'), 7787)).toContain('tailscale serve --bg 7787')
  expect(
    whyNotServed(certs, ok('https://mac.example.ts.net (tailnet only)\n|-- / proxy http://127.0.0.1:77870'), 7787),
  ).toContain('does not proxy')
  expect(
    whyNotServed(certs, ok('https://mac.example.ts.net (tailnet only)\n|-- / proxy http://127.0.0.1:7787'), 7787),
  ).toBeUndefined()
})

test('push: the service worker served; a device subscribes to a push service only, unsubscribes, and revoke drops it', async () => {
  const sw = await fetch(`${base}/sw.js`, { headers: { 'Tailscale-User-Login': LOGIN } })
  expect(sw.headers.get('content-type')).toStartWith('text/javascript')
  expect(await sw.text()).toContain('showNotification')
  const { device, token } = await paired('push')
  const c = await connect(token)
  expect((await c.rpc({ op: 'push.key' })).result.key).toMatch(/^[\w-]{87}$/) // 65 bytes
  const keys = { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22), lang: 'ru' }
  expect((await c.rpc({ op: 'push.subscribe', endpoint: 'https://127.0.0.1/x', ...keys })).error).toBe(
    "not a push service's endpoint",
  )
  expect((await c.rpc({ op: 'push.subscribe', endpoint: 'http://web.push.apple.com/x', ...keys })).error).toBe(
    "not a push service's endpoint",
  )
  expect((await c.rpc({ op: 'push.subscribe', endpoint: 'https://web.push.apple.com/x', ...keys })).result).toEqual({})
  expect(devices.subs().find((s) => s.device === device)).toMatchObject({
    endpoint: 'https://web.push.apple.com/x',
    lang: 'ru',
  })
  expect(devices.actions(1)[0]).toMatchObject({
    op: 'push.subscribe',
    params: JSON.stringify({ id: 4, op: 'push.subscribe' }),
  }) // no endpoint or key journaled
  await c.rpc({ op: 'push.unsubscribe' })
  expect(devices.subs().some((s) => s.device === device)).toBe(false)
  await c.rpc({ op: 'push.subscribe', endpoint: 'https://fcm.googleapis.com/fcm/send/x', ...keys })
  devices.revoke(device)
  expect(devices.subs().some((s) => s.device === device)).toBe(false)
})

test("DD-63: each phone control's method works, narrowed; what opens on the Mac or a host is refused", async () => {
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
    (await call('pr.checkLog', { project: 'p1', url: 'https://github.com/me/demo/actions/runs/1' })).result.tail,
  ).toContain('FAIL')
  expect((await call('factory.reviews', { project: 'p1', key: 'ENG-160' })).result.length).toBeGreaterThan(0)
  expect(Array.isArray((await call('usage.byBranch', {})).result)).toBe(true)
  // Account rename: names only, never the rest of the host's settings
  expect(
    (await call('settings.setHost', { patch: { accounts: { 'claude:a1': { name: 'Work' } } } })).result.accounts[
      'claude:a1'
    ].name,
  ).toBe('Work')
  await ok({
    op: 'call',
    host: 'local',
    method: 'settings.setHost',
    params: { patch: { accounts: { 'claude:a1': null } } },
  })
  await refused({ op: 'call', host: 'local', method: 'settings.setHost', params: { patch: { env: { X: '1' } } } })
  await refused({
    op: 'call',
    host: 'local',
    method: 'settings.setHost',
    params: { patch: { accounts: { 'claude:a1': { name: 'x' } }, shell: '/tmp/x' } },
  })
  await refused({
    op: 'call',
    host: 'local',
    method: 'settings.setHost',
    params: { patch: { accounts: { 'claude:a1': { name: 'x', env: {} } } } },
  })
  // Work board's scope: a mapped repo's scope only; no credential, no new or other map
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
  await ok({ op: 'trackers.set', patch: { repos: { 'github.com/me/demo': map } } }) // back to the default
  await refused({ op: 'trackers.set', patch: { jira: { token: 'evil' } } })
  await refused({ op: 'trackers.set', patch: { agents: 'sync' } })
  await refused({ op: 'trackers.set', patch: { repos: { 'github.com/me/demo': { ...map, jql: 'project = OTHER' } } } })
  await refused({ op: 'trackers.set', patch: { repos: { 'github.com/me/demo': null } } })
  await refused({ op: 'trackers.set', patch: { repos: { 'github.com/me/new': { tracker: 'jira', scope: 'all' } } } })
  await refused({ op: 'trackers.set', patch: { repos: JSON.parse('{"__proto__": {"scope": "all"}}') } }) // an own key, as the wire carries it
  expect(JSON.parse(readFileSync(join(conf, 'trackers.json'), 'utf8')).jira.token).toBe('SECRET')
  // Link options: where links open and the host browser's profile; no labs
  await ok({ op: 'links.set', openLinks: 'system', browserProfile: 'once' })
  await until(() =>
    c.frames.some((f) => f.type === 'loadout' && f.openLinks === 'system' && f.browserProfile === 'once'),
  )
  expect((await c.rpc({ op: 'links.set', openLinks: 'nope' })).error).toBe('invalid openLinks')
  await refused({ op: 'links.set', labs: ['remote'] })
  // What opens on the Mac or a host: hidden in the app, refused here
  await refused({ op: 'editor.open', host: 'local', dir: '/tmp' })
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
  const list = { items: [item({ state: 'proposed' })], decisions: [], lessons: [], admission: {} }
  const client = {
    hosts: () => [host('hung'), host('mac')],
    call: (h: string) =>
      h === 'hung' ? new Promise<never>(() => {}) : Promise.resolve(list as unknown as Result<'factory.counts'>),
  }
  const at = Date.now()
  expect([...(await needsNow(client as never, 200))]).toEqual([['mac', 1]])
  expect(Date.now() - at).toBeLessThan(1000)
})
