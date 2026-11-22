// The kits on each host as the library wants them (protocol.ts kit.*), from this client: what kit.list assigns a host
// against its kit.status, a kit sent (kit.get, relayed blob, kit.apply) where its version differs or wants placing again,
// dropped where the library no longer assigns it. No timer: a host's connect and the library's kits notification start
// a host's run; one run a host at a time, one asked meanwhile runs after it. A kit whose exec is not '' waits for its
// approval; a kit whose file is gone stays where it is.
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
      if (k.missing || !kitOn(k.hosts, host) || k.exec !== '') continue
      const h = have.get(k.name)
      if (h && h.version === k.version && !h.redo) continue
      const b = await c.call(KIT_SOURCE, 'kit.get', { name: k.name })
      const moved = await relay(call, KIT_SOURCE, host, b, k.name, () => {})
      await c.call(host, 'kit.apply', { name: k.name, version: k.version, exec: k.exec, token: moved.token })
      o.log(`kit ${k.name} ${k.version.slice(0, 4)} on ${host}`)
    }
    for (const name of have.keys()) {
      if (lib.kits.some((k) => k.name === name && kitOn(k.hosts, host))) continue
      await c.call(host, 'kit.drop', { name })
      o.log(`kit ${name} off ${host}`)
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
    if (u.type === 'kits' && u.library && u.host === KIT_SOURCE) return all()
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
