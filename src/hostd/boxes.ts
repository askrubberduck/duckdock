// Commands in containers (protocol/box.ts) on this hostd: the containers here (box-host.ts), what their chats' hosts
// ask of them (box-serve.ts), this one too, and the connections to other hosts (box-link.ts). The chats' side is
// sessions-box.ts: open is its way to a host.
import { hostname } from 'node:os'

import type { Lifetime } from '../lifetime.ts'
import { HostError, type MachineId, type Params, type Result, type WorkspaceId } from '../protocol.ts'
import type { BoxSettings, PeerHost } from '../settings-schema.ts'
import { boxState } from './box-ask.ts'
import { createBoxHost, OWN } from './box-host.ts'
import { createBoxLink } from './box-link.ts'
import { createBoxServe } from './box-serve.ts'
import type { Way } from './dial.ts'
import { errorHead } from './redact.ts'
import { type End, endPair } from './splice.ts'

export function createBoxes<S>(o: {
  home: string
  life: Lifetime
  machine: () => MachineId // this hostd's own
  settings: () => BoxSettings | undefined
  alive: (w: WorkspaceId) => boolean
  // The hosts whose chats may run commands here, and only the human lets one in.
  grants: { get: () => PeerHost[]; set: (l: PeerHost[]) => void }
  way: (host: string) => Way
  raw: (s: S) => End
  redact: (s: string) => string
  log: (s: string) => void
}) {
  const { get, set } = o.grants
  let down = false
  const boxes = createBoxHost({
    ...o,
    nameOf: (m) => get().find((x) => x.machine === m)?.name,
    complain: (e) => void (down || o.log(`containers: ${errorHead(e, o.redact)}`)),
  })
  const revoke = (m: MachineId) => {
    const had = get(),
      left = had.filter((x) => x.machine !== m)
    if (left.length === had.length) return
    set(left)
    link.sync()
  }
  const serve = createBoxServe({ ...o, boxes, leave: (w) => void (w !== OWN && revoke(w)) })
  const link = createBoxLink<S>({ ...o, from: get, serve })
  boxes.start(o.life)
  o.life.add(() => {
    down = true
    link.stop()
  })
  link.sync()
  return {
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
      'box.check': async ({ to }: Params<'box.check'>) => boxState(await link.open(to)),
      'box.list': async ({ refresh }: Params<'box.list'>): Promise<Result<'box.list'>> => ({
        machine: o.machine(),
        hostname: hostname().replace(/\.(local|lan)$/, ''),
        from: get(),
        auto: true,
        ...(await boxes.list(refresh)),
      }),
      'box.stop': async (p: Params<'box.stop'>) => (await boxes.stop(p.machine ?? OWN, p.name), {}),
      'box.drop': async (p: Params<'box.drop'>) => (await boxes.drop(p.machine ?? OWN, p.name), {}),
    },
  }
}
