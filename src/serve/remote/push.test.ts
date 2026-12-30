import { afterAll, expect, onTestFinished, setSystemTime, test } from 'bun:test'
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'

import { createMockClient } from '../../client/mock.ts'
import { type ClientUpdate, key as chatKey } from '../../client/types.ts'
import { secretStore } from '../../hostd/settings/secrets.ts'
import type { HostTerm, Session } from '../../protocol.ts'
import { openDevices, type PushSub } from './devices.ts'
import {
  chatPush,
  chatPushes,
  needsPush,
  newVapid,
  PUSH_MS,
  pusher,
  sendPush,
  SETTLE_MS,
  SW,
  VAPID_SECRET,
  vapidKeys,
} from './push.ts'

const KINDS = { approval: 1, turn: 1, error: 1 }
const dir = await mkdtemp(join(tmpdir(), 'dd-push-'))
afterAll(() => rm(dir, { recursive: true, force: true }))

// A browser's side: its keys, and RFC 8291 decryption of what it receives.
function browser() {
  const ecdh = createECDH('prime256v1'),
    pub = ecdh.generateKeys(),
    auth = randomBytes(16)
  const h = (ikm: Uint8Array, salt: Uint8Array, info: Uint8Array | string, n: number) =>
    Buffer.from(hkdfSync('sha256', ikm, salt, info, n))
  return {
    p256dh: pub.toString('base64url'),
    auth: auth.toString('base64url'),
    decrypt(b: Buffer) {
      const salt = b.subarray(0, 16),
        as = b.subarray(21, 21 + b[20]!),
        ct = b.subarray(21 + b[20]!)
      const ikm = h(ecdh.computeSecret(as), auth, Buffer.concat([Buffer.from('WebPush: info\0'), pub, as]), 32)
      const d = createDecipheriv(
        'aes-128-gcm',
        h(ikm, salt, 'Content-Encoding: aes128gcm\0', 16),
        h(ikm, salt, 'Content-Encoding: nonce\0', 12),
      )
      d.setAuthTag(ct.subarray(-16))
      const plain = Buffer.concat([d.update(ct.subarray(0, -16)), d.final()])
      expect(plain.at(-1)).toBe(2)
      return plain.subarray(0, -1).toString()
    },
  }
}
const ok = () => Promise.resolve(new Response(null, { status: 201 }))

test('a push holds its title, body, tag and what a tap opens; a long text fits its record', async () => {
  const b = browser(),
    v = newVapid()
  let req: { url: string; init: RequestInit } | undefined
  const sub: PushSub = { device: 'd', endpoint: 'https://web.push.apple.com/QGx', ...b, lang: 'en', ...KINDS }
  await sendPush(
    sub,
    needsPush(2, sub.lang),
    v,
    ((url: string, init: RequestInit) => ((req = { url, init }), ok())) as never,
  )
  const text = b.decrypt(Buffer.from(req!.init.body as Uint8Array))
  expect(JSON.parse(text)).toEqual({ title: 'duckdock: 2 need you', body: '', tag: 'needs', open: '/?needs' })
  // The VAPID token: the push service's origin and the project's contact, signed by the panel's key.
  const [, jwt, k] = /^vapid t=(\S+), k=(\S+)$/.exec((req!.init.headers as Record<string, string>).Authorization!)!
  const [head, claims, sig] = jwt!.split('.')
  expect(JSON.parse(Buffer.from(claims!, 'base64url').toString())).toMatchObject({
    aud: 'https://web.push.apple.com',
    sub: 'https://github.com/askrubberduck/duckdock',
  })
  const raw = Buffer.from(k!, 'base64url')
  const key = createPublicKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: raw.subarray(1, 33).toString('base64url'),
      y: raw.subarray(33).toString('base64url'),
    },
    format: 'jwk',
  })
  expect(
    verify(
      'sha256',
      Buffer.from(`${head}.${claims}`),
      { key, dsaEncoding: 'ieee-p1363' },
      Buffer.from(sig!, 'base64url'),
    ),
  ).toBe(true)
  // A chat's, in the device's language, with every text at its longest.
  const h = createMockClient().hosts()[0]!
  const chat = { ...h.sessions[0]!, title: 'Ы'.repeat(5000), said: '🦆'.repeat(5000) }
  await sendPush(
    sub,
    chatPush(h.name, chat, 'turn', 'ru'),
    v,
    ((url: string, init: RequestInit) => ((req = { url, init }), ok())) as never,
  )
  const sent = Buffer.from(req!.init.body as Uint8Array)
  expect(sent.length).toBeLessThanOrEqual(4096)
  const push = JSON.parse(b.decrypt(sent))
  expect(push).toMatchObject({ tag: chatKey(h.name, chat.id), body: `закончил ход, ждёт вас\n${'🦆'.repeat(200)}` })
  expect(new URL(push.open, 'https://x').searchParams.get('chat')).toBe(push.tag)
  // An approval or a question sounds though the chat's last push still shows; a turn's end replaces it silently.
  const on: Record<string, (e: unknown) => void> = {},
    shown: unknown[] = []
  const self = {
    addEventListener: (k: string, f: (e: unknown) => void) => (on[k] = f),
    registration: { showNotification: (_: string, o: { renotify: boolean }) => shown.push(o.renotify) },
  }
  runInNewContext(SW, { self })
  for (const kind of ['approval', 'question', 'turn', 'error'] as const)
    on.push!({ data: { json: () => chatPush(h.name, chat, kind, 'en') }, waitUntil() {} })
  expect(shown).toEqual([true, true, false, false])
})

test("on a rise only, at most one a minute per device; a host's first count is no rise", async () => {
  const subs: PushSub[] = [
    { device: 'a', endpoint: '', p256dh: '', auth: '', lang: 'en', ...KINDS },
    { device: 'b', endpoint: '', p256dh: '', auth: '', lang: 'en', ...KINDS },
  ]
  const sent: string[] = []
  const tick = pusher(
    () => subs,
    (s, n) => (sent.push(`${s.device}:${n}`), ok()),
    () => {},
    () => {},
  )
  const at = (h: Record<string, number>) => new Map(Object.entries(h))
  await tick(at({ mac: 2 }), 0)
  await tick(at({ mac: 2, box: 3 }), 1000) // starts where they are
  expect(sent).toEqual([])
  await tick(at({ mac: 3 }), 2000) // box kept at 3
  expect(sent).toEqual(['a:6', 'b:6'])
  await tick(at({ mac: 4 }), 2000 + PUSH_MS - 1) // within the minute: due, not sent
  expect(sent.length).toBe(2)
  await tick(at({ mac: 5 }), 2000 + PUSH_MS) // the minute is up: the count as it is now
  expect(sent).toEqual(['a:6', 'b:6', 'a:8', 'b:8'])
  await tick(at({ mac: 5 }), 2000 + 3 * PUSH_MS) // no rise, none
  await tick(at({ mac: 1 }), 2000 + 4 * PUSH_MS)
  expect(sent.length).toBe(4)
  await tick(at({ mac: 2 }), 2000 + 4 * PUSH_MS + 1) // a rise, nothing to wait for
  expect(sent.slice(4)).toEqual(['a:5', 'b:5'])
  await tick(at({ mac: 3 }), 2000 + 4 * PUSH_MS + 2)
  await tick(at({ mac: 0, box: 0 }), 2000 + 6 * PUSH_MS) // due, but nothing waits by then
  expect(sent.length).toBe(6)
  await tick(at({ mac: 1 }), 2000 + 6 * PUSH_MS + 1, true) // Mac in front: due, not sent
  expect(sent.length).toBe(6)
  await tick(at({ mac: 1 }), 2000 + 7 * PUSH_MS) // left: the count as it is now
  expect(sent.slice(6)).toEqual(['a:1', 'b:1'])
  // a question left for a day is due once more, with no new count
  await tick(at({ mac: 1 }), 2000 + 8 * PUSH_MS, false, at({ mac: 0 }))
  const before = sent.length
  await tick(at({ mac: 1 }), 2000 + 10 * PUSH_MS, false, at({ mac: 1 }))
  await tick(at({ mac: 1 }), 2000 + 12 * PUSH_MS, false, at({ mac: 1 }))
  expect(sent.slice(before)).toEqual(['a:1', 'b:1'])
})

test('a chat tells at once, or once the human leaves: what it waits for then, not a turn already read or a kind turned off', async () => {
  const h = createMockClient().hosts()[0]!
  const { approval: _, question: __, pending: ___, bg: ____, asking: _____, ...base } = h.sessions[0]!
  const ask = { type: 'approval_request', id: 'a1', tool: 'Bash', seq: 1 } as Session['approval']
  const k = chatKey(h.name, base.id)
  let host = { ...h, connected: true, sessions: [{ ...base, status: 'idle', replySeq: 1 } as Session] },
    here = true
  let terms: HostTerm[] = []
  const term = async (call?: HostTerm['call'], status?: HostTerm['status']) => {
    terms = [{ n: 1, id: '7-1', name: 'claude', busy: true, at: 0, status, call }]
    emit({ type: 'terms', host: h.name })
    await Bun.sleep(0)
  }
  const fns: ((u: ClientUpdate) => void)[] = []
  const emit = (u: ClientUpdate) => fns.forEach((f) => f(u))
  const all = { endpoint: '', p256dh: '', auth: '', lang: 'en', ...KINDS }
  const sent: string[] = [],
    seen = new Map<string, number>(),
    open = new Set<string>()
  const chats = chatPushes({
    client: {
      hosts: () => [host],
      on: (f) => (fns.push(f), () => {}),
      call: (async (_: string, m: string) => (m === 'host.terms' ? { terms } : { here })) as never,
    },
    subs: () => [
      { ...all, device: 'a' },
      { ...all, device: 'b', turn: 0 },
    ],
    pageOn: (d) => open.has(d),
    termOn: (d) => d === 'a',
    seen: (c) => seen.get(c),
    send: (s, p) => void sent.push(`${s.device} ${p.body.split('\n')[0]}`),
  })
  const row = (p: Partial<Session>) => {
    const session = { ...base, ...p } as Session
    host = { ...host, sessions: [session] }
    emit({ type: 'hosts', host: h.name, change: { session } })
  }
  const mac = (on: boolean) => emit({ type: 'here', host: h.name, here: (here = on) })
  const told = () => sent.splice(0)
  const settle = () => (setSystemTime(Date.now() + SETTLE_MS), chats.flush())
  onTestFinished(() => void setSystemTime())
  await Bun.sleep(0) // the host's answer
  row({ status: 'working' })
  row({ status: 'idle', replySeq: 2 })
  expect(told()).toEqual([]) // held
  seen.set(k, 2)
  mac(false)
  settle()
  expect(told()).toEqual([]) // read on the Mac
  mac(true)
  row({ status: 'needs-approval', approval: ask, replySeq: 3 })
  row({ status: 'idle', replySeq: 4 }) // answered meanwhile, its turn over
  open.add('a')
  mac(false)
  chats.flush()
  mac(true) // hostd back after a restart: the human never left
  mac(false)
  settle()
  expect(told()).toEqual([]) // a has its page open, b wants no turns
  open.clear()
  chats.flush()
  expect(told()).toEqual(['a finished its turn, waits for you'])
  mac(true)
  seen.set(k, 9)
  row({ status: 'needs-approval', approval: { ...ask!, seq: 5 }, replySeq: 5 })
  host = { ...host, connected: false } // the host gone: its word on the Mac with it
  emit({ type: 'hosts', host: h.name })
  chats.flush()
  expect(told()).toEqual([]) // it may come back
  settle()
  expect(told()).toEqual(['a needs approval: Bash', 'b needs approval: Bash'])
  row({ status: 'working' })
  row({ status: 'error', replySeq: 10 })
  expect(told()).toEqual(['a error', 'b error']) // away: at once
  // a terminal's program, to the device where terminals are allowed alone
  host = { ...host, connected: true }
  emit({ type: 'hosts', host: h.name })
  await term()
  mac(false)
  settle()
  await term({ at: 1 }, { state: 'blocked' })
  await term({ at: 1 }, { state: 'blocked' })
  expect(told()).toEqual(['a waits for you'])
  mac(true)
  const leave = async () => (mac(false), settle(), await Bun.sleep(0))
  await term({ at: 2, note: true })
  await leave()
  expect(told()).toEqual(['a notification']) // held till then
  mac(true)
  await term({ at: 3, note: true })
  terms = [] // it ended
  await leave()
  expect(told()).toEqual([])
})

test('a revoked or unsubscribed device gets none; a gone subscription is dropped, a failure a log note', async () => {
  const d = openDevices(dir),
    b = browser()
  const pair = () => d.pair(d.issue('phone', 'rtc'), 'rtc')!.device
  const one = pair(),
    two = pair(),
    three = pair()
  for (const device of [one, two, three])
    expect(d.subscribe({ device, endpoint: `https://web.push.apple.com/${device}`, ...b, lang: 'en', ...KINDS })).toBe(
      true,
    )
  expect(d.list().map((x) => x.push)).toEqual([true, true, true])
  d.revoke(one)
  d.unsubscribe(two)
  expect(d.subscribe({ device: one, endpoint: 'https://web.push.apple.com/x', ...b, lang: 'en', ...KINDS })).toBe(false) // revoked: no row
  const sent: string[] = [],
    logs: string[] = []
  let status = 410
  const tick = pusher(
    d.subs,
    (s) => (sent.push(s.device), Promise.resolve(new Response('nope', { status }))),
    d.unsubscribe,
    (s) => logs.push(s),
  )
  await tick(new Map([['mac', 0]]), 0)
  await tick(new Map([['mac', 1]]), 1)
  expect(sent).toEqual([three])
  expect(d.subs()).toEqual([]) // 410: gone
  expect(logs[0]).toContain('gone')
  d.subscribe({ device: three, endpoint: 'https://web.push.apple.com/y', ...b, lang: 'en', ...KINDS })
  status = 500
  await tick(new Map([['mac', 2]]), 1 + PUSH_MS)
  expect(logs[1]).toContain('500 nope')
  // A kind turned off stays off after the panel's restart.
  d.subscribe({ device: three, endpoint: 'https://web.push.apple.com/y', ...b, lang: 'en', ...KINDS, turn: 0 })
  d.close()
  const again = openDevices(dir)
  expect(again.subs()).toMatchObject([{ device: three, approval: 1, turn: 0, error: 1 }])
  again.close()
})

test('the VAPID pair is a duckdock secret, made once', () => {
  const home = join(dir, 'home'),
    v = vapidKeys(home)
  expect(vapidKeys(home)).toEqual(v)
  const s = secretStore(home)
  expect(s.list().map((x) => x.name)).toEqual([VAPID_SECRET])
  expect(JSON.parse(s.values()[VAPID_SECRET]!)).toEqual(v)
  expect(openDevices(join(dir, 'db')).list()).toEqual([]) // nothing of it in remote.db
})
