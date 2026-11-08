import { useEffect, type Dispatch, type RefObject, type SetStateAction } from 'react'

import type { Op } from '../../client/journal.ts'
import { groups, groupWss, inProjOrder, liveKey, needsYou, prune, waitingOf, type Group } from '../../client/sidebar.ts'
import { key, state } from '../../client/store.ts'
import type { HostState } from '../../client/types.ts'
import { workCards } from '../../client/work.ts'
import type { Project } from '../../protocol.ts'
import type { Overlay } from '../modals.tsx'
import { prefs } from '../prefs.ts'
import { shelf, shelfOp } from '../shared.ts'
// The sidebar as App lays it out: the current host's groups, pins and user groups, Needs you and other hosts'
// waiting chats, the workspaces in ⌘1…9 order, and a workspace row's hover card.
import type { WsRow } from './use-workspace.ts'

export function useSidebar({
  overlay,
  card,
  setCard,
  peekTimer,
  bare,
  wsRow,
  project,
  curH,
  curHost,
}: {
  overlay: Overlay | null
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
  const side = inProjOrder(groups(state.hosts, curHost), (g) => g.key, prefs().projOrder),
    needs = needsYou(state.hosts, curHost)
  const working = overlay?.k === 'work',
    workN = workCards(state.hosts, state.prs, state.tickets).filter((c) => c.column === 'needs').length
  // Other hosts' asking or failed chats: the switcher's pill, a line per host in Needs you and the status bar.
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
    return p ? [{ h: curH!, p, w: w! }] : []
  }
  const pinned = pins.flatMap(wsAt)
  const projWss = (g: Group) => groupWss(g).filter((x) => !x.w.archivedAt && !placed.has(key(x.h.name, x.w.id)))
  // Workspaces in sidebar order, for ⌘1…9.
  const wsOrder = [
    ...pinned,
    ...ugs.flatMap((g) => (g.collapsed ? [] : g.members.flatMap(wsAt))),
    ...side.flatMap(projWss),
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
    working,
    workN,
    others,
    otherN,
    ugs,
    isLive,
    wsAt,
    pinned,
    projWss,
    wsOrder,
    peekSoon,
    unpeek,
    peekAt,
  }
}
export type SidebarState = ReturnType<typeof useSidebar>
