// The kits on each host as the library wants them (protocol.ts kit.*), from this client: what kit.list assigns a host
// against its kit.status, a kit sent (kit.get, relayed blob, kit.apply) where its version differs or wants placing again,
// dropped where the library no longer assigns it. No timer: a host's connect, its kits notification and the library's
// start a host's run; one run a host at a time, one asked meanwhile runs after it. A kit goes in its
// ready version (one that runs nothing, or approved); without one it waits for the approval. A kit whose file is gone
// stays where it is.
import { kitOn } from '../protocol.ts'
import { KIT_SOURCE } from './kit-look.ts'
import { relay } from './move.ts'
import type { Client } from './types.ts'

export function kitSync(o: { client: Client; log: (s: string) => void }) {
  const c = o.client
  const running = new Set<string>(),
    again = new Set<string>()
  const up = new Set<string>() // connected at the last look
  const call: Parameters<typeof relay>[0] = (h, m, p) => c.call(h, m, p)

  async function once(host: string) {
    const lib = await c.call(KIT_SOURCE, 'kit.list', {})
    const have = new Map((await c.call(host, 'kit.status', {})).kits.map((k) => [k.name, k]))
    for (const k of lib.kits) {
      const r = k.ready
      if (k.missing || !kitOn(k.hosts, host) || !r) continue
      const h = have.get(k.name)
      if (h && h.version === r.version && !h.redo) continue
      await (async () => {
        const b = await c.call(KIT_SOURCE, 'kit.get', { name: k.name })
        const moved = await relay(call, KIT_SOURCE, host, b, k.name, () => {})
        await c.call(host, 'kit.apply', { name: k.name, version: r.version, exec: r.exec, token: moved.token })
        o.log(`kit ${k.name} ${r.version.slice(0, 4)} on ${host}`)
      })().catch((e: Error) => o.log(`kit ${k.name} on ${host}: ${e?.message ?? e}`)) // the next kit still goes
    }
    for (const name of have.keys()) {
      if (lib.kits.some((k) => k.name === name && kitOn(k.hosts, host))) continue
      await c.call(host, 'kit.drop', { name }).then(
        () => o.log(`kit ${name} off ${host}`),
        (e: Error) => o.log(`kit ${name} off ${host}: ${e?.message ?? e}`),
      )
    }
  }
  // A hub's member gets its kits from the hub, not from here.
  const ours = (host: string) => {
    const h = c.hosts().find((x) => x.name === host)
    return !!h?.connected && !h.member?.name && !!c.hosts().find((x) => x.name === KIT_SOURCE)?.connected
  }
  function sync(host: string) {
    if (!ours(host)) return
    if (running.has(host)) return void again.add(host)
    running.add(host)
    void (async () => {
      do {
        again.delete(host)
        await once(host).catch((e: Error) => o.log(`kits on ${host}: ${e?.message ?? e}`))
      } while (again.has(host) && ours(host))
      running.delete(host)
    })()
  }
  const all = () => c.hosts().forEach((h) => sync(h.name))

  const off = c.on((u) => {
    // A host's own kits changed (its settings too: an agent on or off, a dir moved): a redo may be due there.
    if (u.type === 'kits') return u.library ? u.host === KIT_SOURCE && all() : sync(u.host)
    if (u.type !== 'hosts') return
    const src = c.hosts().find((h) => h.name === KIT_SOURCE)?.connected && !up.has(KIT_SOURCE)
    for (const h of c.hosts()) {
      if (h.connected && (!up.has(h.name) || src)) sync(h.name)
      if (h.connected) up.add(h.name)
      else up.delete(h.name)
    }
  })
  return { stop: off, sync }
}
