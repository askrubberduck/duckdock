// The kits on each host as the library wants them (protocol.ts kit.*): what kit.list assigns a host against its
// kit.status, a kit sent (kit.get, relayed blob, kit.apply) where its version differs or wants placing again, dropped
// where the library no longer assigns it. One owner a route: the source's hostd places on itself and its hub's members
// (hostd/hub.ts), a client on the Mac on the rest (kitSyncClient). No timer: a host's connect, its kits notification
// and the library's start a host's run; one run a host at a time, one asked meanwhile runs after it. A kit goes in its
// ready version (one that runs nothing, or approved); without one it waits for the approval. A kit whose file is gone
// stays where it is, and while the library waits for another's (pending) nothing is dropped anywhere.
import { isKind, kitOn, type Method, type Params, type Result } from '../protocol.ts'
import { kitSource } from './kit-look.ts'
import { relay } from './move.ts'
import type { Client, ClientUpdate, HostState } from './types.ts'

type Call = <M extends Method>(host: string, method: M, params: Params<M>) => Promise<Result<M>>

export function kitSync(o: {
  call: Call // any host's, the source's too
  targets: () => string[] // the connected hosts this side places kits on
  source: () => string | null // the library's host; null: none to read now
  alias?: (host: string) => string // a target's name in the kits' hosts (the hub's own: its alias on the client)
  log: (s: string) => void
}) {
  const as = o.alias ?? ((h: string) => h)
  const skip = new Set<string>() // refused kind hub: its hub places its kits, till its next connect
  const running = new Set<string>(),
    again = new Set<string>()

  async function once(host: string, src: string) {
    const lib = await o.call(src, 'kit.list', {})
    if (lib.pending) return // the library is not whole here yet: nothing placed, nothing dropped
    const have = new Map((await o.call(host, 'kit.status', {})).kits.map((k) => [k.name, k]))
    const name = as(host)
    for (const k of lib.kits) {
      if (skip.has(host)) return
      const r = k.ready
      if (k.missing || !kitOn(k.hosts, name) || !r) continue
      const h = have.get(k.name)
      if (h && h.version === r.version && !h.redo) continue
      await (async () => {
        const b = await o.call(src, 'kit.get', { name: k.name })
        const moved = await relay(o.call, src, host, b, k.name, () => {})
        await o.call(host, 'kit.apply', { name: k.name, version: r.version, exec: r.exec, token: moved.token })
        o.log(`kit ${k.name} ${r.version.slice(0, 4)} on ${host}`)
      })().catch(refused(`kit ${k.name} on ${host}`, host)) // the next kit still goes
    }
    for (const kit of have.keys()) {
      if (skip.has(host)) return
      if (lib.kits.some((k) => k.name === kit && kitOn(k.hosts, name))) continue
      await o
        .call(host, 'kit.drop', { name: kit })
        .then(() => o.log(`kit ${kit} off ${host}`), refused(`kit ${kit} off ${host}`, host))
    }
  }
  // A host that refuses kind hub joined a hub after this side last looked: left to it.
  const refused = (what: string, host: string) => (e: Error) => {
    if (isKind(e, 'hub')) skip.add(host)
    o.log(`${what}: ${e?.message ?? e}`)
  }
  const ours = (host: string) => o.targets().includes(host) && !skip.has(host)
  function sync(host: string) {
    if (!o.source() || !ours(host)) return
    if (running.has(host)) return void again.add(host)
    running.add(host)
    void (async () => {
      do {
        again.delete(host)
        const src = o.source() // each round: a hub's move between two
        if (!src) break
        await once(host, src).catch((e: Error) => o.log(`kits on ${host}: ${e?.message ?? e}`))
      } while (again.has(host) && ours(host))
      running.delete(host)
    })()
  }
  // connected: a host just back, which a refusal held off before.
  return { sync, all: () => o.targets().forEach(sync), connected: (host: string) => void skip.delete(host) }
}

// The library's copy from one source to another (a hub's move): its snapshot, relayed, in place of the new one's.
export async function copyLibrary(call: Call, from: string, to: string) {
  const b = await call(from, 'library.export', {})
  const moved = await relay(call, from, to, b, 'kit library', () => {})
  await call(to, 'library.import', { token: moved.token })
}

// The Mac's route: every connected host but the hub and its members (the hub places their kits), from the source.
// A library that waits for another's (pending) gets its copy once that host is connected.
export function kitSyncClient(o: { client: Client; log: (s: string) => void }) {
  const c = o.client
  const src = () => {
    const s = kitSource(c.hosts())
    return s && c.hosts().find((h) => h.name === s)?.connected ? s : null
  }
  const mine = (h: HostState) => h.connected && !h.member?.name && !h.hub?.length
  const s = kitSync({
    call: (h, m, p) => c.call(h, m, p),
    targets: () =>
      c
        .hosts()
        .filter(mine)
        .map((h) => h.name),
    source: src,
    log: o.log,
  })
  let copying = false
  const pending = async () => {
    const to = src()
    if (!to || copying) return
    const from = (await c.call(to, 'kit.list', {}).catch(() => null))?.pending
    if (!from || !c.hosts().find((h) => h.name === from)?.connected) return
    copying = true
    await copyLibrary((h, m, p) => c.call(h, m, p), from, to)
      .then(
        () => o.log(`kit library copied from ${from} to ${to}`),
        (e: Error) => o.log(`kit library from ${from}: ${e.message}`),
      )
      .finally(() => (copying = false))
  }
  const up = new Set<string>() // connected at the last look
  let was: string | null = null // the source at the last look
  const off = c.on((u: ClientUpdate) => {
    // A host's own kits changed (its settings too: an agent on or off, a dir moved): a redo may be due there.
    if (u.type === 'kits') return u.library ? u.host === src() && (s.all(), void pending()) : s.sync(u.host)
    if (u.type !== 'hosts') return
    const before = new Set(up)
    up.clear()
    for (const h of c.hosts()) if (h.connected) up.add(h.name)
    const back = [...up].filter((h) => !before.has(h))
    back.forEach(s.connected)
    const source = src(),
      moved = source !== was
    was = source
    if (!back.length && !moved) return
    void pending()
    if (moved) return s.all()
    if (source && back.includes(source)) s.all()
    else back.forEach(s.sync)
  })
  return { stop: off, sync: s.sync }
}
