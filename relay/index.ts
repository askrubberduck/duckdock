// The meeting service, a Cloudflare Worker (docs/remote.md): a phone finds its machine's room here and gets keys for
// Cloudflare's TURN once that machine says yes. A Room for each machine; one Meter gives and takes back the keys.
import { DurableObject } from 'cloudflare:workers'
import { z } from 'zod'

import { iceServers, type RelayLimit } from '../src/relay-schema.ts'
import { type Count, dayOf, KEY_S, limitOf, monthOf, QUERY } from './meter.ts'
import { type Keys, room, type Sock } from './room.ts'

type Env = {
  ROOM: DurableObjectNamespace<Room>
  METER: DurableObjectNamespace<Meter>
  CALLS: RateLimit
  ACCOUNT_ID: string
  TURN_KEY_ID: string
  TURN_KEY_TOKEN: string // secret
  ANALYTICS_TOKEN?: string // secret: Account Analytics, read
  OFF?: string // secret, set to anything: no keys, and those given are taken back
  DAY_GB: string
  MONTH_GB: string
  COUNT_S: string // the traffic is read again after this
  API?: string // a test's Cloudflare
}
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
    keys: (name) => meter(this.env).keys(name),
    limit: (name) => meter(this.env).limit(name),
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

const usage = z.object({
  errors: z.array(z.unknown()).max(0).nullish(), // with any, the counts may be missing
  data: z.object({
    viewer: z.object({
      accounts: z
        .array(
          z.object({
            month: z.array(z.object({ sum: z.object({ egressBytes: z.number() }) })),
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
  }
  get #limits() {
    return { off: !!this.env.OFF, dayGb: Number(this.env.DAY_GB), monthGb: Number(this.env.MONTH_GB) }
  }
  get #every() {
    return Number(this.env.COUNT_S) * 1000
  }
  #count = () => this.ctx.storage.kv.get<Count>('count')

  // The count read anew once it is old; a failed read leaves the last one, which limitOf trusts for a while.
  async #fresh() {
    const { off, dayGb, monthGb } = this.#limits
    if (off || (!dayGb && !monthGb) || Date.now() - (this.#count()?.at ?? 0) < this.#every) return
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
    const { month, day } = usage.parse(await r.json()).data.viewer.accounts[0]!
    this.ctx.storage.kv.put<Count>('count', {
      at: now,
      month: month[0]?.sum.egressBytes ?? 0,
      day: Object.fromEntries(day.map((x) => [x.dimensions.customIdentifier, x.sum.egressBytes])),
    })
  }

  async limit(name: string) {
    await this.#fresh()
    const l = limitOf(this.#count(), this.#limits, name)
    // The room tells its machine now; the alarm does, once it is over.
    if (l) (this.#limited(name, l), await this.#watch())
    return l
  }
  #limited = (name: string, l: RelayLimit) => this.#sql.exec('INSERT OR REPLACE INTO limited VALUES (?, ?)', name, l.of)
  async keys(name: string): Promise<Keys> {
    const limit = await this.limit(name)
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
  async #watch() {
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + this.#every)
  }
  override async alarm() {
    await this.#fresh()
    this.#sql.exec('DELETE FROM keys WHERE until < ?', Date.now())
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
      const l = limitOf(this.#count(), this.#limits, name)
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
    const { success } = await env.CALLS.limit({ key: req.headers.get('CF-Connecting-IP') ?? '' })
    if (!success) return new Response('too many calls', { status: 429 })
    return env.ROOM.get(env.ROOM.idFromName(name)).fetch(req)
  },
} satisfies ExportedHandler<Env>
