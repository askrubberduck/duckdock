// A pane's tab as the menus and the folded column show it: its name, its tab menu, and a group's tabs in their order.
import { artName } from '../../client/artifacts.ts'
import { chatPane, DOCK_KINDS, dockKind, dockPane, isSide, isTermPane, panelPane } from '../../client/layout.ts'
import { t } from '../../i18n/index.ts'
import type { DockTerm } from '../dock.tsx'
import { childOf, panelOf } from '../hooks/panes-area.ts'
import { paneMenu } from '../items/panes.ts'
import { PANEL_ORDER } from '../panes/registry.tsx'
import { childTab } from '../panes/sub.tsx'
import type { MenuItems } from '../ui/menu.tsx'
import type { MainAreaActions, MainAreaModel } from './main-area.tsx'

export const termKey = (x: DockTerm) => `term:${x.n}`
// a group's panes: the rest, then its panel tabs in the panel's order, Run and Ports, its terminals, whatever order they
// came in (fit appends)
const ORDER = [...PANEL_ORDER.map(panelPane), ...DOCK_KINDS.map(dockPane)]
const rank = (p: string) => (isTermPane(p) ? ORDER.length : ORDER.indexOf(p))
export const inOrder = (ps: string[]) => [...ps].sort((a, b) => rank(a) - rank(b))

// A pane's name as plain text (a tab menu's places, the folded column's labels).
export const titleOf =
  ({ bar, dock }: Pick<MainAreaModel, 'bar' | 'dock'>) =>
  (p: string) => {
    const x = bar.wsTabs.find((y) => `t${y.id}` === p),
      d = dock.mine.find((y) => termKey(y) === p),
      k = panelOf(p),
      dk = dockKind(p)
    if (x) return x.file ? (artName(x.file) ?? x.file.path) : x.changes ? t('diff.allChanges') : t(...x.title)
    if (d) return dock.nameOf(d)
    if (k) return t(`panel.tab.${k}`)
    if (dk) return t(`dock.${dk}`)
    const c = childOf(p),
      ct = c && childTab(c)
    const r = bar.chats.find((y) => chatPane(y.key) === p)
    if (r) return r.session.title.trim() || r.session.id
    if (ct) return `${ct.mark} ${ct.title}`
    return t('cmd.newChat')
  }

// A tab's menu (items/panes.ts).
export function paneMenuOf(
  m: Pick<MainAreaModel, 'l' | 'phone' | 'bar' | 'dock' | 'tops'>,
  a: Pick<MainAreaActions, 'panes' | 'tabs'>,
): (pane: string) => MenuItems {
  const tab = (p: string) => m.bar.wsTabs.find((x) => `t${x.id}` === p)
  return (pane) =>
    paneMenu(
      {
        tree: m.l.tree,
        phone: m.phone,
        title: titleOf(m),
        // a column pane is there while its workspace has it; a terminal's tab ends it (its ×)
        closable: !m.tops.has(pane) && !isSide(pane),
      },
      {
        ...a.panes,
        close: (p) => {
          const x = tab(p)
          if (x) a.tabs.closeTab(x.id)
          else if (childOf(p) && !m.tops.has(p)) a.panes.drop(p)
        },
      },
      pane,
    )
}
