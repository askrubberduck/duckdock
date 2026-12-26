// Commands on another host as both frontends say them: which hosts there are, and how one of them lets another one in.
import { t } from '../i18n/index.ts'
import type { LendRow, LendStatus, PeerHost } from '../protocol.ts'
import type { Role } from './look.ts'
import { ago } from './store.ts'
import type { Client } from './types.ts'

// A host that this client reaches: host: its name here. name: the same, but this machine's own.
export type Peer = LendStatus & { host: string; name: string }
type Call = Client['call']
export async function peersOf(call: Call, hosts: string[]): Promise<Peer[]> {
  const all = await Promise.allSettled(
    hosts.map(async (host) => {
      const s = await call(host, 'lend.status', {})
      return { ...s, host, name: host === 'local' ? s.hostname : host }
    }),
  )
  return all.flatMap((x) => (x.status === 'fulfilled' ? [x.value] : []))
}
const peer = ({ machine, name }: Peer, host?: string): PeerHost => ({ machine, name, ...(host && { host }) })
// source sends its commands to x. This machine calls the other hosts by the names it has for them, and none calls it.
// Of two other hosts the source calls, by that name too.
export const executorOf = (x: Peer) => peer(x, x.host === 'local' ? undefined : x.host)
export const letIn = (x: Peer, source: Peer, on = true) => {
  const rest = (x.lend?.from ?? []).filter((y) => y.machine !== source.machine)
  const from = on ? [...rest, peer(source, x.host === 'local' ? source.host : undefined)] : rest
  return { lend: { ...(on && { on: true }), from } }
}
// Whether source gets through to it by itself, or an error. Just let in, an executor that calls the source needs a moment.
export async function reach(call: Call, source: string, executor: PeerHost) {
  for (let i = 0; ; i++)
    try {
      return await call(source, 'lend.check', { executor })
    } catch (e) {
      if (i === 4) throw e
      await new Promise((r) => setTimeout(r, 1000))
    }
}

export const lendLook = (b: LendRow): { role: Role; word: string } =>
  b.state === 'run'
    ? { role: 'ok', word: t('sandbox.state.run') }
    : { role: 'muted', word: t(`lend.state.${b.state}`, { ago: ago(Date.now() - b.at) }) }
