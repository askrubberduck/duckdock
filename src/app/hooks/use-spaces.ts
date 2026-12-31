// The sidebar's terminals as spaces (client/spaces.ts), and the page of the one picked (hosts/space-page.tsx): every
// host's own terminals, what this window knows of them before their host's list does, and each change of the rows. The
// hosts' commands (an agent's login, an install) are rows of their own under them.
import { useEffect, useRef, useState } from 'react'

import { applyShelf, newId, type Op } from '../../client/journal.ts'
import {
  beside,
  groupOf,
  groups,
  panesOf,
  rename,
  resizeIn,
  swap,
  type Layout,
  type Side,
} from '../../client/layout.ts'
import { termLabel } from '../../client/look.ts'
import { notify } from '../../client/notices.ts'
import { endKey, pickTerm, readTerms, renameTerm, setDying, useHostsTerms } from '../../client/scope.ts'
import {
  allById,
  apart,
  byId,
  ended,
  isShell,
  joined,
  left,
  ordered,
  renamed,
  retree,
  rowOf,
  rowsOf,
  shellHost,
  shellPane,
  type SpaceRow,
  type Spot,
} from '../../client/spaces.ts'
import { connectedHosts } from '../../client/store.ts'
import type { HostState } from '../../client/types.ts'
import { t, tn } from '../../i18n/index.ts'
import { type HostTerm, isKind, type Workspace, type WorkspaceId } from '../../protocol.ts'
import { isHostTab, type TabActs, type TermTab } from '../acts/tabs.ts'
import type { WsClient } from '../app-types.ts'
import type { SpaceKey } from '../keys.ts'
import type { LeaveScreen, Screen, SetDialog, SetScreen } from '../overlay.ts'
import { offHosts, terminals } from '../shared-prefs.ts'
import * as shared from '../shared.ts'
import { saidOn } from '../term/calls.tsx'
import { useDragged } from './use-pane-drag.ts'
import type { Panes } from './use-panes.ts'
import { DYING_MS } from './use-term-list.ts'

// A dock's terminal: where it is, and its row in the host's list (none: started a moment ago, not listed yet).
type DockTerm = { host: string; workspace: WorkspaceId; n: number; row?: HostTerm }

type Known = { host: string; row: HostTerm }
// A dragged sidebar row; a dragged tab is its pane.
const rowKey = (id: string) => `row:${id}`
const SPLIT = { row: 'right', col: 'bottom' } as const

export function useSpaces({
  client,
  hosts,
  curHost,
  curH,
  tabs,
  screen,
  setScreen,
  leaveScreen,
  setDialog,
  seen,
  closeTab,
  patchTab,
  guest,
  guestDrag,
  arrived,
}: {
  client: WsClient
  hosts: HostState[]
  curHost: string
  curH: HostState | undefined
  tabs: TermTab[]
  screen: Screen | null
  setScreen: SetScreen
  leaveScreen: LeaveScreen
  setDialog: SetDialog
  seen: () => void
  closeTab: TabActs['closeTab']
  patchTab: TabActs['patchTab']
  guest: DockTerm | undefined // the dock's tab that drags
  guestDrag: Pick<Panes, 'over' | 'overTab' | 'drag'> // its drag
  // a terminal of here is the workspace's now, at its place there
  arrived: (host: string, ws: Workspace, n: number, at?: Spot) => void
}) {
  const may = terminals()
  // no longer allowed here (a paired device): its page goes
  useEffect(() => void (!may && leaveScreen((s) => s.k === 'term')), [may])
  const lists = useHostsTerms(connectedHosts(hosts), may)
  // This window's word over the lists: a terminal started here and not listed yet, or ended with an error and kept to be
  // read (its tab in its place); one that it ended, still listed.
  const [own, setOwn] = useState<Record<string, Known & { ended?: true }>>({})
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set())
  // the quick terminal (hosts/quick-term.tsx), a row of its own once kept; open: it shows, over any page
  const [quick, setQuick] = useState<{ pane: string; open: boolean; back?: HTMLElement } | null>(null)
  const starting = useRef(false) // it was asked for
  const [zoom, setZoom] = useState<string | null>(null) // the space that shows its focused group alone
  const [renaming, setRenaming] = useState<string | null>(null) // a pane, or a row by rowKey
  const known = useRef(new Map<string, Known>()).current // an offline host's too, as last read
  const opened = useRef(new Set<string>()).current // attached here (hosts/space-page.tsx)
  const ending = useRef(new Set<string>()).current // being ended here, or ended
  const listed: string[] = []
  for (const { name: host } of hosts)
    for (const row of lists[host] ?? []) {
      const pane = shellPane(host, row)
      known.set(pane, { host, row })
      listed.push(pane)
    }
  const inLists = new Set(listed)
  for (const [pane, x] of Object.entries(own)) if (!inLists.has(pane)) known.set(pane, x)
  // a pane by its id once its host gives one (byId); a terminal that ended here and is kept stays itself
  const now = (pane: string) => (own[pane]?.ended ? pane : byId(pane, lists))
  // Known and not listed: its host is away; it is attached here, so it says itself how it ended (exit); or it is this
  // window's own word. Any other ended.
  for (const [pane, { host }] of known)
    if (inLists.has(pane)) continue
    else if (now(pane) !== pane) (known.delete(pane), opened.delete(pane))
    else if (hosts.some((h) => h.name === host) && (!lists[host] || own[pane] || opened.has(pane))) listed.push(pane)
    else known.delete(pane)
  useEffect(() => {
    const read = (pane: string) => !!lists[shellHost(pane)]
    if ([...gone].some((p) => read(p) && !inLists.has(p)))
      setGone(new Set([...gone].filter((p) => !read(p) || inLists.has(p))))
    const done = Object.keys(own).filter((p) => !own[p]!.ended && inLists.has(now(p)))
    if (done.length) setOwn((o) => Object.fromEntries(Object.entries(o).filter(([p]) => !done.includes(p))))
  }, [lists, own, gone])

  // The tab that a group shows is each window's own: the one focused last here, else the stored one.
  const recent = useRef<string[]>([]).current
  recent.forEach((p, i) => (recent[i] = now(p)))
  const front = (l: Layout): Layout =>
    'panes' in l
      ? { ...l, active: recent.find((p) => l.panes.includes(p)) ?? l.active }
      : { ...l, kids: l.kids.map(front) }
  const at = screen?.k === 'term' ? now(screen.pane) : null
  if (at && isShell(at) && recent[0] !== at) recent.splice(0, recent.length, at, ...recent.filter((p) => p !== at))
  // a host turned off is away too: its terminals keep their places in the store
  const off = offHosts()
  const away = (host: string) => !lists[host] && (off.includes(host) || hosts.some((h) => h.name === host))
  const renumbered = may ? allById(shared.shelf().spaces, lists) : []
  const spaces = renumbered.reduce(applyShelf, shared.shelf()).spaces
  useEffect(() => {
    if (renumbered.length) shared.shelfOp(...renumbered)
    if (at && screen?.k === 'term' && at !== screen.pane) setScreen({ k: 'term', pane: at })
    if (quick && now(quick.pane) !== quick.pane) setQuick({ ...quick, pane: now(quick.pane) })
  })
  const live = listed.filter((p) => !gone.has(p))
  const place = (panes: string[]) => (may ? rowsOf(spaces, panes, away) : [])
  const stored = place(live.filter((p) => p !== quick?.pane)).map((r) => ({ ...r, tree: front(r.tree) }))
  const rows = stored.filter((r) => panesOf(r.tree).some((p) => !off.includes(shellHost(p))))
  // with the quick one: another client may have put it in a space
  const kept = useRef<SpaceRow[]>([])
  kept.current = place(live)
  const cur = useRef(rows)
  cur.current = rows
  const row = at ? rowOf(rows, at) : undefined
  const zoomed = !!row && zoom === row.id && groups(row.tree).length > 1

  const write = (ops: Op[]) => {
    if (ops.length) shared.shelfOp(...ended(shared.shelf().spaces, kept.current), ...ops)
  }
  const last = useRef(at) // the pane picked last, before the render that shows it
  last.current = at
  const open = (pane: string) => ((last.current = pane), setScreen({ k: 'term', pane }))
  // The focused terminal went: the tab beside it, else its space's next group, else the page goes.
  const was = useRef<Layout | null>(null)
  useEffect(() => {
    if (!at || !isShell(at)) return
    if (row) return void (was.current = row.tree)
    const mates = was.current ? panesOf(was.current) : [],
      near = (was.current && groupOf(was.current, at)?.panes) ?? []
    const next = [...near, ...mates].find((p) => p !== at && rowOf(rows, p))
    if (next) open(next)
    else leaveScreen((s) => s.k === 'term' && s.pane === at)
  })

  const { dragged, drag, over, overTab } = useDragged((k) =>
    rows.some((r) => rowKey(r.id) === k || panesOf(r.tree).includes(k)),
  )
  // The terminal that drags: a tab, or a row of one.
  const single = (r: SpaceRow | undefined) => (r && panesOf(r.tree).length === 1 ? panesOf(r.tree)[0] : undefined)
  const mine = dragged && (isShell(dragged) ? dragged : single(rows.find((r) => rowKey(r.id) === dragged)))
  const carried = mine || (guest && shellPane(guest.host, guest.row ?? guest))
  const drop = (ops: (pane: string) => Op[]) => {
    if (guest) return void (guestDrag.drag?.(null), acts.fetch(guest, ops))
    drag(null) // its tab may be gone by now (moved), so it never sees its dragend
    if (!carried) return
    write(ops(carried))
    if (row) open(carried)
  }
  const into = (pane: string, to: string, spot: Spot) => {
    const r = rowOf(cur.current, to)
    return r ? joined(cur.current, pane, r, spot, newId) : []
  }

  const said = (pane: string) => saidOn(shellHost(pane), known.get(pane)?.row)
  // the terminal beside the focused one that waits for the human the longest
  const callAt = (pane: string) => known.get(pane)?.row.call?.at ?? 0
  const waiting = rows
    .flatMap((r) => panesOf(r.tree))
    .concat(quick && !quick.open ? quick.pane : [])
    .filter((p) => p !== at && ['blocked', 'note'].includes(said(p)?.state ?? ''))
    .sort((a, b) => callAt(a) - callAt(b))[0]
  const nameOf = (pane: string) => {
    const x = known.get(pane)
    if (!x) return shellHost(pane)
    return x.row.name || x.row.label ? termLabel(lists[x.host] ?? [], x.row) : t('tab.shell', { id: x.row.n })
  }
  // A new terminal on a host, in dir (none: the home): put: where it goes, as ops.
  async function start(
    host: string,
    dir: string | undefined,
    put: (pane: string) => Op[] = () => [],
    show: (pane: string) => void = open,
  ) {
    const fresh = { name: '', busy: false, at: Date.now(), ...(dir && { dir }) }
    let x: HostTerm
    try {
      x = { ...fresh, ...(await client.call(host, 'term.open', { ...(dir && { dir }) })) }
    } catch (e) {
      if (!isKind(e, 'unknown_method')) return void notify(e)
      // before 0.18.0 the terminal starts as its page attaches, by a number that is free on the host
      const r = await client.call(host, 'host.terms', {}).catch((e) => void notify(e))
      if (!r) return
      const mine = Object.values(own).filter((y) => y.host === host)
      const taken = new Set([...r.terms.filter((y) => !y.workspace), ...mine.map((y) => y.row)].map((y) => y.n))
      x = { ...fresh, n: pickTerm(host, undefined, (n) => taken.has(n)) }
    }
    // the place of an ended one with this number, stored before its host was updated
    write(left(shared.shelf().spaces, shellPane(host, { n: x.n }), newId))
    const pane = shellPane(host, x)
    back(pane)
    ending.delete(pane)
    setOwn((o) => ({ ...o, [pane]: { host, row: x } }))
    write(put(pane))
    show(pane)
    return x
  }
  const forget = (pane: string) => {
    setQuick((q) => (q?.pane === pane ? null : q))
    known.delete(pane)
    opened.delete(pane)
    setGone((g) => new Set([...g, pane]))
    setOwn(({ [pane]: _, ...o }) => o)
  }
  const back = (pane: string) => setGone((g) => new Set([...g].filter((p) => p !== pane)))
  const refused = (host: string) => (e: unknown) =>
    void notify(isKind(e, 'unknown_method') ? t('term.old', { host }) : e)
  const label = (host: string, n: number, name: string) =>
    renameTerm(client.call, host, { n }, name).catch(refused(host))
  // A dock's terminal to here, its program running on. put: where it goes. Its pane.
  async function fetch({ host, workspace, n, row: read }: DockTerm, put: (pane: string) => Op[] = () => []) {
    const list = read ? undefined : await client.call(host, 'host.terms', {}).catch(refused(host))
    const row = read ?? list?.terms.find((x) => x.workspace === workspace && x.n === n)
    const r = row && (await client.call(host, 'term.move', { workspace, n }).catch(refused(host)))
    if (!r) return
    const { workspace: _, ...x } = { ...row, n: r.n }
    const pane = shellPane(host, x)
    back(pane)
    setOwn((o) => ({ ...o, [pane]: { host, row: x } }))
    // out of the space that a move by another window left it in
    write([...left(shared.shelf().spaces, pane, newId), ...put(pane)])
    return pane
  }

  const show = (pane: string) => (pane === quick?.pane ? setQuick({ ...quick, open: true }) : open(pane))
  // A clicked notification's terminal, here or in its workspace's dock; false: its host is not up yet.
  function goTo(pane: string) {
    const h = hosts.find((x) => x.name === shellHost(pane) && x.connected)
    if (!h) return false
    // the shared list first: a page opened by the click has none
    void readTerms(client.call, h.name).then((terms) => {
      const x = terms.find((y) => shellPane(h.name, y) === pane),
        ws = h.workspaces.find((w) => w.id === x?.workspace)
      if (ws) arrived(h.name, ws, x!.n)
      else if (x) show(pane)
    }, notify)
    return true
  }

  // Ends a terminal, for every client; one whose program runs asks first (force: asked).
  const end = (pane: string, force: boolean): Promise<unknown> => {
    const x = known.get(pane)
    if (!x) return Promise.resolve(void notify(t('space.noHost', { host: shellHost(pane) })))
    if (own[pane]?.ended) return Promise.resolve(forget(pane))
    if (ending.has(pane)) return Promise.resolve()
    ending.add(pane)
    return client.call(x.host, 'term.kill', { n: x.row.n, ...(force && { force }) }).then(
      () => forget(pane),
      (e) => {
        ending.delete(pane)
        if (!isKind(e, 'busy')) return void notify(e)
        const name = nameOf(pane)
        setDialog({ k: 'confirm', text: t('term.endAsk', { name }), label: t('term.end'), act: () => end(pane, true) })
      },
    )
  }

  const acts = {
    open,
    show, // the quick one too
    // A terminal took the focus. One that has it already stays: a page set again closes the dialog over it.
    enter: (pane: string) => last.current !== pane && open(pane),
    split: (pane: string, dir: 'row' | 'col') => (
      setZoom(null),
      void start(shellHost(pane), known.get(pane)?.row.dir, (p) => into(p, pane, { to: pane, side: SPLIT[dir] }))
    ),
    // pane's group alone in the page, or all of them again
    zoom: (pane: string) => {
      const r = rowOf(cur.current, pane)
      setZoom(!zoomed && r && groups(r.tree).length > 1 ? r.id : null)
      open(pane)
    },
    quick: () => {
      const back = document.activeElement as HTMLElement // where the focus goes once it hides
      if (quick) setQuick({ pane: quick.pane, open: !quick.open, back })
      else if (!starting.current) {
        starting.current = true
        const show = (pane: string) => setQuick({ pane, open: true, back })
        void start(curHost, undefined, undefined, show).finally(() => (starting.current = false))
      }
    },
    // a row of its own from now on
    keep: () => quick && (setQuick(null), open(quick.pane)),
    tab: (pane: string) =>
      void start(shellHost(pane), known.get(pane)?.row.dir, (p) => {
        const last = groupOf(rowOf(cur.current, pane)?.tree ?? { panes: [], active: '' }, pane)?.panes.at(-1)
        return last ? into(p, pane, { to: last, after: true }) : []
      }),
    // a tab into another space, or a space of its own
    join: (pane: string, id: string) => {
      const r = cur.current.find((x) => x.id === id)
      if (r) (write(joined(cur.current, pane, r, null, newId)), open(pane))
    },
    move: (pane: string, to: string) => acts.place(pane, to, true),
    // before or after another tab
    place: (pane: string, to: string, after: boolean) => (write(into(pane, to, { to, after })), open(pane)),
    apart: (pane: string) => (write(apart(cur.current, pane, cur.current.length, newId)), open(pane)),
    rename: (pane: string, name: string) => {
      const x = known.get(pane)
      if (!x) return
      if (own[pane]?.ended)
        setOwn((o) => ({ ...o, [pane]: { ...o[pane]!, row: { ...x.row, label: name || undefined } } }))
      else void label(x.host, x.row.n, name)
    },
    // into a workspace of its host; at: beside a pane there
    send: async (pane: string, ws: Workspace, at?: Spot) => {
      const x = known.get(pane)
      const r = x && (await client.call(x.host, 'term.move', { n: x.row.n, to: ws.id }).catch(refused(x.host)))
      if (!r) return
      write(left(shared.shelf().spaces, pane, newId)) // the rows may have lost it: its attach ends first
      forget(pane)
      arrived(x.host, ws, r.n, at)
    },
    fetch: async (x: DockTerm, put?: (pane: string) => Op[]) => {
      const pane = await fetch(x, put)
      if (pane) open(pane)
    },
    order: (r: SpaceRow, to: number) => write(ordered(cur.current, r, to, newId)),
    // a row of one terminal goes by that terminal's name
    renameRow: (r: SpaceRow, name: string) => {
      const one = !r.name && single(r)
      if (one) acts.rename(one, name)
      else write(renamed(r, name, newId))
    },
    restart: async (pane: string) => {
      const x = known.get(pane)
      if (!x) return
      const r = await start(
        x.host,
        x.row.dir,
        (p) => {
          const s = rowOf(cur.current, pane)
          return s && !s.loose ? retree(s, rename(s.tree, pane, p), newId) : []
        },
        quick?.pane === pane ? (p) => setQuick({ pane: p, open: true }) : open,
      )
      if (!r) return
      forget(pane)
      if (x.row.label) await label(x.host, r.n, x.row.label)
    },
    close: (pane: string) => void end(pane, false),
    closeAll: (r: SpaceRow) =>
      setDialog({
        k: 'confirm',
        text: tn('space.endAllAsk', panesOf(r.tree).length),
        label: t('space.endAll'),
        act: () => Promise.all(panesOf(r.tree).map((p) => end(p, true))),
      }),
    // its program ended by itself, or its terminal was moved away (0); an error keeps it to be read
    exit: (pane: string, code: number) => {
      const x = known.get(pane)
      if (x && !x.row.id) setDying(endKey(x.host, undefined, x.row.n), Date.now() + DYING_MS)
      if (code === 0 || ending.has(pane)) forget(pane)
      else if (code !== -1 && x) setOwn((o) => ({ ...o, [pane]: { ...x, ended: true } }))
    },
    resize: (path: number[], shares: number[]) => {
      if (row) write(retree(row, resizeIn(row.tree, 0, Infinity, path, shares), newId))
    },
    toward: (pane: string, side: Side) => {
      const g = row && beside(row.tree, pane, side)
      if (g) open(g.active)
    },
    swap: (pane: string, side: Side) => {
      const g = row && beside(row.tree, pane, side)
      if (g) write(retree(row, swap(row.tree, pane, g.active), newId))
    },
    step: (pane: string, by: 1 | -1) => {
      const ps = row ? (groupOf(row.tree, pane)?.panes ?? []) : []
      const next = ps[(ps.indexOf(pane) + by + ps.length) % ps.length]
      if (next && next !== pane) open(next)
    },
  }
  // a key on the page (keys.ts spaceKey)
  const key = (x: SpaceKey, inQuick: boolean) => {
    if (inQuick) return void (x.k === 'close' && quick && acts.close(quick.pane))
    if (!row || !at) return
    if ('side' in x) acts[x.k](at, x.side)
    else if (x.k === 'split') acts.split(at, x.dir)
    else if (x.k === 'step') acts.step(at, x.by)
    else acts[x.k](at)
  }
  return {
    client,
    host: curHost,
    key,
    up: !!curH?.connected,
    on: at,
    rows,
    row, // the page's
    nameOf,
    rowName: (r: SpaceRow) => r.name || nameOf(panesOf(r.tree)[0]!),
    // the workspaces a terminal can go to: its host's
    placesOf: (pane: string) => {
      const h = hosts.find((x) => x.name === shellHost(pane) && x.connected)
      return (h?.workspaces ?? [])
        .filter((w) => !w.archivedAt && !w.parent)
        .map((w) => ({ w, project: h!.projects.find((p) => p.id === w.projectId)?.name }))
    },
    hostsOf: (r: SpaceRow) => [...new Set(panesOf(r.tree).map(shellHost))],
    term: (pane: string) => known.get(pane)?.row, // none: its host is offline and was not read here
    opened,
    said,
    waiting,
    ended: (pane: string) => !!own[pane]?.ended,
    offline: (pane: string) => !hosts.some((h) => h.name === shellHost(pane) && h.connected),
    zoomed,
    quick,
    shown: row ? (zoomed ? [at!] : groups(row.tree).map((g) => g.active)) : [],
    renaming,
    setRenaming,
    rowKey,
    acts,
    drag: {
      on: !!(dragged || guest),
      carried,
      over: guest ? guestDrag.over : over,
      overTab: guest ? guestDrag.overTab : overTab,
      drag,
      // on a group's body: an edge, or into its tabs
      can: (to: string, z: Side | 'centre') => {
        if (!carried || !row) return false
        const g = groupOf(row.tree, to)
        return z === 'centre' ? !g?.panes.includes(carried) : g?.panes.length !== 1 || g.panes[0] !== carried
      },
      group: (to: string, z: Side | 'centre') =>
        drop((p) => into(p, to, z === 'centre' ? { to, after: true } : { to, side: z })),
      tab: (to: string, after: boolean) => drop((p) => into(p, to, { to, after })),
      // on a workspace's row or its page: it takes a terminal of its host
      canSend: (host: string) => !!mine && !own[mine]?.ended && shellHost(mine) === host,
      send: (ws: Workspace, at?: Spot) => {
        drag(null)
        if (mine) void acts.send(mine, ws, at)
      },
      // on a sidebar row: a terminal joins its space
      canJoin: (r: SpaceRow) => !!carried && rowOf(rows, carried) !== r,
      join: (r: SpaceRow) => drop((p) => joined(cur.current, p, r, null, newId)),
      // between the sidebar's rows: a row's new place, or a tab's own space
      order: (index: number) => {
        const r = rows.find((x) => rowKey(x.id) === dragged)
        if (!r) return drop((p) => apart(cur.current, p, index, newId))
        drag(null)
        const from = rows.indexOf(r)
        acts.order(r, from < index ? index - 1 : index)
      },
    },
    cmds: tabs.filter(isHostTab),
    seen,
    goTo,
    closeTab,
    patchTab,
    openCmd: (id: number) => setScreen({ k: 'term', pane: `t${id}` }),
    add: () => start(curHost, undefined),
  }
}
export type Spaces = ReturnType<typeof useSpaces>
