// A main-area tab's menu (panes-split.html 3): Split right, Split down, Move to (the other groups; a terminal's: the dock
// too, a panel tab's: the panel), Close. A dock terminal's or a panel's tab: Move to the main area's groups.
import { boxes, groupOf, type Box, type Layout } from '../../client/layout.ts'
import { t } from '../../i18n/index.ts'
import type { MenuItems } from '../ui/menu.tsx'

type PaneMenuModel = {
  tree: Layout // the workspace's, as it renders
  phone: boolean // one group: no split, nowhere to move
  title: (pane: string) => string // a group's first tab, beside its place
  home: 'dock' | 'panel' | null // a dock terminal's, a panel tab's: Move to lists it; Close puts it back there
  closable: boolean // a tab of the tree (the dock's terminal tab has its own ×)
}
type PaneMenuActions = {
  split: (pane: string, dir: 'row' | 'col') => void
  move: (pane: string, to: string) => void // to: a pane of the group it goes to
  drop: (pane: string) => void // out of the tree (a terminal: back to the dock, a panel tab: to the panel)
  close: (pane: string) => void // its tab's ×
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
  { tree, phone, title, home, closable }: PaneMenuModel,
  { split, move, drop, close }: PaneMenuActions,
  pane: string,
): MenuItems {
  const own = groupOf(tree, pane),
    all = boxes(tree)
  const places = all.map((x) => placeOf(x.b))
  const to: MenuItems = phone
    ? []
    : [
        ...all.map(({ g }, i) => ({
          // two groups in one place (three in a row): their order tells them apart
          label: places.indexOf(places[i]!) === places.lastIndexOf(places[i]!) ? places[i]! : `${places[i]} ${i + 1}`,
          aside: title(g.panes[0] ?? ''),
          checked: g === own,
          act: () => g !== own && move(pane, g.active),
        })),
        ...(home ? [{ label: t(`pane.${home}`), checked: !own, act: () => own && drop(pane) }] : []),
      ]
  return [
    ...(phone || !own
      ? []
      : [
          { label: t('pane.splitRight'), disabled: own.panes.length < 2, act: () => split(pane, 'row') },
          { label: t('pane.splitDown'), disabled: own.panes.length < 2, act: () => split(pane, 'col') },
        ]),
    ...(to.length > 1 ? [{ label: t('pane.moveTo'), sub: to }] : []),
    ...(closable && own ? [{ label: t('tab.close'), act: () => (home ? drop(pane) : close(pane)) }] : []),
  ]
}
