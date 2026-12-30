// The panel over WebRTC: serve --remote with both ways on (mock hosts) and serve --rtc in front of it, each its own
// process, and pages that connect as a browser does, with werift for the browser.
import { afterAll, expect, spyOn, test } from 'bun:test'
import { createSocket } from 'node:dgram'
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { constants, inflateRawSync } from 'node:zlib'

import { parseMessage, RTCPeerConnection } from 'werift'

import { directBoot } from '../../app/direct.tsx'
import { qr } from '../../app/qr.ts'
import { writePrefs } from '../../client/prefs.ts'
import { askMachine, type Away, FAR, rtcSocket, type SocketLike } from '../../client/rtc-socket.ts'
import { createWsClient } from '../../client/ws.ts'
import type { WayId } from '../../lib/client-choices.ts'
import { ALIVE } from '../../protocol.ts'
import { callMac, relayUrl, roomOf } from '../../protocol/relay-wire.ts'
import {
  BIN,
  control,
  CTL,
  FIN,
  machineAnswer,
  machineUfrag,
  piece,
  PIECE,
  readInvite,
  SCREEN_CHANNEL,
  type Told,
  writeInvite,
  Z,
} from '../../protocol/rtc-wire.ts'
import type { FromPhone, ToPhone } from '../../schema/relay.ts'
import type { RtcAsk } from '../../schema/serve.ts'
import { until } from '../../test-hostd.ts'
import { spawnServe } from '../serve-fixture.ts'
import { REVOKED } from '../wire.ts'
import { openDevices } from './devices.ts'
import { doubtOf } from './front-proxy.ts'
import { APP_ORIGIN } from './front-rtc.ts'
import { panelSocket } from './panel-socket.ts'
import { relayFixture } from './relay-fixture.ts'

const home = await mkdtemp(join(tmpdir(), 'dd-rtc-'))
const conf = join(home, 'duckdock-mock') // the mock's PREFS dir under TMPDIR=home
mkdirSync(conf, { recursive: true })
const OWN = 'https://duck.example.com'
writeFileSync(
  join(conf, 'prefs.json'),
  JSON.stringify({
    remotePort: 0,
    remoteProxy: OWN,
  }),
)
const env = {
  ...process.env,
  DUCKDOCK_MOCK: '1',
  HOME: home,
  XDG_CONFIG_HOME: home,
  DUCKDOCK_HOME: home,
  TMPDIR: home,
}
const service = await relayFixture()
FAR.host = service.host
const devices = openDevices(conf)
const panel = await spawnServe(env, ['--remote'])
const rtc = await spawnServe(env, ['--rtc', String(panel.ports.rtc), '0'])
const pcs: RTCPeerConnection[] = []
afterAll(async () => {
  await Promise.all(pcs.map((pc) => pc.close()))
  rtc.p.kill('SIGKILL')
  panel.p.kill('SIGKILL')
  await service.stop()
  await rm(home, { recursive: true, force: true })
})

// A browser's RTCPeerConnection as a global. By a variable: its types would change the DOM's for all of src.
const BROWSER: string = 'werift/polyfill'
const browser = async () => (await import(BROWSER)).installPolyfill({ mediaRegister: [] })

type Frame = Record<string, any>
// rude: it sends messages past the machine's max-message-size.
async function page(fingerprint = rtc.fingerprint, rude = false) {
  const pc = new RTCPeerConnection({ iceServers: [], iceUseIpv6: false })
  pcs.push(pc)
  const ch = pc.createDataChannel('duckdock')
  await pc.setLocalDescription(await pc.createOffer())
  const told: Told[] = [],
    frames: Frame[] = []
  let parts: Buffer[] = []
  ch.onMessage.subscribe((m) => {
    const b = Buffer.from(m)
    if (b[0]! & CTL) return void told.push(JSON.parse(b.toString('utf8', 1)))
    parts.push(b.subarray(1))
    if (!(b[0]! & FIN)) return
    frames.push(JSON.parse(Buffer.concat(parts).toString()))
    parts = []
  })
  const sdp = machineAnswer(pc.localDescription!.sdp, { addrs: ['127.0.0.1'], port: rtc.port, fingerprint })
  await pc.setRemoteDescription({ type: 'answer', sdp: rude ? sdp.replace(/(max-message-size:)\d+/, '$10') : sdp })
  const ask = async (m: RtcAsk) => {
    const n = told.length
    ch.send(Buffer.from(control(m)))
    return until(() => told[n], 5000, `the answer to ${m.op}`)
  }
  const send = (m: Frame) => {
    const b = Buffer.from(JSON.stringify(m))
    for (let i = 0; i < b.length; i += PIECE)
      ch.send(Buffer.from(piece(i + PIECE >= b.length ? FIN : 0, b.subarray(i, i + PIECE))))
  }
  const opened = () => until(() => ch.readyState === 'open', 5000, 'the channel')
  return { pc, ch, told, frames, ask, send, opened }
}

test('a page pairs, opens the panel and is revoked, a second one beside it, all on one UDP port', async () => {
  const a = await page()
  await a.opened()
  expect(await a.ask({ op: 'who' })).toMatchObject({ status: 200, body: { paired: false } })
  const code = devices.issue('phone', 'rtc')
  expect(await a.ask({ op: 'pair', code: 'WRONGONE' })).toMatchObject({ op: 'pair', status: 403 })
  const paired = (await a.ask({ op: 'pair', code })) as { status: number; body: { device: string; token: string } }
  expect(paired.status).toBe(200)
  const { device, token } = paired.body
  expect(await a.ask({ op: 'who', token })).toMatchObject({ body: { paired: true } })

  const b = await page()
  await b.opened()
  for (const p of [a, b]) {
    expect(await p.ask({ op: 'open', token })).toMatchObject({ op: 'open', port: rtc.port })
    await until(() => p.frames.some((f) => f.type === 'hosts' && f.hosts.length), 5000, 'the hosts')
    // A message of many pieces reaches the panel whole: its answer names the request.
    p.send({ id: 7, op: 'nope', pad: 'x'.repeat(1 << 20) })
    expect(await until(() => p.frames.find((f) => f.id === 7), 5000, 'the answer')).toMatchObject({ kind: 'refused' })
  }
  devices.revoke(device)
  for (const p of [a, b])
    expect(await until(() => p.told.find((m) => m.op === 'close'), 5000, 'the close')).toMatchObject(REVOKED)
}, 30_000)

test('each way has its own door: a device gets in by the one it paired by, whatever its request says', async () => {
  const { rtc: direct, proxy } = panel.ports as Record<WayId, number>
  const who = async (port: number, token: string) =>
    (await fetch(`http://127.0.0.1:${port}/pair`, { headers: { Authorization: `Bearer ${token}` } })).json()
  const pair = (port: number, origin: string, way: WayId) =>
    fetch(`http://127.0.0.1:${port}/pair`, {
      method: 'POST',
      headers: { Origin: origin },
      body: JSON.stringify({ code: devices.issue('phone', way) }),
    })
  const a = (await (await pair(proxy, OWN, 'proxy')).json()) as { device: string; token: string },
    b = (await (await pair(direct, APP_ORIGIN, 'rtc')).json()) as { device: string; token: string }
  const ways = new Map(devices.list().map((d) => [d.id, d.way]))
  expect([ways.get(a.device), ways.get(b.device)]).toEqual(['proxy', 'rtc'])
  expect(await who(direct, b.token)).toMatchObject({ paired: true })
  expect(await who(direct, a.token)).toMatchObject({ paired: false })
  expect((await pair(direct, OWN, 'rtc')).status).toBe(403) // the other way's page
  expect((await pair(proxy, APP_ORIGIN, 'proxy')).status).toBe(403)
  expect((await pair(direct, APP_ORIGIN, 'proxy')).status).toBe(403) // a code for the other way
  expect((await pair(proxy, OWN, 'rtc')).status).toBe(403)
  // The internet reaches the human's own proxy: no name is told.
  expect(await who(proxy, b.token)).toMatchObject({ node: null, paired: false })
  const own = await who(proxy, a.token),
    at = `http://127.0.0.1:${proxy}`
  expect(own).toMatchObject({ paired: true })
  expect(await doubtOf(at, own.panel)).toBeUndefined()
  expect(await doubtOf(at, 'another panel')).toEqual({ kind: 'other', text: 'HTTP 200' })
  expect(await doubtOf('http://127.0.0.1:1')).toEqual({ kind: 'silent' })
  const p = await page()
  await p.opened()
  expect(await p.ask({ op: 'open', token: a.token })).toMatchObject({ op: 'close', code: 1006 })
})

test('refused: another certificate, a screen before the login, a long first message', async () => {
  const wrong = await page('A'.repeat(43))
  await until(() => wrong.pc.connectionState === 'failed', 10_000, 'the failed handshake')
  expect(wrong.ch.readyState).not.toBe('open')

  const long = await page()
  await long.opened()
  const early = long.pc.createDataChannel(SCREEN_CHANNEL)
  await until(() => early.readyState === 'closed', 5000, 'no screen before the login')
  long.ch.send(Buffer.from(piece(CTL | FIN, Buffer.alloc(5000, 32))))
  expect(await until(() => long.told[0], 5000, 'the close')).toMatchObject({ op: 'close', code: 1002 })
}, 40_000)

test('the app over it: its client connects by the QR, asks a host, comes back after a loss, is told of a revoke; its page keeps the machine and its token from other links', async () => {
  await browser()
  const code = devices.issue('', 'rtc')
  const invite = {
    fingerprint: rtc.fingerprint,
    port: rtc.port,
    code,
    addrs: ['127.0.0.1', '10.0.0.7', 'fd7a:115c::a1'],
  }
  const machine = readInvite(writeInvite(invite))!
  expect(machine).toEqual({ ...invite, addrs: ['127.0.0.1', '10.0.0.7', 'fd7a:115c:0:0:0:0:0:a1'] })
  const text = writeInvite(invite)
  expect(qr(`https://app.duckdock.dev/#p=${text}`)).toBeDefined()
  const own = { ...invite, addrs: ['127.0.0.1', '10.0.0.7'], relay: 'relay.a-rather-long-name.example.com:8443' }
  expect(readInvite(writeInvite(own))).toEqual(own)
  expect(qr(`https://app.duckdock.dev/#p=${writeInvite(own)}`)).toBeDefined()
  // Cut anywhere, a link is none of ours or lacks its last addresses: never a throw.
  for (let n = 0; n < text.length; n++) expect(readInvite(text.slice(0, n))?.addrs.length ?? 0).toBeLessThan(3)
  machine.addrs = ['127.0.0.1'] // the rest are nobody's
  const paired = await askMachine(machine, { op: 'pair', code, name: 'iPad' })
  const { token, device } = (paired as { body: { token: string; device: string } }).body
  expect(devices.list().find((d) => d.id === device)!.name).toBe('iPad')
  let revoked = false,
    ups = 0,
    sock: SocketLike | undefined
  // The panel's first frames, the large ones compressed, are told in its order.
  const inflated = spyOn(globalThis, 'DecompressionStream'),
    raw = rtcSocket(machine, token, () => {}),
    types: string[] = []
  raw.onmessage = (e) => types.push(JSON.parse(e.data).type)
  await until(() => types.includes('loadout'), 5000, 'the first frames')
  expect(types.slice(0, 4)).toEqual(['state', 'state', 'hosts', 'loadout'])
  expect(inflated).toHaveBeenCalled()
  inflated.mockRestore()
  raw.close()
  const doc = Object.assign(new EventTarget(), { hidden: false }),
    show = (on: boolean) => ((doc.hidden = !on), doc.dispatchEvent(new Event('visibilitychange')))
  let hang = false
  ;(globalThis as { document?: unknown }).document = doc
  const c = createWsClient('', {
    token,
    revoked: () => (revoked = true),
    paired: async () => true,
    up: () => ups++,
    socket: () => (sock = hang ? ({ close() {} } as SocketLike) : rtcSocket(machine, token, () => {})),
  })
  await c.ready
  const host = await until(() => c.hosts().find((h) => h.connected)?.name, 5000, 'a host')
  expect(await c.call(host, 'project.list', {})).toBeArray()
  sock!.close()
  await until(() => ups === 2, 10_000, 'the reconnect')
  expect(await c.call(host, 'project.list', {})).toBeArray()
  // A phone that slept: its socket looks open and is dead, or a try hangs since before it. Back, it connects anew.
  const { pingMs } = ALIVE
  ALIVE.pingMs = -5000 // any silence is a sleep
  show(false)
  hang = true
  show(true)
  expect([c.connected(), c.link.state()]).toEqual([false, 'connecting'])
  hang = false
  show(true)
  await until(() => ups === 3, 10_000, 'the reconnect after a sleep')
  expect(await c.call(host, 'project.list', {})).toBeArray()
  ALIVE.pingMs = pingMs
  delete (globalThis as { document?: unknown }).document

  // The static page, opened with links in its address.
  const kept = new Map([['duckdock.machine', JSON.stringify({ ...machine, token, name: 'mac', version: '' })]])
  const g = globalThis as Record<string, unknown>,
    was = { location: g.location, localStorage: g.localStorage }
  g.localStorage = {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
  }
  const known = () => JSON.parse(kept.get('duckdock.machine')!)
  let shown = 0,
    boots = 0,
    loads = 0
  const opened = (link: string) => {
    g.location = { hash: `#p=${link}`, pathname: '/', search: '', reload: () => loads++ }
    shown = 0
    directBoot(
      () => shown++,
      () => boots++,
      () => {},
    )
  }
  const versions = spyOn(globalThis, 'fetch').mockResolvedValue(Response.json([]))
  try {
    opened(text)
    await until(() => boots === 1, 10_000, 'the app')
    const now = known()
    expect(now).toMatchObject({ token, fingerprint: rtc.fingerprint })
    expect(now.version).not.toBe('')
    // The Home Screen icon's link stays the first one: the addresses told since are newer.
    kept.set('duckdock.machine', JSON.stringify({ ...now, addrs: ['127.0.0.1'], port: 1 }))
    opened(text)
    expect(known()).toMatchObject({ addrs: ['127.0.0.1'], port: 1 })
    kept.set('duckdock.machine', JSON.stringify(now))
    // Another machine's link: asked (its second screen), the token and the machine stay.
    opened(writeInvite({ ...invite, addrs: ['127.0.0.1'], fingerprint: 'A'.repeat(43) }))
    await until(() => shown === 2, 15_000, 'the question')
    expect([known(), boots]).toEqual([now, 1])
    // Another tab went on to another machine: this one's revoke leaves what that stored.
    const other = { ...now, fingerprint: 'B'.repeat(43), token: 'b' }
    kept.set('duckdock.machine', JSON.stringify(other))
    devices.revoke(device)
    await until(() => revoked && loads === 1, 5000, 'the revoke')
    expect(known()).toEqual(other)
    // A fresh link meets the revoke: the machine stays, without its token.
    kept.set('duckdock.machine', JSON.stringify(now))
    opened(writeInvite({ ...invite, addrs: ['127.0.0.1'], code: 'AAAAAAAA' }))
    await until(() => known().token === '', 15_000, 'the refusal')
    expect([known().fingerprint, boots]).toEqual([rtc.fingerprint, 1])
  } finally {
    versions.mockRestore()
    Object.assign(g, was)
  }
}, 60_000)

test('from any network: off, not a request leaves; on, the machine lets in the phones it knows and opens the way to them', async () => {
  expect([service.state.machines, service.state.stun]).toEqual([0, 0]) // by `rtc`, all this file long
  writePrefs({ remoteAnywhere: true, remoteRelay: `http://${service.host}` }, join(conf, 'prefs.json'))
  const on = await spawnServe(env, ['--rtc', String(panel.ports.rtc), '0'])
  const room = await roomOf(rtc.fingerprint)
  async function call(key: string, fresh = false, host = service.host) {
    const ws = new WebSocket(relayUrl(service.host, room, 'phone')),
      told: ToPhone[] = []
    ws.onmessage = (e) => told.push(JSON.parse(String(e.data)))
    const next = (n: number) => until(() => told[n], 5000, 'the service')
    const asked = await next(0)
    const say = (m: FromPhone) => ws.send(JSON.stringify(m))
    say({ op: 'call', mac: await callMac(key, host, room, asked.op === 'challenge' ? asked.challenge : ''), fresh })
    return { say, answer: await next(1) }
  }
  const sha = (s: string) => new Bun.CryptoHasher('sha256').update(s).digest('hex')
  const phone = createSocket('udp4')
  try {
    const why = (m: ToPhone) => (m.op === 'no' ? m.why : m.op)
    await until(async () => why((await call('nobody')).answer) === 'refused', 5000, 'the machine')
    const { token, device } = devices.pair(devices.issue('phone', 'rtc'), 'rtc')!,
      other = devices.pair(devices.issue('phone', 'proxy'), 'proxy')!
    // A device of the other way, a call made for another service, a new phone with no code waiting.
    expect(why((await call(sha(other.token))).answer)).toBe('refused')
    expect(why((await call(sha(token), false, 'elsewhere.example')).answer)).toBe('refused')
    expect(why((await call(rtc.fingerprint, true)).answer)).toBe('refused')
    devices.issue('', 'rtc')
    expect((await call(rtc.fingerprint, true)).answer.op).toBe('turn')

    const { say, answer } = await call(sha(token))
    expect(answer).toMatchObject({ addr: { ip: '127.0.0.1', port: on.port } })
    const got: Buffer[] = []
    phone.on('message', (b) => got.push(b))
    await new Promise<void>((ok) => phone.bind(0, '127.0.0.1', ok))
    const pwd = 'p'.repeat(24),
      mine = machineUfrag(pwd, 'A'.repeat(43))
    say({ op: 'cands', ufrag: 'page', pwd, mine, list: [{ ip: '127.0.0.1', port: phone.address().port }] })
    // Signed as the browser wants it: werift reads it only with the right key.
    const asks = parseMessage(await until(() => got[0], 5000, 'the machine’s request'), Buffer.from(pwd))
    expect(asks?.getAttributeValue('USERNAME')).toBe(`page:${mine}`)
    // The app's own way in: every address it knows is dead.
    await browser()
    const away = { fingerprint: rtc.fingerprint, port: 9, addrs: ['127.0.0.1'] }
    expect(await askMachine(away, { op: 'who', token })).toMatchObject({ body: { paired: true } })
    service.state.shut = 1 // a phone that woke before its network: it asks again
    const types: string[] = [],
      sock = rtcSocket(away, token, (t) => types.push(`${t.relay}`))
    sock.onmessage = (e) => types.push(typeof e.data === 'string' ? JSON.parse(e.data).type : '')
    await until(() => types.includes('hosts'), 10_000, 'the panel')
    expect(types[0]).toBe(service.host)
    // A service that writes its own certificate into the answer: the token stays with the page.
    const evil = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: (req, x) => (x.upgrade(req) ? undefined : new Response()),
      websocket: {
        open: (ws) => void ws.send(JSON.stringify({ op: 'challenge', challenge: 'a'.repeat(64) })),
        message(ws) {
          const ip = `127.0.0.1 1 typ host\r\na=fingerprint:sha-256 ${'AA:'.repeat(31)}AA\r\na=candidate:9 1 udp 1 127.0.0.1`
          ws.send(JSON.stringify({ op: 'turn', addr: { ip, port: 9 }, iceServers: [] }))
        },
      },
    })
    const lie = await askMachine({ ...away, relay: `127.0.0.1:${evil.port}` }, { op: 'who', token }).catch(
      (e: Away) => e,
    )
    expect(lie).toMatchObject({ reason: { why: 'silent' } })
    await evil.stop(true)
    devices.revoke(device)
    const gone = await askMachine(away, { op: 'who', token }).catch((e: Away) => e)
    expect(gone).toMatchObject({ reason: { why: 'refused' } })
    expect(why((await call(sha(token))).answer)).toBe('refused')
  } finally {
    phone.close()
    on.p.kill('SIGKILL')
  }
}, 30_000)

// A page's first packet: a STUN binding request with its USERNAME, unsigned.
function hello(n: number) {
  const user = Buffer.from(`${machineUfrag('p'.repeat(24), String(n).padStart(43, 'A'))}:page`),
    b = Buffer.alloc(24 + ((user.length + 3) & ~3))
  b.writeUInt16BE(1, 0)
  b.writeUInt16BE(b.length - 20, 2)
  b.writeUInt32BE(0x2112a442, 4)
  b.writeUInt16BE(6, 20)
  b.writeUInt16BE(user.length, 22)
  user.copy(b, 24)
  return b
}

test('strangers: first packets without a handshake keep no page out, nor does a message past the bytes before a login', async () => {
  // Over the 32 pages that may wait. With the pages of this second (the test before, `p`, `q`) under the 50 new ones:
  // past them `p` must ask again in the next second, and werift stops after 0.75 s, unlike a browser.
  const sockets = Array.from({ length: 40 }, () => createSocket('udp4'))
  try {
    // All in before the page's own first packet: one that comes after it may push the page out as the oldest.
    await Promise.all(
      sockets.map(
        (x, n) => new Promise<void>((ok, no) => x.send(hello(n), rtc.port, '127.0.0.1', (e) => (e ? no(e) : ok()))),
      ),
    )
    const p = await page(undefined, true)
    await p.opened()
    p.ch.send(Buffer.alloc(200 << 10, CTL | FIN)) // whole, it would be told off (code 1002)
    const q = await page()
    await q.opened()
    expect(await q.ask({ op: 'who' })).toMatchObject({ status: 200 })
    await Bun.sleep(500)
    expect(p.told).toEqual([])
  } finally {
    for (const x of sockets) x.close()
  }
}, 20_000)

test('panelSocket: a page that falls behind holds the panel back, then gets the message whole, a compressed one as it is', async () => {
  const size = 40 << 20,
    big = Buffer.alloc(size, 7),
    long = Buffer.from(crypto.getRandomValues(new Uint8Array(PIECE * 2))).toString('hex') // over a piece, compressed too
  let held = 0
  using server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: (req, s) =>
      s.upgrade(req, { headers: { 'Sec-WebSocket-Protocol': 'duckdock' } }) ? undefined : new Response(),
    websocket: {
      backpressureLimit: 1 << 30,
      perMessageDeflate: true,
      open(ws) {
        ws.send(big)
        held = ws.getBufferedAmount()
        ws.send(long, true)
        ws.send('é')
      },
      message() {},
    },
  })
  let got = 0,
    text = '',
    whole = 0
  const packed: Uint8Array[] = []
  const s = panelSocket(
    { port: server.port!, origin: 'https://x', token: 'a'.repeat(64), z: true },
    {
      open() {},
      piece(flags, data) {
        if (flags & BIN) {
          if (!got) (s.pause(), setTimeout(s.resume, 300))
          got += data.length
        } else if (flags & Z) packed.push(Buffer.from(data))
        else text += Buffer.from(data).toString()
        if (flags & FIN) whole++
      },
      close() {},
    },
  )
  await until(() => got > 0, 5000, 'its first piece')
  await Bun.sleep(150) // paused for 300 ms
  expect(got).toBeLessThan(size)
  await until(() => text, 5000, 'the message after it')
  expect({ got, text, whole }).toEqual({ got: size, text: 'é', whole: 3 })
  expect(inflateRawSync(Buffer.concat(packed), { finishFlush: constants.Z_SYNC_FLUSH }).toString()).toBe(long)
  expect(held).toBeGreaterThan(0)
  s.close()
})
