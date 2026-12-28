// The connections for commands on another host (protocol/box.ts), one for a pair of machines, apart from the chats'.
// The side that reaches the other one opens it. Whoever did, the chat's host (the source) asks and the other one (the
// executor) serves: it opens no stream itself. The executor serves only whom its human let in (box.grant, box.pool).
import { ALIVE, HostError, type MachineId, type Params } from '../protocol.ts'
import type { PeerHost } from '../settings-schema.ts'
import { createDialer, type Way } from './dial.ts'
import { limits } from './limits.ts'
import { createMux, type Mux } from './mux.ts'
import type { End } from './splice.ts'

const MAX_WAIT_MS = 30_000 // between two tries to reach a source
const TOO_OLD = 'update duckdock there: its version runs no commands for another host'

export function createBoxLink<S>(o: {
  machine: () => MachineId // this hostd's own
  from: () => PeerHost[] // the hosts whose chats may run commands here
  way: (host: string) => Way
  raw: (s: S) => End // a connection once its answer is written: no RPC any more
  serve: (source: MachineId, s: End) => void // a stream that a source opened
  log: (s: string) => void
}) {
  const { dial, stop: hangUp } = createDialer(TOO_OLD)
  let down = false

  // As the source: the ways to executors, those that called this machine and those it called. Apart: a machine that
  // calls may claim, or have copied, the id of one that this machine reaches by its alias.
  const joined = new Map<MachineId, Mux>()
  const called = new Map<string, Promise<Mux>>() // by machine and alias
  const keep = <K, V>(m: Map<K, V>, k: K, v: V, mux: Mux) => {
    m.set(k, v)
    void mux.closed.then(() => m.get(k) === v && m.delete(k))
  }
  const call = ({ machine, host = '' }: PeerHost) => {
    const k = `${machine} ${host}`,
      was = called.get(k)
    if (was) return was
    const next = dial(o.way(host), 'box.use', { machine: o.machine(), to: machine }).then((c) => {
      const mux = createMux(c, true, (s) => s.kill(), limits.boxLinkMs)
      keep(called, k, next, mux)
      return mux
    })
    called.set(k, next)
    next.catch(() => called.get(k) === next && called.delete(k))
    return next
  }

  // As the executor: the connections to sources, and the sources this machine calls until sync ends it. A machine may
  // have one of each way (via: this machine's alias for it, '' if it called); a newer one closes the older of its way.
  const sources = new Map<string, { machine: MachineId; mux: Mux }>()
  const calling = new Map<string, AbortController>()
  const allowed = (m: MachineId) => o.from().some((x) => x.machine === m)
  const serve = (m: MachineId, c: End, via: string) => {
    const k = `${m} ${via}`
    sources.get(k)?.mux.kill()
    const mux = createMux(c, !!via, (s) => (allowed(m) ? o.serve(m, s) : s.kill())),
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
  // The human, the pool or the source changed the grants: a source that is let in no more loses its connection, and what runs for it ends.
  function sync() {
    if (down) return
    for (const { machine, mux } of sources.values()) if (!allowed(machine)) mux.kill()
    const want = new Map(o.from().flatMap((x) => (x.host ? [[`${x.machine} ${x.host}`, x]] : [])))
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
        if (!allowed(machine))
          throw new HostError(
            'refused',
            'this host does not run commands for that one: the human chooses it again, in the chat or in the automation',
          )
        serve(machine, o.raw(s), '')
        return {}
      },
    },
    // A new stream to an executor. No way there now: kind disconnected, at once if it is the one that calls.
    open: async (to: PeerHost) => {
      const mux = to.host ? await call(to) : joined.get(to.machine)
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
