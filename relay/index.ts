// The meeting service, a Cloudflare Worker (docs/remote.md): a phone finds its machine's room here and gets keys for
// Cloudflare's TURN once that machine says yes. A Room for each machine; one Meter gives and takes back the keys.
import { DurableObject } from 'cloudflare:workers'
import { z } from 'zod'

import { iceServers, type RelayLimit } from '../src/schema/relay.ts'
import { type Count, dayOf, KEY_S, limitOf, monthOf, netOf, nextDay, QUERY } from './meter.ts'
import { type Keys, room, type Sock } from './room.ts'

type Env = {
  ROOM: DurableObjectNamespace<Room>
  METER: DurableObjectNamespace<Meter>
  CALLS: RateLimit
  ACCOUNT_ID: string
  TURN_KEY_ID: string
  TURN_KEY_TOKEN: string // secret
  ANALYTICS_TOKEN: string // secret: Account Analytics, read
  DAY_GB: string
  ALL_DAY_GB: string
  MONTH_GB: string
  NET_ROOMS: string
  COUNT_S?: string // a test's: the traffic is read again after this
  API?: string // a test's Cloudflare
}
const from = (req: Request, groups: number) => netOf(req.headers.get('CF-Connecting-IP') ?? '', groups)
const meter = (env: Env) => env.METER.get(env.METER.idFromName('meter'))

const sock = (ws: WebSocket): Sock => ({
  tag: () => ws.deserializeAttachment(),
  keep: (t) => ws.serializeAttachment(t),
  send(s) {
    try {
      ws.send(s)
    } catch {} // closed meanwhile
  },
  close: (code, why) => ws.close(code, why),
})

export class Room extends DurableObject<Env> {
  #room = room({
    sockets: () =>
      this.ctx
        .getWebSockets()
        .filter((ws) => ws.readyState === WebSocket.OPEN && ws.deserializeAttachment())
        .map(sock),
    keys: (name, net) => meter(this.env).keys(name, net),
    limit: (name, net) => meter(this.env).limit(name, net),
  })
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong')) // answered asleep
  }
  override async fetch(req: Request) {
    const u = new URL(req.url),
      { 0: page, 1: ws } = new WebSocketPair()
    this.ctx.acceptWebSocket(ws)
    this.#room.greet(
      sock(ws),
      u.searchParams.get('as') === 'machine' ? 'machine' : 'phone',
      u.host,
      u.pathname.slice('/room/'.length),
      from(req, 3), // a /48: what one customer gets at most
    )
    return new Response(null, { status: 101, webSocket: page })
  }
  override webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    return this.#room.heard(sock(ws), raw)
  }
  override webSocketClose(ws: WebSocket) {
    ws.close()
  }
  limited(l?: RelayLimit) {
    this.#room.limited(l)
  }
}

const REQUESTS = 45 // of one alarm, the count's apart: Cloudflare's free plan lets a call make 50

const sums = z.array(z.object({ sum: z.object({ egressBytes: z.number() }) }))
const usage = z.object({
  errors: z.array(z.unknown()).max(0).nullish(), // with any, the counts may be missing
  data: z.object({
    viewer: z.object({
      accounts: z
        .array(
          z.object({
            month: sums,
            allDay: sums,
            day: z.array(
              z.object({
                dimensions: z.object({ customIdentifier: z.string() }),
                sum: z.object({ egressBytes: z.number() }),
              }),
            ),
          }),
        )
        .length(1),
    }),
  }),
})

export class Meter extends DurableObject<Env> {
  #sql = this.ctx.storage.sql
  #reading?: Promise<void>
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    // keys: given and not over yet; limited: the machines told of a limit, and which
    this.#sql.exec(
      'CREATE TABLE IF NOT EXISTS keys (user TEXT PRIMARY KEY, room TEXT NOT NULL, until INTEGER NOT NULL)',
    )
    this.#sql.exec('CREATE TABLE IF NOT EXISTS limited (room TEXT PRIMARY KEY, of TEXT NOT NULL)')
    // the machines of each network that got keys that day; ok 0: one that came past NET_ROOMS
    this.#sql.exec(
      'CREATE TABLE IF NOT EXISTS nets (day TEXT NOT NULL, net TEXT NOT NULL, room TEXT NOT NULL, ok INTEGER NOT NULL, PRIMARY KEY (net, room))',
    )
  }
  get #limits() {
    const { DAY_GB, ALL_DAY_GB, MONTH_GB } = this.env
    return { dayGb: Number(DAY_GB), allDayGb: Number(ALL_DAY_GB), monthGb: Number(MONTH_GB) }
  }
  get #every() {
    return Number(this.env.COUNT_S ?? 60) * 1000
  }
  #count = () => this.ctx.storage.kv.get<Count>('count')

  // The count read anew once it is old; a failed read leaves the last one, which limitOf trusts for a while.
  async #fresh() {
    if (Date.now() - (this.#count()?.at ?? 0) < this.#every) return
    this.#reading ??= this.#read()
      .catch((e: Error) => console.error(`traffic: ${e.message}`))
      .finally(() => (this.#reading = undefined))
    await this.#reading
  }
  async #read() {
    const now = Date.now()
    const r = await fetch(`${this.env.API ?? 'https://api.cloudflare.com'}/client/v4/graphql`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.env.ANALYTICS_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: QUERY,
        variables: { account: this.env.ACCOUNT_ID, key: this.env.TURN_KEY_ID, month: monthOf(now), day: dayOf(now) },
      }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const { month, allDay, day } = usage.parse(await r.json()).data.viewer.accounts[0]!
    this.ctx.storage.kv.put<Count>('count', {
      at: now,
      month: month[0]?.sum.egressBytes ?? 0,
      allDay: allDay[0]?.sum.egressBytes ?? 0,
      day: Object.fromEntries(day.map((x) => [x.dimensions.customIdentifier, x.sum.egressBytes])),
    })
  }

  #limitOf = (name: string) => limitOf(this.#count(), this.#limits, name)
  // Whether net has a place for name today.
  async #takes(name: string, net: string) {
    this.#forget()
    const { n } = this.#sql
      .exec<{ n: number }>('SELECT count(*) AS n FROM nets WHERE net = ? AND room <> ? AND ok = 1', net, name)
      .one()
    const ok = n < Number(this.env.NET_ROOMS)
    if (ok) this.#sql.exec('DELETE FROM nets WHERE room = ? AND ok = 0', name)
    this.#sql.exec('INSERT OR REPLACE INTO nets VALUES (?, ?, ?, ?)', dayOf(Date.now()), net, name, Number(ok))
    await this.#watch(nextDay(Date.now())) // no network is known past its day
    return ok
  }
  #forget = () => this.#sql.exec('DELETE FROM nets WHERE day <> ?', dayOf(Date.now()))
  // net: where the machine is now, if that is known: another network may have a place for it.
  #refused = (name: string, net?: string): RelayLimit | undefined =>
    this.#sql
      .exec<{ net: string }>('SELECT net FROM nets WHERE room = ? AND ok = 0', name)
      .toArray()
      .some((x) => net === undefined || x.net === net)
      ? { of: 'off' }
      : undefined

  async limit(name: string, net: string) {
    await this.#fresh()
    this.#forget()
    return this.#told(name, this.#limitOf(name) ?? this.#refused(name, net))
  }
  async #told(name: string, l: RelayLimit | undefined) {
    // The room tells its machine now; the alarm does, once it is over.
    if (l) (this.#limited(name, l), await this.#watch())
    return l
  }
  #limited = (name: string, l: RelayLimit) => this.#sql.exec('INSERT OR REPLACE INTO limited VALUES (?, ?)', name, l.of)
  async keys(name: string, net: string): Promise<Keys> {
    await this.#fresh()
    const limit = await this.#told(
      name,
      this.#limitOf(name) ?? ((await this.#takes(name, net)) ? undefined : { of: 'off' }),
    )
    if (limit) return { limit }
    const r = await this.#turn('generate-ice-servers', { ttl: KEY_S, customIdentifier: name })
    if (!r.ok) throw new Error(`TURN keys: HTTP ${r.status}`)
    const servers = z.object({ iceServers }).parse(await r.json()).iceServers
    for (const { username } of servers)
      if (username)
        this.#sql.exec('INSERT OR REPLACE INTO keys VALUES (?, ?, ?)', username, name, Date.now() + KEY_S * 1000)
    await this.#watch()
    return { iceServers: servers }
  }
  #turn = (what: string, body?: object) =>
    fetch(
      `${this.env.API ?? 'https://rtc.live.cloudflare.com'}/v1/turn/keys/${this.env.TURN_KEY_ID}/credentials/${what}`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.env.TURN_KEY_TOKEN}`, 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      },
    )

  // While keys are out or a machine is limited: the count again, and what follows from it.
  async #watch(at = Date.now() + this.#every) {
    const was = await this.ctx.storage.getAlarm()
    if (was === null || was > at) await this.ctx.storage.setAlarm(at)
  }
  override async alarm() {
    await this.#fresh()
    this.#sql.exec('DELETE FROM keys WHERE until < ?', Date.now())
    this.#forget()
    const rows = () =>
        this.#sql.exec<{ room: string }>('SELECT room FROM keys UNION SELECT room FROM limited').toArray(),
      told = new Map(
        this.#sql
          .exec<{ room: string; of: string }>('SELECT * FROM limited')
          .toArray()
          .map((x) => [x.room, x.of]),
      )
    let left = REQUESTS
    const spend = () => {
      if (!left) throw new Error('the rest in a second')
      left--
    }
    for (const { room: name } of rows()) {
      const l = this.#limitOf(name) ?? this.#refused(name)
      try {
        if (l) {
          this.#sql.exec('INSERT OR IGNORE INTO limited VALUES (?, ?)', name, '') // not told yet
          await this.#revoke(name, spend)
        }
        if (l?.of !== told.get(name)) (spend(), await this.env.ROOM.get(this.env.ROOM.idFromName(name)).limited(l))
        if (l) this.#limited(name, l)
        else this.#sql.exec('DELETE FROM limited WHERE room = ?', name)
      } catch (e) {
        console.error(`limit: ${(e as Error).message}`) // the next alarm does it
      }
      if (!left) return this.ctx.storage.setAlarm(Date.now() + 1000) // the rest
    }
    if (rows().length) await this.#watch()
    else if (this.#sql.exec('SELECT 1 FROM nets LIMIT 1').toArray().length) await this.#watch(nextDay(Date.now()))
  }
  // Cloudflare ends the link a few minutes later.
  async #revoke(name: string, spend: () => void) {
    const users = this.#sql.exec<{ user: string }>('SELECT user FROM keys WHERE room = ?', name).toArray()
    for (const { user } of users) {
      spend()
      const r = await this.#turn(`${encodeURIComponent(user)}/revoke`)
      if (!r.ok && r.status !== 404) throw new Error(`revoke: HTTP ${r.status}`)
      this.#sql.exec('DELETE FROM keys WHERE user = ?', user)
    }
  }
}

export default {
  async fetch(req, env) {
    const u = new URL(req.url),
      name = /^\/room\/([0-9a-f]{64})$/.exec(u.pathname)?.[1]
    if (!name) return new Response('duckdock relay: https://duckdock.dev\n', { status: u.pathname === '/' ? 200 : 404 })
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('a WebSocket', { status: 426 })
    const { success } = await env.CALLS.limit({ key: from(req, 4) })
    if (!success) return new Response('too many calls', { status: 429 })
    return env.ROOM.get(env.ROOM.idFromName(name)).fetch(req)
  },
} satisfies ExportedHandler<Env>
