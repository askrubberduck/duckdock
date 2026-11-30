// The kits pages' reads for both frontends (app Settings › Kits, TUI /kits): the library on the kits' source and each
// connected host's kits, kept by the hosts domain (scope.ts readKitLib, readKits), and the library's actions, each
// reading again what it changed.
import { useEffect } from 'react'

import { t } from '../i18n/index.ts'
import type { HostKit, KitConflict, LibraryKit } from '../protocol.ts'
import { kitSource } from './kit-look.ts'
import { readKitLib, readKits, useDomainValue } from './scope.ts'
import { state } from './store.ts'
import type { Client } from './types.ts'

const src = () => kitSource() ?? '' // '': not known yet (a hub out of view)
const lib = (call: Client['call']) =>
  src()
    ? readKitLib(call, src()).then(
        () => {},
        () => {},
      )
    : Promise.resolve()
const host = (call: Client['call'], h: string) =>
  readKits(call, h).then(
    () => {},
    () => {},
  )

// While active: the library, read as its source comes into view; each connected host's kits; both again on their
// kits notification.
export function useKitReads(client: Pick<Client, 'call' | 'on'>, active: boolean) {
  const s = src()
  const live = state.hosts.filter((h) => h.connected).map((h) => h.name)
  useEffect(() => void (active && lib(client.call)), [active, s, live.includes(s)])
  useEffect(() => void (active && live.forEach((h) => void host(client.call, h))), [active, live.join()])
  useEffect(() => {
    if (!active) return
    return client.on((u) => {
      if (u.type !== 'kits') return
      if (u.library) u.host === src() && void lib(client.call)
      else void host(client.call, u.host)
    })
  }, [active])
  const libNow = {
    lib: useKitLib(s),
    libErr: useDomainValue('hosts', (st) => (s ? (st.by[s]?.reads.kitLib?.err ?? '') : t('kits.sourceUnknown'))),
  }
  const have = useDomainValue('hosts', (st) =>
    Object.fromEntries(
      live.flatMap((h): [string, HostKit[]][] => {
        const v = st.by[h]?.reads.kits?.v
        return v ? [[h, v]] : []
      }),
    ),
  )
  return { ...libNow, have }
}

// The library on src as last read; none while src is down or no read landed since it came back: a page acts on it.
export const useKitLib = (src: string) =>
  useDomainValue('hosts', (st) => {
    const e = st.by[src]
    return (e?.up && !e.reads.kitLib?.stale && e.reads.kitLib?.v) || null
  })

// The library's actions and a host's, each reading again what it changed.
export const kitActs = (call: Client['call']) => ({
  reread: () => lib(call),
  assign: (name: string, hosts: LibraryKit['hosts']) =>
    call(src(), 'kit.assign', { name, hosts }).then(() => lib(call)),
  remove: (name: string) => call(src(), 'kit.remove', { name }).then(() => lib(call)),
  fresh: () => call(src(), 'kit.pending', { from: null }).then(() => lib(call)),
  approve: (name: string, exec: string) => call(src(), 'kit.approve', { name, exec }).then(() => lib(call)),
  rerun: (h: string, name: string, script: boolean) =>
    call(h, 'kit.rerun', { name, script }).finally(() => host(call, h)),
  // text to what of the kit asks there (kitAsk's tool; none: its install.sh), at: the ask's (stale once it changed)
  answer: (h: string, name: string, tool: string | undefined, at: number, text: string) =>
    call(h, 'kit.answer', { name, ...(tool && { tool }), at, text }).finally(() => host(call, h)),
  resolve: (h: string, name: string, c: KitConflict, take: 'take' | 'keep') =>
    call(h, 'kit.resolve', { name, path: c.path, take, disk: c.disk, kit: c.kit }).finally(() => host(call, h)),
})
