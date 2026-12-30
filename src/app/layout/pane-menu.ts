// A pane's tab as the menus and the folded column show it: its name, its tab menu.
import { artName } from '../../client/artifacts.ts'
import { chatOf, chatPane, dockKind, isSide } from '../../client/layout.ts'
import { agentName } from '../../client/look.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { HostTerm } from '../../protocol.ts'
import { childOf, panelOf, tabsOf } from '../hooks/panes-area.ts'
import type { OpenTerm } from '../hooks/use-term-list.ts'
import { paneMenu } from '../items/panes.ts'
import { childTab } from '../panes/sub.tsx'
import { driverOf, giveTerm } from '../term/driver.tsx'
import type { MenuItems } from '../ui/menu.tsx'
import type { MainAreaActions, MainAreaModel } from './main-area.tsx'

export const termKey = (x: OpenTerm) => `term:${x.n}`
// A pane's name as plain text (a tab menu's places, the folded column's labels).
export const titleOf =
  ({ bar, dock, panel }: Pick<MainAreaModel, 'bar' | 'dock' | 'panel'>) =>
  (p: string) => {
    const x = bar.wsTabs.find((y) => `t${y.id}` === p),
      d = dock.mine.find((y) => termKey(y) === p),
      k = panelOf(p),
      dk = dockKind(p)
    if (x) return x.file ? (artName(x.file) ?? x.file.path) : x.changes ? t('diff.allChanges') : t(...x.title)
    if (d) return dock.nameOf(d)
    if (k) return t(k === 'changes' && panel?.task && !panel.task.at ? 'task.repos' : `panel.tab.${k}`)
    if (dk) return t(`dock.${dk}`)
    const c = childOf(p),
      ct = c && childTab(c)
    const r = bar.chats.find((y) => chatPane(y.key) === p)
    if (r) return r.session.title.trim() || r.session.id
    if (ct) return `${ct.mark} ${ct.title}`
    return t('cmd.newChat')
  }

// A chat's tab put beside another chat's: the shelf's chat order too.
export const orderTab = (a: Pick<MainAreaActions, 'orderChat'>, pane: string, to: string, after: boolean) => {
  const k = chatOf(pane),
    at = chatOf(to)
  if (k && at) a.orderChat(k, at, after)
}

// A terminal to an agent of its workspace, or back from it.
const agentMenu = (
  d: OpenTerm,
  row: HostTerm | undefined,
  chats: MainAreaModel['bar']['chats'],
  call: Client['call'],
): MenuItems => {
  if (!row || d.ended) return []
  if (driverOf(d.host, row)) return [{ label: t('term.take'), act: () => void giveTerm(call, d.host, row) }]
  const to = chats.flatMap(({ host, session: s }) =>
    host.name === d.host && s.workspace.id === d.id && !s.archivedAt
      ? [
          {
            label: s.title.trim() || s.id,
            aside: agentName(s.agent),
            act: () => void giveTerm(call, d.host, row, s.id),
          },
        ]
      : [],
  )
  return to.length ? [{ label: t('term.give'), sub: to }] : []
}

// A tab's menu (items/panes.ts).
export function paneMenuOf(
  m: Pick<MainAreaModel, 'l' | 'phone' | 'bar' | 'dock' | 'tops' | 'panel'>,
  a: Pick<MainAreaActions, 'panes' | 'tabs' | 'bar' | 'orderChat' | 'toTerms'> & Pick<Client, 'call'>,
): (pane: string) => MenuItems {
  const tab = (p: string) => m.bar.wsTabs.find((x) => `t${x.id}` === p)
  const canClose = (p: string) => !m.tops.has(p) && !isSide(p)
  const closeMany = (ps: string[]) => {
    const ids = ps.flatMap((p) => {
      const x = tab(p)
      return x ? [x.id] : []
    })
    if (ids.length) a.tabs.closeTab(...ids)
    for (const p of ps) if (!tab(p) && childOf(p) && !m.tops.has(p)) a.panes.drop(p)
  }
  const pinned = (p: string) => {
    const k = chatOf(p)
    return k !== undefined && a.bar.pinnedChat(k)
  }
  return (pane) => {
    const d = m.dock.mine.find((y) => termKey(y) === pane)
    const base = paneMenu(
      {
        tree: m.l.tree,
        phone: m.phone,
        title: titleOf(m),
        // a column pane is there while its workspace has it; a terminal's tab ends it (its ×)
        closable: canClose(pane),
        canClose,
        preview: !!tab(pane)?.preview,
        starts: !!d,
        row: (own) => tabsOf(own, m.dock.tabs, a.bar.pinnedChat),
        pinned,
      },
      {
        ...a.panes,
        split: (p, dir) =>
          d ? void m.dock.add({ to: p, side: dir === 'row' ? 'right' : 'bottom' }) : a.panes.split(p, dir),
        put: (p, to, after) => (orderTab(a, p, to, after), a.panes.putTab(p, to, after)),
        keep: (p) => {
          const x = tab(p)
          if (x) a.bar.pinTab(x.id)
        },
        close: (p) => closeMany([p]),
        closeMany,
      },
      pane,
    )
    if (!d) return base
    const extra: MenuItems = [
      ...(d.ended ? [{ label: t('term.restart'), act: () => m.dock.restart(d) }] : []),
      { label: t('term.rename'), act: () => a.bar.setRenaming(pane) },
      ...agentMenu(d, m.dock.rowOf(d), m.bar.chats, a.call),
    ]
    return [
      ...extra,
      null,
      ...base,
      ...(d.ended ? [] : [null, { label: t('space.toTerms'), act: () => a.toTerms(pane) }]),
    ]
  }
}
