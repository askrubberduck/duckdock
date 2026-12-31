// The sidebar as App lays it out: the current host's groups, pins and user groups, Needs you and other hosts'
// waiting chats, the workspaces (a chats-layout project's chats) in ⌘1…9 order, and a workspace row's hover card.
import { useEffect, type Dispatch, type RefObject, type SetStateAction } from 'react'

import type { Op } from '../../client/journal.ts'
import { peekLists } from '../../client/scope.ts'
import {
  chatRows,
  groupLayout,
  groups,
  groupWss,
  liveKey,
  chatsNeedYou,
  prune,
  putAwayRows,
  putAwayWs,
  quiet,
  waitingOf,
  type Group,
} from '../../client/sidebar.ts'
import { key, state } from '../../client/store.ts'
import type { HostState } from '../../client/types.ts'
import { workCards } from '../../client/work.ts'
import type { Project, Session, Workspace } from '../../protocol.ts'
import type { Screen } from '../overlay.ts'
import { prefs, setPrefs } from '../prefs.ts'
import { shelf, shelfOp } from '../shared.ts'
import type { WsRow } from './use-workspace.ts'

export function useSidebar({
  screen,
  card,
  setCard,
  peekTimer,
  bare,
  wsRow,
  project,
  curH,
  curHost,
}: {
  screen: Screen | null
  card: { k: string; at: DOMRect } | null
  setCard: Dispatch<SetStateAction<{ k: string; at: DOMRect } | null>>
  peekTimer: RefObject<NodeJS.Timeout | undefined>
  bare: { h: HostState; p: Project } | undefined
  wsRow: WsRow | undefined
  project: Project | undefined
  curH: HostState | undefined
  curHost: string
}) {
  const here = wsRow && project ? { h: wsRow.host, p: project } : bare // the project ⌘⇧N adds to
  const side = groups(state.hosts, curHost),
    needs = chatsNeedYou(state.hosts, curHost),
    away = putAwayRows(curH)
  const working = screen?.k === 'work',
    workN = workCards(state.hosts, peekLists().prs, peekLists().tickets).filter((c) => c.column === 'needs').length
  // Other hosts' asking or failed chats: the switcher's pill and a line per host in Needs you.
  const others = state.hosts
    .filter((h) => h.name !== curHost)
    .map((h) => ({ h, w: waitingOf(h) }))
    .filter((x) => x.w.length)
  const otherN = others.reduce((n, x) => n + x.w.length, 0)
  // Pinned and grouped workspaces show there, not in their project; only the current host's.
  const { groups: ugs, pins } = shelf(),
    isLive = liveKey(state.hosts),
    placed = new Set([...pins, ...ugs.flatMap((g) => g.members)])
  const wsAt = (k: string) => {
    const w = curH?.workspaces.find((x) => key(curHost, x.id) === k && !x.archivedAt),
      p = w && curH!.projects.find((x) => x.id === w.projectId)
    return p && !putAwayWs(curH!, w!) ? [{ h: curH!, p, w: w! }] : []
  }
  const pinned = pins.flatMap(wsAt)
  const projWss = (g: Group) => groupWss(g).filter((x) => !x.w.archivedAt && !placed.has(key(x.h.name, x.w.id)))
  // A project the human did not fold or open: open unless quiet (sidebar.ts), or while it holds the open workspace.
  const selKey = wsRow && key(wsRow.host.name, wsRow.ws.id),
    selIn = (g: Group) => projWss(g).some((x) => key(x.h.name, x.w.id) === selKey) // its row is the project's
  const projOpen = (g: Group) => prefs().projOpen?.[g.key] ?? (!quiet(g, curHost) || selIn(g))
  // A project of the chats layout (the current host's copy decides) lists its chats: pinned first, then the latest.
  const chatsOf = (g: Group) => groupLayout(g, curHost) === 'chats'
  const projChats = (g: Group) => chatRows(g, shelf().chatPins, state.selected)
  const hereChats = !!here && side.some((g) => g.on.some((x) => x.p === here.p) && chatsOf(g)) // ⌘N's: a new chat there
  // A workspace opened shows its row: its folded project or the archive opens. Its project stays open after a pick
  // elsewhere: folding it would shorten the list above that pick and throw the scroll (a phone's drawer).
  useEffect(() => {
    if (!wsRow) return
    if (wsRow.ws.archivedAt) return void (prefs().archOpen || setPrefs({ archOpen: true }))
    const g = side.find(selIn)
    if (g && prefs().projOpen?.[g.key] !== true) setPrefs({ projOpen: { ...prefs().projOpen, [g.key]: true } })
  }, [selKey])
  // Workspaces in sidebar order, for ⌘1…9: a folded project's are hidden, as a collapsed group's; s: a chat's row.
  const wsOrder: { h: HostState; p: Project; w: Workspace; s?: Session }[] = [
    ...pinned,
    ...ugs.flatMap((g) => (g.collapsed ? [] : g.members.flatMap(wsAt))),
    ...side.flatMap((g) =>
      !projOpen(g) ? [] : chatsOf(g) ? projChats(g).map(({ h, p, w, s }) => ({ h, p, w, s })) : projWss(g),
    ),
  ]
  useEffect(() => {
    const n = prune(shelf(), state.hosts) // removed workspaces leave pins and groups
    if (!n) return
    const keep = new Set([...n.pins, ...n.groups.flatMap((g) => g.members)])
    shelfOp(
      ...[...pins, ...ugs.flatMap((g) => g.members)]
        .filter((k) => !keep.has(k))
        .map((key): Op => ({ t: 'place', key, where: null })),
    )
  })

  // A workspace row's hover card (WsPeek): after 400 ms of a mouse over it or keyboard focus on it (not touch); gone on
  // leaving, a press or Esc.
  const peekSoon = (k: string, el: HTMLElement) => (
    clearTimeout(peekTimer.current),
    (peekTimer.current = setTimeout(() => setCard({ k, at: el.getBoundingClientRect() }), 400))
  )
  const unpeek = () => (clearTimeout(peekTimer.current), setCard(null))
  const peekAt =
    card
    && state.hosts.flatMap((h) => h.workspaces.map((w) => ({ h, w }))).find((x) => key(x.h.name, x.w.id) === card.k)
  return {
    here,
    side,
    needs,
    away,
    working,
    workN,
    others,
    otherN,
    ugs,
    isLive,
    wsAt,
    pinned,
    projWss,
    projOpen,
    chatsOf,
    projChats,
    hereChats,
    wsOrder,
    peekSoon,
    unpeek,
    peekAt,
  }
}
