// The service in a real workerd (`wrangler dev`), with a Cloudflare of the test's own behind it.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { createHash, randomInt, sign } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { CipherContext } from 'werift'

import { callMac, proof, relayUrl, roomOf } from '../src/protocol/relay-wire.ts'
import type { FromMachine, FromPhone, ToMachine, ToPhone } from '../src/schema/relay.ts'

const GB = 1e9
const traffic = { month: 0, allDay: 0, day: {} as Record<string, number> },
  revoked: string[] = [],
  given: { ttl: number; customIdentifier: string }[] = []
const cloudflare = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  async fetch(req) {
    const path = new URL(req.url).pathname
    if (path === '/client/v4/graphql') {
      if (req.headers.get('Authorization') !== 'Bearer analytics') return new Response(null, { status: 403 })
      const day = Object.entries(traffic.day).map(([customIdentifier, egressBytes]) => ({
        dimensions: { customIdentifier },
        sum: { egressBytes },
      }))
      return Response.json({
        data: {
          viewer: {
            accounts: [
              {
                month: [{ sum: { egressBytes: traffic.month } }],
                allDay: [{ sum: { egressBytes: traffic.allDay } }],
                day,
              },
            ],
          },
        },
        errors: null,
      })
    }
    if (req.headers.get('Authorization') !== 'Bearer turn') return new Response(null, { status: 403 })
    const user = /^\/v1\/turn\/keys\/key\/credentials\/([^/]+)\/revoke$/.exec(path)?.[1]
    if (user) return (revoked.push(user), new Response(null, { status: 204 }))
    given.push((await req.json()) as (typeof given)[number])
    return Response.json(
      {
        iceServers: [
          { urls: ['stun:s:3478'] },
          { urls: ['turn:t:3478'], username: `u${given.length}`, credential: 'c' },
        ],
      },
      { status: 201 },
    )
  },
})

const PORT = randomInt(20_000, 40_000),
  HOST = `127.0.0.1:${PORT}`,
  state = mkdtempSync(join(tmpdir(), 'relay-'))
let service: Bun.Subprocess | undefined
async function serve(vars: Record<string, string> = {}) {
  service?.kill()
  await service?.exited
  const all = {
    API: `http://127.0.0.1:${cloudflare.port}`,
    ACCOUNT_ID: 'account',
    TURN_KEY_ID: 'key',
    TURN_KEY_TOKEN: 'turn',
    ANALYTICS_TOKEN: 'analytics',
    COUNT_S: '1',
    ...vars,
  }
  service = Bun.spawn(
    [
      join(import.meta.dir, 'node_modules/.bin/wrangler'),
      ...[
        'dev',
        '--ip',
        '127.0.0.1',
        '--port',
        String(PORT),
        '--persist-to',
        state,
        '--show-interactive-dev-session=false',
      ],
      ...Object.entries(all).flatMap(([k, v]) => ['--var', `${k}:${v}`]),
    ],
    {
      cwd: import.meta.dir,
      stdout: 'ignore',
      stderr: 'ignore',
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
    },
  )
  await until(() =>
    fetch(`http://${HOST}/`).then(
      (r) => r.ok,
      () => false,
    ),
  )
}
async function until(f: () => unknown) {
  for (const end = Date.now() + 30_000; !(await f()); await Bun.sleep(50))
    if (Date.now() > end) throw new Error('timed out')
}

type Line<In, Out> = { next(): Promise<In>; say(m: Out): void; closed: Promise<number>; close(): void }
function line<In, Out>(room: string, as: 'machine' | 'phone', ip = '192.0.2.1'): Line<In, Out> {
  const ws = new WebSocket(relayUrl(HOST, room, as), { headers: { 'CF-Connecting-IP': ip } }),
    got: In[] = []
  ws.onmessage = (e) => got.push(JSON.parse(e.data as string))
  return {
    async next() {
      await until(() => got.length)
      return got.shift()!
    },
    say: (m) => ws.send(JSON.stringify(m)),
    closed: new Promise((ok) => (ws.onclose = (e) => ok(e.code))),
    close: () => ws.close(),
  }
}
type Machine = { room: string; prove(host: string, room: string, challenge: string): FromMachine }
async function machine(): Promise<Machine> {
  const { certPem, keyPem } = await CipherContext.createSelfSignedCertificateWithKey({ hash: 4, signature: 3 }),
    der = Buffer.from(certPem.replace(/-----.*?-----|\s/g, ''), 'base64')
  return {
    room: await roomOf(createHash('sha256').update(der).digest('base64').replace(/=+$/, '')),
    prove: (host, room, challenge) => ({
      op: 'prove',
      cert: der.toString('base64'),
      sig: sign('sha256', Buffer.from(proof(host, room, challenge)), {
        key: keyPem,
        dsaEncoding: 'ieee-p1363',
      }).toString('base64'),
    }),
  }
}
const challenge = (m: ToMachine | ToPhone) => (m.op === 'challenge' ? m.challenge : expect.unreachable(m.op))
async function enter(m: Machine, ip?: string) {
  const l = line<ToMachine, FromMachine>(m.room, 'machine', ip)
  l.say(m.prove(HOST, m.room, challenge(await l.next())))
  return { ...l, in: await l.next() }
}
async function call(m: Machine, token = 'token') {
  const l = line<ToPhone, FromPhone>(m.room, 'phone'),
    asked = challenge(await l.next())
  l.say({ op: 'call', mac: await callMac(token, HOST, m.room, asked), fresh: false })
  return { ...l, asked }
}
const addr = { ip: '203.0.113.7', port: 7787 }
// What a phone gets on the machine's yes.
async function keysOf(m: Machine, at: Line<ToMachine, FromMachine>) {
  const phone = await call(m),
    asked = await at.next()
  at.say({ op: 'answer', id: asked.op === 'call' ? asked.id : '', addr })
  return phone.next()
}

beforeAll(() => serve())
afterAll(async () => {
  service?.kill()
  await service?.exited
  await cloudflare.stop(true)
  rmSync(state, { recursive: true, force: true })
})

test('a room is its machine’s alone, and a phone gets keys on that machine’s yes', async () => {
  const mine = await machine(),
    other = await machine()
  // Another's certificate, and a proof made for another service, take no room.
  for (const [m, host] of [
    [other, HOST],
    [mine, 'elsewhere.example'],
  ] as const) {
    const l = line<ToMachine, FromMachine>(mine.room, 'machine')
    l.say(m.prove(host, mine.room, challenge(await l.next())))
    expect(await l.closed).toBe(4003)
  }
  // Fewer than a room holds: none pushes another out.
  const early = await Promise.all(Array.from({ length: 9 }, () => call(mine)))
  for (const l of early) expect(await l.next()).toEqual({ op: 'no', why: 'absent' })

  const first = await enter(mine)
  expect(first.in).toEqual({ op: 'in' })
  // One that has not proved itself answers for nobody.
  const thief = line<ToMachine, FromMachine>(mine.room, 'machine')
  await thief.next()
  const phone = await call(mine),
    asked = await first.next()
  if (asked.op !== 'call') return expect.unreachable()
  expect(asked).toMatchObject({ challenge: phone.asked, mac: await callMac('token', HOST, mine.room, phone.asked) })
  thief.say({ op: 'answer', id: asked.id, addr })
  const refused = await call(mine),
    second = await first.next()
  first.say({ op: 'answer', id: second.op === 'call' ? second.id : '' })
  expect(await refused.next()).toEqual({ op: 'no', why: 'refused' })
  expect(given).toEqual([])

  first.say({ op: 'answer', id: asked.id, addr })
  expect(await phone.next()).toMatchObject({ op: 'turn', addr, iceServers: [{}, { username: 'u1' }] })
  expect(given).toEqual([{ ttl: 7200, customIdentifier: mine.room }])
  const cands = { op: 'cands', ufrag: 'abcd', pwd: 'p'.repeat(22), mine: '/dd1/x', list: [addr] } as const
  phone.say(cands)
  expect(await first.next()).toEqual({ ...cands, id: asked.id })

  // The machine moved: its new connection takes the room.
  const moved = await enter(mine)
  expect(await first.closed).toBe(4001)
  await call(mine)
  expect(await moved.next()).toMatchObject({ op: 'call' })
  for (const l of [thief, phone, moved]) l.close()
})

test('a limit takes the keys back and gives no more, till the traffic is under it', async () => {
  const m = await machine(),
    at = await enter(m)
  const answered = () => keysOf(m, at)
  const t = await answered()
  const user = t.op === 'turn' ? t.iceServers[1]!.username! : ''
  traffic.day[m.room] = 5 * GB
  const day = { of: 'day', gb: 5, until: expect.any(Number) }
  expect(await at.next()).toEqual({ op: 'in', limit: day })
  expect(revoked).toContain(user)
  expect(await answered()).toEqual({ op: 'no', why: 'limit', limit: day })
  expect(await at.next()).toEqual({ op: 'in', limit: day })
  traffic.month = 900 * GB
  expect(await at.next()).toMatchObject({ limit: { of: 'month' } })
  traffic.month = 0
  traffic.day = {}
  traffic.allDay = 60 * GB // all machines' day
  expect(await at.next()).toMatchObject({ limit: { of: 'day', gb: 60 } })
  traffic.allDay = 0
  expect(await at.next()).toEqual({ op: 'in' })
  expect((await answered()).op).toBe('turn')
  at.close()
})

// The break: one network takes more than its share, or a machine loses its place in it.
test('a network gets keys for so many machines a day', async () => {
  const all = await Promise.all(Array.from({ length: 6 }, machine))
  const got: string[] = []
  for (const [i, m] of all.entries()) got.push((await keysOf(m, await enter(m, `2001:db8:7:${i}::1`))).op)
  expect(got).toEqual([...Array<string>(5).fill('turn'), 'no'])
  const [first, last] = [all[0]!, all[5]!]
  expect((await enter(last, '2001:db8:7::9')).in).toEqual({ op: 'in', limit: { of: 'off' } })
  expect((await keysOf(first, await enter(first, '2001:db8:7:ffff::1'))).op).toBe('turn') // it has its place
  const moved = await enter(last, '2001:db8:8::1')
  expect(moved.in).toEqual({ op: 'in' })
  expect((await keysOf(last, moved)).op).toBe('turn')
})

test('with the traffic not known, it gives no keys', async () => {
  rmSync(state, { recursive: true, force: true })
  await serve({ ANALYTICS_TOKEN: 'wrong' })
  const at = await enter(await machine())
  expect(at.in).toEqual({ op: 'in', limit: { of: 'off' } })
  at.close()
})
