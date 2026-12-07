// usePanes' trees in localStorage (prefs.ts layoutPref): loaded once, a workspace's stored tabs opened again, each tree
// saved by what its tabs show, and the stored tree kept in step with final's.
import { useEffect } from 'react'

import type { WsLayout } from '../../client/layout-domain.ts'
import { chatOf, close, fit, groupOf, isSide, isTabPane, panesOf, prune, rename } from '../../client/layout.ts'
import { report, scope } from '../../client/scope.ts'
import { state } from '../../client/store.ts'
import { stableOf, type TabActs, type TermTab } from '../acts/tabs.ts'
import { layoutPref } from '../prefs.ts'
import { childOf, DEFAULT, paneGone, refocused } from './panes-area.ts'
import type { WsRow } from './use-workspace.ts'

// a stored tab's key, to open again (acts/tabs.ts restoreTab)
const restorable = (p: string) => !isTabPane(p) && !isSide(p) && !childOf(p)

void scope.emit('layouts.set', layoutPref.load()).catch(report)

export function useStoredPanes({
  k,
  wsRow,
  by,
  tabs,
  restore,
  cur,
  commit,
}: {
  k: string
  wsRow: WsRow | undefined
  by: Record<string, WsLayout>
  tabs: TermTab[]
  restore: TabActs['restoreTab']
  cur: { current: WsLayout } // the tree final() renders
  commit: (next: WsLayout) => void
}) {
  // A workspace's stored tabs opened again, once, in their places.
  const stored = () => scope.read('layouts').by[k] // fresh: an effect before this one in the same flush may have set it
  useEffect(() => {
    const l = stored()
    const want = l && wsRow ? panesOf(l.tree).filter(restorable) : []
    if (!l || !wsRow || !want.length) return
    let tree = l.tree,
      focus = l.focus
    for (const p of want) {
      const id = restore(wsRow.host.name, wsRow.ws.id, p)
      if (id === null) tree = close(tree, p)
      else ((tree = rename(tree, p, `t${id}`)), focus === p && (focus = `t${id}`))
    }
    commit({ ...l, tree, focus: refocused(l, tree, focus) })
  }, [k, wsRow && by[k]])
  // Saved by what each tab shows; a command's terminal and a closed tab dropped. With no chat focused, the chats in one
  // group and the panel tabs in the column (fit makes it again) are no layout to keep, nor a workspace that its
  // connected host no longer lists.
  useEffect(() => {
    const gone = (w: string) => {
      const i = w.lastIndexOf('/'),
        h = state.hosts.find((x) => x.name === w.slice(0, i))
      return !!h?.connected && !h.workspaces.some((x) => x.id === w.slice(i + 1))
    }
    const byId = new Map(tabs.map((x) => [`t${x.id}`, x]))
    const name = (p: string) => (isTabPane(p) ? (byId.has(p) ? stableOf(byId.get(p)!) : null) : p)
    const out: Record<string, WsLayout> = {}
    for (const [w, l] of Object.entries(by)) {
      let tree = l.tree
      const keep = new Set<string>()
      for (const p of panesOf(tree)) {
        const s = paneGone(p) ? null : name(p)
        if (s) ((tree = rename(tree, p, s)), keep.add(s))
      }
      tree = prune(tree, keep)
      // fit's own tree from its panes: the default look
      const plain =
        panesOf(tree).every((p) => chatOf(p) || isSide(p))
        && JSON.stringify(tree) === JSON.stringify(fit(DEFAULT.tree, new Set(), panesOf(tree)))
      if (w && !gone(w) && (l.chat || !plain || l.width || l.strip))
        out[w] = { ...l, side: undefined, tree, focus: refocused(l, tree, name(l.focus) ?? '') }
    }
    layoutPref.save(out)
  }, [by, tabs])

  // The stored tree follows final's: an ended terminal leaves it, so does a panel or dock tab that its workspace does
  // not have (no git, no ticket, no ports), and one it lists comes in (fit). The next render's tree then has them from
  // the start, and so does what it shows (shown).
  useEffect(() => {
    const s = stored() ?? DEFAULT,
      f = cur.current.tree
    const gone = panesOf(s.tree).filter((p) => isSide(p) && !groupOf(f, p)),
      want = panesOf(f).filter((p) => isSide(p) && !groupOf(s.tree, p))
    if (!k || (!gone.length && !want.length)) return
    const left = gone.reduce(close, s.tree),
      tree = fit(left, new Set(panesOf(left)), want)
    commit({ ...s, tree, focus: refocused(s, tree) })
  })
}
