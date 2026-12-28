// The pool (protocol/rpc-box.ts box.pool): each host gets the list of the others, so all of them take each other's
// commands. The human has a host in duckdock: that is the consent, and no chat asks for one. Two give lists, each its
// own: this machine's client, for every host that it has, and a hub, for itself and its members with no client open.
// A host that comes or goes starts a run, one at a time. Each list goes again every day, or its host drops it (hostd/pool.ts). One that failed goes again: a host left out must hear of it.
import { hostname } from 'node:os'

import { isKind, type MachineId, type PoolHost } from '../protocol.ts'
import type { Call } from './move.ts'
import type { Client } from './types.ts'

const RETRY_MS = 5000,
  RETRY_MAX = 5 * 60_000,
  AGAIN_MS = 24 * 3_600_000
type Known = { machine: MachineId } | 'old'
export function poolSync(o: {
  call: Call
  by: () => string // whose lists these are
  me: string // among hosts, the one on this machine: it calls all the others, and none calls it
  hosts: () => { name: string; connected: boolean }[]
  title: (host: string) => string // the name that the others show for it
  // Another host than me calls to by the name that it has here, if its own ssh knows that.
  aliases: boolean
  on: () => boolean | Promise<boolean>
  log: (s: string) => void
}) {
  const known = new Map<string, Known>(),
    sent = new Map<string, { text: string; at: number }>(),
    up = new Set<string>()
  const ask = async (host: string) => {
    try {
      known.set(host, { machine: (await o.call(host, 'box.pool', {})).machine })
    } catch (e) {
      if (isKind(e, 'unknown_method')) known.set(host, 'old') // before 0.16.0: it works without the pool
      else throw e
    }
  }
  const listFor = (to: string, on: boolean) => {
    if (!on) return { by: o.by() }
    const name = o.title(o.me)
    const mid = known.get(o.me)
    const others = o.hosts().filter((h) => h.name !== to)
    const hosts = others.flatMap(({ name }): PoolHost[] => {
      const k = known.get(name)
      if (!k || k === 'old') return []
      const calls = to === o.me
      return [
        {
          ...{ machine: k.machine, name: o.title(name) },
          ...(name !== o.me && (calls || o.aliases) && { host: name }),
          ...(calls && { calls }),
          ...(!calls && name !== o.me && mid && mid !== 'old' && { via: mid.machine }),
        },
      ]
    })
    return { by: o.by(), name, hosts, away: others.filter((h) => !known.has(h.name)).map((h) => o.title(h.name)) }
  }
  let failed = false,
    stopped = false
  const fail = (name: string, e: Error) => {
    failed = true
    o.log(`pool: ${name}: ${e.message}`)
  }
  async function once() {
    failed = false
    const now = o.hosts().filter((h) => h.connected)
    for (const h of up) if (!now.some((x) => x.name === h)) (up.delete(h), sent.delete(h))
    // One just back may be another build now.
    const back = now.filter((h) => !up.has(h.name))
    await Promise.all(
      back.map(async ({ name }) => {
        await ask(name).then(
          () => up.add(name),
          (e: Error) => fail(name, e),
        )
      }),
    )
    const on = await o.on()
    if (stopped) return
    await Promise.all(
      [...up].map(async (name) => {
        if (known.get(name) === 'old') return
        const set = listFor(name, on),
          text = JSON.stringify(set)
        const was = sent.get(name)
        if (was?.text === text && Date.now() - was.at < AGAIN_MS) return
        try {
          await o.call(name, 'box.pool', { set })
          sent.set(name, { text, at: Date.now() })
        } catch (e) {
          fail(name, e as Error)
        }
      }),
    )
  }
  let running = false,
    again = false,
    wait = RETRY_MS
  let timer: Timer | undefined
  async function sync() {
    clearTimeout(timer)
    if (running) return void (again = true)
    running = true
    do {
      again = false
      await once().catch((e: unknown) => fail('this machine', e as Error))
    } while (again && !stopped)
    running = false
    if (stopped) return
    if (failed) {
      timer = setTimeout(() => void sync(), wait)
      wait = Math.min(wait * 2, RETRY_MAX)
    } else {
      wait = RETRY_MS
      // As the oldest one is a day old, however often a host came or went meanwhile.
      const oldest = Math.min(Date.now(), ...[...sent.values()].map((x) => x.at))
      timer = setTimeout(() => void sync(), oldest + AGAIN_MS - Date.now())
      timer.unref?.()
    }
  }
  return {
    sync: () => void sync(),
    stop() {
      stopped = true
      clearTimeout(timer)
    },
  }
}

// This machine's: every host that it has, while the containers' beta is on.
export function poolSyncClient(o: { client: Client; by: string; on: () => boolean; log: (s: string) => void }) {
  const { client: c } = o
  const me = hostname().replace(/\.(local|lan)$/, '')
  const s = poolSync({
    ...{ by: () => o.by, on: o.on, log: o.log, me: 'local', aliases: true },
    call: (h, m, p) => c.call(h, m, p),
    hosts: () => c.hosts().map(({ name, connected }) => ({ name, connected })),
    title: (h) => (h === 'local' ? me : h),
  })
  let seen = ''
  const off = c.on((u) => {
    if (u.type !== 'hosts') return
    const now = JSON.stringify(c.hosts().map((h) => [h.name, h.connected]))
    if (now === seen) return
    seen = now
    s.sync()
  })
  return { stop: () => (off(), s.stop()), sync: s.sync }
}
