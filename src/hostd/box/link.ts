// The connections for commands on another host (protocol/box.ts), one for a pair of machines, apart from the chats'.
// The side that reaches the other one opens it. Whoever did, the chat's host (the source) asks and the other one (the
// executor) serves: it opens no stream itself. The executor serves only whom its human let in (box.grant, box.pool).
// Two hosts of the pool that cannot reach each other go through the one that calls both: the source's stream says where
// to, that one says whose it is, and joins the two.
import { ttlCache } from '../../lib/cache.ts'
import { rpcLine } from '../../lib/lines.ts'
import { limits } from '../../node/limits.ts'
import { ALIVE, HostError, isKind, type MachineId, type Params } from '../../protocol.ts'
import { type BoxHop, boxHop } from '../../schema/params/box.ts'
import { parse, type PeerHost } from '../../schema/settings.ts'
import { createDialer, type Way } from '../dial.ts'
import { createMux, type Mux } from '../mux.ts'
import { type End, taker, through } from '../splice.ts'

const MAX_WAIT_MS = 30_000 // between two tries to reach a source
const REFUSED =
  'this host does not run commands for that one: the human chooses it again, in the chat or in the automation'
const TOO_OLD = 'update duckdock there: its version runs no commands for another host'
const bytes = (line: string) => new TextEncoder().encode(line)
const hopLine = (h: BoxHop) => bytes(`${JSON.stringify(h)}\n`)
const hopOf = (line: string) => {
  try {
    return parse(boxHop, JSON.parse(line), '')
  } catch {} // an ask, or none that box/serve.ts takes
}
async function* after(line: string, rest: AsyncIterable<Uint8Array>) {
  yield bytes(`${line}\n`)
  yield* rest
}

export function createBoxLink<S>(o: {
  machine: () => MachineId // this hostd's own
  from: () => PeerHost[] // the hosts whose chats may run commands here
  relay: () => PeerHost[] // the hosts that this one calls and joins for each other
  via: (m: MachineId) => MachineId[] // those that can join this host and m
  way: (host: string) => Way
  raw: (s: S) => End // a connection once its answer is written: no RPC any more
  serve: (source: MachineId, s: End) => Promise<void> // a stream that a source opened
  log: (s: string) => void
}) {
  const { dial, stop: hangUp } = createDialer(TOO_OLD)
  let down = false

  // As the source: the ways to executors, those that called this machine and those it called. Apart: a machine that
  // calls may claim, or have copied, the id of one that this machine reaches by its alias.
  const joined = new Map<MachineId, Mux>()
  const called = new Map<string, Promise<Mux>>() // by machine and alias
  const ready = new Map<string, Mux>() // those of called that are there
  const failed = ttlCache<true>(limits.boxDirectMs, 200) // no way there just now: go through another host at once
  const keep = <K, V>(m: Map<K, V>, k: K, v: V, mux: Mux) => {
    m.set(k, v)
    void mux.closed.then(() => m.get(k) === v && m.delete(k))
  }
  const keyOf = ({ machine, host = '' }: PeerHost) => `${machine} ${host}`
  const call = (to: PeerHost) => {
    const { machine, host = '' } = to,
      k = keyOf(to),
      was = called.get(k)
    if (was) return was
    const next = dial(o.way(host), 'box.use', { machine: o.machine(), to: machine }).then((c) => {
      const mux = createMux(c, true, (s) => s.kill(), limits.boxLinkMs)
      keep(called, k, next, mux)
      keep(ready, k, mux, mux)
      return mux
    })
    called.set(k, next)
    next.catch((e: unknown) => {
      if (!isKind(e, 'refused')) failed.set(k, true)
      if (called.get(k) === next) called.delete(k)
    })
    return next
  }

  // As the executor: the connections to sources, and the sources this machine calls until sync ends it. A machine may
  // have one of each way (via: this machine's alias for it, '' if it called); a newer one closes the older of its way.
  const sources = new Map<string, { machine: MachineId; mux: Mux }>()
  const calling = new Map<string, AbortController>()
  const has = (l: PeerHost[], m: MachineId) => l.some((x) => x.machine === m)
  const allowed = (m: MachineId) => has(o.from(), m)
  // The streams that go on here, each while its hosts may: a connection can outlive that.
  const streams = new Map<End, () => boolean>()
  async function held(s: End, may: () => boolean, run: () => Promise<void>) {
    if (!may()) throw new HostError('refused', REFUSED)
    streams.set(s, may)
    await run().finally(() => streams.delete(s))
  }
  async function accept(m: MachineId, s: End) {
    try {
      const { line, rest } = taker(s.read)
      const first = await line(),
        hop = hopOf(first)
      if (!hop) {
        const ask = { ...s, read: after(first, rest()) }
        return void (allowed(m)
          ? await held(
              s,
              () => allowed(m),
              () => o.serve(m, ask),
            )
          : s.kill())
      }
      const on = { ...s, read: rest() }
      if (hop.op === 'from') {
        const { machine } = hop
        return await held(
          s,
          () => allowed(machine) && o.via(machine).includes(m),
          () => o.serve(machine, on),
        )
      }
      const to = o.relay().find((x) => x.machine === hop.to)
      await held(
        s,
        () => has(o.relay(), m) && has(o.relay(), hop.to),
        async () => {
          const far = (await call(to!)).open()
          void far.write(hopLine({ op: 'from', machine: m }))
          await through(on, far)
        },
      )
    } catch (e) {
      const { message } = e as Error
      void s.write(bytes(rpcLine({ id: 1, error: { message, ...(e instanceof HostError && { kind: e.kind }) } })))
      void s.end()
    }
  }
  const serve = (m: MachineId, c: End, via: string) => {
    const k = `${m} ${via}`
    sources.get(k)?.mux.kill()
    const mux = createMux(c, !!via, (s) => void accept(m, s)),
      x = { machine: m, mux }
    keep(sources, k, x, mux)
    return mux
  }
  async function attend({ machine, host = '', name }: PeerHost, stop: AbortSignal) {
    let said = ''
    for (let wait = limits.boxRetryMs; !stop.aborted; wait = Math.min(wait * 2, MAX_WAIT_MS)) {
      try {
        const mux = serve(machine, await dial(o.way(host), 'box.join', { machine: o.machine() }, stop), host)
        const since = Date.now()
        said = ''
        await mux.closed
        if (Date.now() - since > ALIVE.deadMs) wait = limits.boxRetryMs
      } catch (e) {
        const why = (e as Error).message
        if (!stop.aborted && why !== said) o.log(`commands of ${name}: ${(said = why)}`)
      }
      if (!stop.aborted) await Bun.sleep(wait)
    }
  }
  // The human, the pool or the source changed the grants: what runs for a source that is let in no more ends, and so does
  // its connection, unless this host joins it to others.
  function sync() {
    if (down) return
    const all = [...o.from(), ...o.relay()]
    for (const { machine, mux } of sources.values()) if (!has(all, machine)) mux.kill()
    for (const [s, may] of streams) if (!may()) s.kill()
    const want = new Map(all.flatMap((x) => (x.host ? [[`${x.machine} ${x.host}`, x]] : [])))
    for (const [k, ctl] of calling) if (!want.has(k)) (ctl.abort(), calling.delete(k))
    for (const [k, x] of want) {
      if (sources.has(k)) continue
      calling.get(k)?.abort() // it may sleep long after a failure
      const ctl = new AbortController()
      calling.set(k, ctl)
      void attend(x, ctl.signal)
    }
  }

  return {
    handlers: {
      'box.join': ({ machine }: Params<'box.join'>, s: S) => {
        joined.get(machine)?.kill()
        const mux = createMux(o.raw(s), false, (x) => x.kill())
        keep(joined, machine, mux, mux)
        return {}
      },
      'box.use': ({ machine, to }: Params<'box.use'>, s: S) => {
        if (to !== o.machine()) throw new HostError('stale', 'this host is another machine than the one asked for')
        if (!allowed(machine)) throw new HostError('refused', REFUSED)
        serve(machine, o.raw(s), '')
        return {}
      },
    },
    // A new stream to an executor: straight, else through a host that calls both. The straight way goes first: it has the
    // human's own grant too. No way there now: kind disconnected, at once if it is the one that calls.
    open: async (to: PeerHost) => {
      const k = keyOf(to)
      let mux = to.host ? ready.get(k) : joined.get(to.machine)
      const hops = () => (mux ? [] : o.via(to.machine).flatMap((m) => joined.get(m) ?? []))
      if (to.host && hops().length) {
        // one that failed lately is tried for the next stream, and this one does not wait for it
        const wait = failed.get(k) ? 0 : limits.boxStraightMs,
          got = call(to).catch(() => undefined)
        if (wait) mux = (await Promise.race([got, Bun.sleep(wait)])) || undefined
      }
      const [hop] = hops()
      if (hop) {
        const s = hop.open()
        void s.write(hopLine({ op: 'relay', to: to.machine }))
        return s
      }
      if (to.host) mux ??= await call(to)
      if (!mux) throw new HostError('disconnected', `${to.name} is not connected`)
      return mux.open()
    },
    near: (m: MachineId) => joined.has(m),
    sync,
    stop() {
      down = true
      for (const ctl of calling.values()) ctl.abort()
      for (const m of [...[...sources.values()].map((x) => x.mux), ...joined.values()]) m.kill()
      hangUp()
    },
  }
}
