// A group's tab menu (panes-split.html 3): Split right, Split down, Move to (the other groups), Close.
import { boxes, groupOf, type Box, type Layout } from '../../client/layout.ts'
import { t } from '../../i18n/index.ts'
import type { MenuItems } from '../ui/menu.tsx'

type PaneMenuModel = {
  tree: Layout // the workspace's, as it renders
  phone: boolean // one group: no split, nowhere to move
  title: (pane: string) => string // a group's first tab, beside its place
  closable: boolean // a tab that Close takes out (a terminal's tab has its own ×, a column pane none)
  canClose?: (pane: string) => boolean // whether another tab in the same group is closable
}
type PaneMenuActions = {
  split: (pane: string, dir: 'row' | 'col') => void
  move: (pane: string, to: string) => void // to: a pane of the group it goes to
  close: (pane: string) => void // its tab's ×
  closeMany?: (panes: string[]) => void
}

// A group's place in the area: left or right where it shares the width, top or bottom where it shares the height.
const placeOf = (b: Box) =>
  [
    b.w < 1 && t(b.x + b.w / 2 < 0.5 ? 'pane.left' : 'pane.right'),
    b.h < 1 && t(b.y + b.h / 2 < 0.5 ? 'pane.top' : 'pane.bottom'),
  ]
    .filter(Boolean)
    .join(' ') || t('pane.main')

export function paneMenu(
  { tree, phone, title, closable, canClose }: PaneMenuModel,
  { split, move, close, closeMany }: PaneMenuActions,
  pane: string,
): MenuItems {
  const own = groupOf(tree, pane),
    all = boxes(tree)
  const places = all.map((x) => placeOf(x.b))
  const to: MenuItems = phone
    ? []
    : all.map(({ g }, i) => ({
        // two groups in one place (three in a row): their order tells them apart
        label: places.indexOf(places[i]!) === places.lastIndexOf(places[i]!) ? places[i]! : `${places[i]} ${i + 1}`,
        aside: title(g.panes[0] ?? ''),
        checked: g === own,
        act: () => g !== own && move(pane, g.active),
      }))
  const idx = own ? own.panes.indexOf(pane) : -1
  const others = own && canClose ? own.panes.filter((p) => p !== pane && canClose(p)) : []
  const right = own && canClose && idx >= 0 ? own.panes.slice(idx + 1).filter(canClose) : []
  return [
    ...(phone || !own
      ? []
      : [
          { label: t('pane.splitRight'), disabled: own.panes.length < 2, act: () => split(pane, 'row') },
          { label: t('pane.splitDown'), disabled: own.panes.length < 2, act: () => split(pane, 'col') },
        ]),
    ...(to.length > 1 ? [{ label: t('pane.moveTo'), sub: to }] : []),
    ...(closable && own ? [{ label: t('tab.close'), act: () => close(pane) }] : []),
    ...(closeMany && others.length ? [{ label: t('tab.closeOthers'), act: () => closeMany(others) }] : []),
    ...(closeMany && right.length ? [{ label: t('tab.closeRight'), act: () => closeMany(right) }] : []),
  ]
}
