// The kits pages' reads for both frontends (app Settings › Kits, TUI /kits): the library on the kits' source and each
// connected host's kits, kept by the hosts domain (scope.ts readKitLib, readKits), and the library's actions, each
// reading again what it changed.
import { useEffect, useState } from 'react'

import { t } from '../i18n/index.ts'
import { type GroupId, groupOf, type HostKit, type KitConflict, type Params } from '../protocol.ts'
import { kitSource } from './kit-look.ts'
import { type Moves, type Stuck, stuckLibrary, unfreeze } from './kit-sync.ts'
import type { HostMove, HostMoves } from './moves-domain.ts'
import { readGroups, readKitLib, readKits, readSettings, report, scope, setRefused, useDomainValue } from './scope.ts'
import { msg, notifyError, state } from './store.ts'
import type { Client } from './types.ts'

export type Seen = NonNullable<Params<'kit.pending'>['seen']>
const src = () => kitSource() ?? '' // '': not known yet (a hub out of view)
// the library and its groups (both change with a library notification)
const lib = (call: Client['call']) =>
  src()
    ? Promise.all([readKitLib(call, src()), readGroups(call, src())]).then(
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
  const [scans, scan] = useState(0) // a library changed somewhere: its marks too
  const [moves, setMoves] = useState<Moves>({ stuck: null, other: null })
  const refused = useDomainValue('hub', (h) => h.refused)
  useEffect(() => void (active && lib(client.call)), [active, s, live.includes(s)])
  useEffect(() => void (active && live.forEach((h) => void host(client.call, h))), [active, live.join()])
  useEffect(() => {
    if (!active) return
    return client.on((u) => {
      if (u.type !== 'kits') return
      if (u.library) (scan((n) => n + 1), u.host === src() && void lib(client.call))
      else void host(client.call, u.host)
    })
  }, [active])
  useEffect(() => {
    if (!active) return setMoves({ stuck: null, other: null })
    let on = true
    void stuckLibrary(client.call, live, s, refused).then((x) => {
      if (!on) return
      setMoves(x)
      if (refused && x.settled) setRefused(null)
    })
    return () => void (on = false)
  }, [active, s, live.join(), scans, refused])
  const libNow = {
    moves,
    lib: useKitLib(s),
    libErr: useDomainValue('hosts', (st) => (s ? (st.by[s]?.reads.kitLib?.err ?? '') : t('kits.sourceUnknown'))),
  }
  const have = useDomainValue('hosts', (st) =>
    Object.fromEntries(
      live.flatMap((h): [string, HostKit[]][] => {
        const v = st.by[h]?.reads.kits?.v
        return v ? [[h, v.kits]] : []
      }),
    ),
  )
  return { ...libNow, have, groups: useGroups(s), group: useHostGroups(s) }
}

// Each host's group as its kit.status last said, by groupOf (a host not read yet: none), with the source's groups.
export const useHostGroups = (src: string) =>
  useDomainValue('hosts', (st) => {
    const g = st.by[src]?.reads.groups?.v
    return Object.fromEntries(
      g
        ? state.hosts.flatMap((h): [string, GroupId][] => {
            const v = st.by[h.name]?.reads.kits?.v
            return v ? [[h.name, groupOf(g, v.group)]] : []
          })
        : [],
    )
  })

const LOG_MS = 2000 // between two reads of an open log
// A host's kit log while its view is open (tail: its last characters alone): read again while the kit runs (live), and
// once at its end; again as rev changes (its host is back, another run). The next read waits for the last one's answer.
export function useKitLog(call: Client['call'], h: string, name: string, live: boolean, rev: string, tail?: number) {
  const [log, setLog] = useState<{ text?: string; err: string }>({ err: '' })
  useEffect(() => {
    let on = true,
      next: ReturnType<typeof setTimeout> | undefined
    const read = async () => {
      await call(h, 'kit.log', { name, ...(tail && { tail }) }).then(
        ({ text }) => on && setLog({ text, err: '' }),
        (e) => on && setLog((l) => ({ ...l, err: msg(e) })),
      )
      if (on && live) next = setTimeout(() => void read(), LOG_MS)
    }
    void read()
    return () => ((on = false), clearTimeout(next))
  }, [h, name, live, rev, tail])
  return log
}

// The library on src as last read; none while src is down or no read landed since it came back: a page acts on it.
export const useKitLib = (src: string) =>
  useDomainValue('hosts', (st) => {
    const e = st.by[src]
    return (e?.up && !e.reads.kitLib?.stale && e.reads.kitLib?.v) || null
  })

// The source's groups as last read (lib: useKitReads reads them with the library); none as useKitLib.
export const useGroups = (src: string) =>
  useDomainValue('hosts', (st) => {
    const e = st.by[src]
    return (e?.up && !e.reads.groups?.stale && e.reads.groups?.v) || null
  })

// A host into a group (HostSettings.group): its kits notification runs its kit-sync, which places the group's kits,
// vault entries, env and MCP servers there and takes the old group's off. Its settings and kit.status (its group,
// useHostGroups) read again. A move that waited for the host (queueMove) goes: the human's word now is the last.
// mine (followMoves' own send): only that waiting move goes, one queued meanwhile stays.
const moveTo = (call: Client['call'], host: string, group: GroupId, mine?: HostMove) =>
  call(host, 'settings.setHost', { patch: { group } }).then(
    () => (
      setMoves((m) => without(m, (h, x) => h === host && (!mine || x === mine))),
      Promise.all([readSettings(call, host), readKits(call, host)])
    ),
  )
export const setHostGroup = (call: Client['call'], host: string, group: GroupId) => moveTo(call, host, group)

// The moves that wait for their hosts (moves-domain.ts), kept by the store followMoves got.
let keepMoves: ((m: HostMoves) => void) | undefined
const setMoves = (f: (m: HostMoves) => HostMoves) => {
  const was = scope.read('hostMoves').by,
    next = f(was)
  if (next === was) return
  void scope.emit('hostMoves.set', next).catch(report)
  keepMoves?.(next)
}
const without = (m: HostMoves, drop: (h: string, x: HostMove) => boolean) =>
  Object.entries(m).some(([h, x]) => drop(h, x))
    ? Object.fromEntries(Object.entries(m).filter(([h, x]) => !drop(h, x)))
    : m
export const useHostMoves = () => useDomainValue('hostMoves', (s) => s.by)
// host into group to once it connects; from: its group as the human saw it (none: not known).
export const queueMove = (host: string, to: GroupId, from?: GroupId) =>
  setMoves((m) => ({ ...m, [host]: { to, ...(from && { from }) } }))
// host's waiting move gone.
export const cancelMove = (host: string) => setMoves((m) => without(m, (h) => h === host))
// A group deleted: the moves into it go.
export const dropMovesTo = (group: GroupId) => setMoves((m) => without(m, (_, x) => x.to === group))

// The app's waiting moves, from store: a host's goes through setHostGroup once it connects with the kits' source (all of
// them as the source connects). One drops unsent when its group is gone (groupOf would send the host to main) or the
// host left the group it was queued from (a later move elsewhere wins); a failed one stays and shows. A cancel or a new
// move while one is read wins. A host no longer in the host list loses its move.
export function followMoves(
  c: Pick<Client, 'call' | 'on' | 'hosts'>,
  store: { load(): HostMoves; save(m: HostMoves): void },
) {
  keepMoves = store.save
  void scope.emit('hostMoves.set', store.load()).catch(report)
  const up = new Set<string>(), // connected at the last look
    busy = new Set<string>() // a move in flight
  const apply = async (host: string, e: HostMove) => {
    const same = () => scope.read('hostMoves').by[host] === e
    busy.add(host)
    try {
      const g = await readGroups(c.call, src())
      if (!same()) return
      if (!Object.hasOwn(g.groups, e.to)) return cancelMove(host)
      const k = await readKits(c.call, host)
      if (!same()) return
      if (e.from && groupOf(g, k.group) !== e.from) return cancelMove(host)
      await moveTo(c.call, host, e.to, e)
    } catch (err) {
      notifyError(err)
    } finally {
      busy.delete(host)
    }
  }
  const look = (listed: boolean) => {
    const hosts = c.hosts()
    // an empty list is a socket that dropped before its hosts came (ws.ts), never the human's removal of all
    if (listed && hosts.length) setMoves((m) => without(m, (h) => !hosts.some((x) => x.name === h)))
    const on = hosts.filter((h) => h.connected).map((h) => h.name)
    const back = on.filter((h) => !up.has(h))
    up.clear()
    on.forEach((h) => up.add(h))
    const s = src()
    if (!up.has(s)) return
    const due = back.includes(s) ? on : back
    for (const [h, e] of Object.entries(scope.read('hostMoves').by))
      if (due.includes(h) && !busy.has(h)) void apply(h, e)
  }
  look(false)
  const off = c.on((u) => void (u.type === 'hosts' && look(true)))
  return () => ((keepMoves = undefined), off())
}

// The library's actions and a host's, each reading again what it changed.
export const kitActs = (call: Client['call']) => ({
  reread: () => lib(call),
  assign: (name: string, groups: GroupId[]) => call(src(), 'kit.assign', { name, groups }).then(() => lib(call)),
  remove: (name: string) => call(src(), 'kit.remove', { name }).then(() => lib(call)),
  // the library's folder on the source: hostd moves its files there first (kit-library.ts move)
  setDir: (dir: string) => call(src(), 'settings.setHost', { patch: { kits: { dir } } }).then(() => lib(call)),
  fresh: (h: string, seen: Seen) => call(h, 'kit.pending', { from: null, seen }).then(() => lib(call)),
  stop: (x: Stuck) =>
    unfreeze(
      call,
      state.hosts.filter((h) => h.connected).map((h) => h.name),
      src(),
      x,
    ).then(() => lib(call)),
  approve: (name: string, exec: string) => call(src(), 'kit.approve', { name, exec }).then(() => lib(call)),
  rerun: (h: string, name: string, script: boolean) =>
    call(h, 'kit.rerun', { name, script }).finally(() => host(call, h)),
  // text to what of the kit asks there (kitAsk's tool; none: its install.sh), at: the ask's (stale once it changed)
  answer: (h: string, name: string, tool: string | undefined, at: number, text: string) =>
    call(h, 'kit.answer', { name, ...(tool && { tool }), at, text }).finally(() => host(call, h)),
  resolve: (h: string, name: string, c: KitConflict, take: 'take' | 'keep') =>
    call(h, 'kit.resolve', { name, path: c.path, take, disk: c.disk, kit: c.kit }).finally(() => host(call, h)),
})
