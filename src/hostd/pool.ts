// The pool as this hostd knows it (protocol/rpc-box.ts box.pool): the other hosts that may run commands here, and that the
// chats here may run theirs on. A client gives its list, and the hub gives its members another one: each is whole, and
// takes the place of the giver's own list alone. A host that left them all is out.
import type { MachineId, Params, PeerHost, PoolHost } from '../protocol.ts'

// Who gives a hub's list. A host has one hub at most, so the list of the next one takes the place of the last one's.
export const hubGiver = (hub: string) => `hub:${hub}`
const isHub = (by: string) => by.startsWith(hubGiver(''))

export function createPool(o: {
  machine: () => MachineId // this hostd's own
  kept: { get: () => Record<string, PoolHost[]>; set: (l: Record<string, PoolHost[]>) => void }
  give: () => boolean // this host takes the pool's commands
  near: (m: MachineId) => boolean // that host has a connection to here
  changed: () => void
}) {
  const all = () => Object.values(o.kept.get()).flat()
  const put = (next: Record<string, PoolHost[]>) => {
    if (JSON.stringify(next) === JSON.stringify(o.kept.get())) return
    o.kept.set(next)
    o.changed()
  }
  const peer = ({ machine, name, host }: PoolHost, by = !!host): PeerHost => ({
    ...{ machine, name },
    ...(by && host && { host }),
  })
  return {
    set({ by, hosts, away = [] }: NonNullable<Params<'box.pool'>['set']>) {
      const { [by]: was = [], ...rest } = o.kept.get(),
        mine = (hosts ?? []).filter((x) => x.machine !== o.machine())
      const next = [...mine, ...was.filter((x) => away.includes(x.name) && !mine.some((y) => y.machine === x.machine))]
      const others = isHub(by) ? Object.fromEntries(Object.entries(rest).filter(([x]) => !isHub(x))) : rest
      put(hosts ? { ...others, [by]: next } : others)
    },
    forget(by?: string) {
      const { [by ?? '']: _, ...rest } = o.kept.get()
      put(by === undefined ? {} : rest)
    },
    // With no other host too: a chat that is open takes the first one that comes.
    on: () => Object.keys(o.kept.get()).length > 0,
    // Whether a client gave a list: a hub's alone keeps no pool on.
    given: () => Object.keys(o.kept.get()).some((x) => !isHub(x)),
    // Those whose chats may run commands here, each with its address if this hostd is the one that calls.
    from: () => (o.give() ? all().map((x) => peer(x, !!x.calls)) : []),
    // Those that this hostd calls, and joins for each other, whether it takes commands itself or not.
    relay: () => all().flatMap((x) => (x.calls ? [peer(x)] : [])),
    // Who can join this host and m: the hub first, for it is always there.
    via: (m: MachineId) =>
      Object.entries(o.kept.get())
        .sort(([a], [b]) => Number(isHub(b)) - Number(isHub(a)))
        .flatMap(([, l]) => l.flatMap((x) => (x.machine === m && x.via) || [])),
    nameOf: (m: MachineId) => all().find((x) => x.machine === m)?.name,
    // Those that the chats here may use, each once: by its own connection to here if it has one, else as this one calls it.
    hosts: () => {
      const by = new Map<MachineId, PeerHost>()
      for (const x of all()) {
        const p = o.near(x.machine) ? { machine: x.machine, name: x.name } : peer(x)
        if (!by.has(x.machine) || (p.host && !by.get(x.machine)!.host && !o.near(x.machine))) by.set(x.machine, p)
      }
      return [...by.values()]
    },
  }
}
export type Pool = ReturnType<typeof createPool>
