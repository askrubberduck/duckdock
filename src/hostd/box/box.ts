// Commands in containers (protocol/box.ts) on this hostd: the containers here (box/host.ts), what their chats' hosts
// ask of them (box/serve.ts), this one too, and the connections to other hosts (box/link.ts). The chats' side is
// sessions/box.ts: open is its way to a host.
import { hostname } from 'node:os'

import type { Lifetime } from '../../lib/lifetime.ts'
import { errorHead } from '../../lib/redact.ts'
import { limits } from '../../node/limits.ts'
import { runFile } from '../../node/proc.ts'
import { HostError, type MachineId, type Params, type Result, type WorkspaceId } from '../../protocol.ts'
import type { BoxSettings, PeerHost } from '../../schema/settings.ts'
import type { Way } from '../dial.ts'
import { type End, endPair } from '../splice.ts'
import { boxState } from './ask.ts'
import { createBoxHost, OWN, type Places } from './host.ts'
import { createBoxLink } from './link.ts'
import { createPool, type PoolList } from './pool.ts'
import { createBoxServe } from './serve.ts'

export function createBoxes<S>(o: {
  home: string
  life: Lifetime
  machine: () => MachineId // this hostd's own
  settings: () => BoxSettings | undefined
  alive: (w: WorkspaceId) => boolean
  // The hosts whose chats may run commands here, and only the human lets one in.
  grants: { get: () => PeerHost[]; set: (l: PeerHost[]) => void }
  pool: { get: () => Record<string, PoolList>; set: (l: Record<string, PoolList>) => void }
  poolChanged: () => void
  // gVisor, once, as this host comes into the pool: the pool's sandboxes need it.
  gvisor: { tried: () => boolean; install: () => void }
  way: (host: string) => Way
  raw: (s: S) => End
  redact: (s: string) => string
  log: (s: string) => void
}) {
  const { get, set } = o.grants
  let down = false
  const boxes = createBoxHost({
    ...o,
    nameOf: (m) => get().find((x) => x.machine === m)?.name ?? pool.nameOf(m),
    complain: (e) => void (down || o.log(`containers: ${errorHead(e, o.redact)}`)),
  })
  const gives = () => o.settings()?.give !== false
  const pool = createPool({
    ...{ machine: o.machine, kept: o.pool, give: gives, near: (m) => link.near(m) },
    changed: () => (
      link.sync(),
      o.poolChanged(),
      clearTimeout(soon),
      (soon = setTimeout(sandboxes, limits.poolReadyMs))
    ),
  })
  let soon: Timer | undefined
  // With no password to ask for: else the human's button does it, and the host takes the pool's other commands.
  async function sandboxes() {
    if (down || !pool.hosts().length || o.gvisor.tried()) return
    if ((await boxes.state().catch(() => null))?.state !== 'gvisor') return
    const root = process.getuid?.() === 0 || (await runFile(['sudo', '-n', 'true'], { timeoutMs: 10_000 })).code === 0
    if (root && !down) o.gvisor.install()
  }
  // Not one of the pool: it stays as long as the human has it in duckdock.
  const revoke = (m: MachineId) => {
    const had = get(),
      left = had.filter((x) => x.machine !== m)
    if (left.length === had.length) return
    set(left)
    link.sync()
  }
  const serve = createBoxServe({ ...o, boxes, gives, leave: (w) => void (w !== OWN && revoke(w)) })
  const link = createBoxLink<S>({
    ...o,
    from: () => [...get(), ...pool.from()],
    relay: pool.relay,
    via: pool.via,
    serve,
  })
  boxes.start(o.life)
  o.life.add(() => {
    down = true
    clearTimeout(soon)
    link.stop()
  })
  link.sync()
  o.life.every(limits.poolExpireMs, pool.expire, { unref: true, name: 'timer pool lists' })
  return {
    pool,
    places: { room: () => boxes.room(true), reserve: boxes.reserve, reserveNow: boxes.reserveNow } satisfies Places,
    settingsChanged: () => (link.sync(), gives() || boxes.endPool()),
    // A new stream to a host's containers; none: this one's.
    open: async (to?: PeerHost) => {
      if (to) return link.open(to)
      const [ask, answer] = endPair()
      void serve(OWN, answer)
      return ask
    },
    handlers: {
      ...link.handlers,
      'box.grant': ({ from }: Params<'box.grant'>): Result<'box.grant'> => {
        if (from.machine === o.machine()) throw new HostError('refused', 'this is the same host')
        const had = get()
        set([...had.filter((x) => x.machine !== from.machine), from])
        link.sync()
        return { fresh: !had.some((x) => x.machine === from.machine) }
      },
      'box.revoke': ({ machine }: Params<'box.revoke'>) => (revoke(machine), {}),
      'box.pool': ({ set: l }: Params<'box.pool'>): Result<'box.pool'> => {
        if (l) pool.set(l)
        return { machine: o.machine(), on: pool.given() }
      },
      'box.check': async ({ to }: Params<'box.check'>) => boxState(await link.open(to)),
      'box.list': async ({ refresh }: Params<'box.list'>): Promise<Result<'box.list'>> => ({
        machine: o.machine(),
        hostname: hostname().replace(/\.(local|lan)$/, ''),
        from: get(),
        auto: true,
        pool: {
          hosts: pool.hosts(),
          by: pool.givers(),
          give: gives(),
          ...(pool.on() && (await boxes.now())),
        },
        ...(await boxes.list(refresh)),
      }),
      'box.stop': async (p: Params<'box.stop'>) => (await boxes.stop(p.machine ?? OWN, p.name), {}),
      'box.drop': async (p: Params<'box.drop'>) => (await boxes.drop(p.machine ?? OWN, p.name), {}),
    },
  }
}
