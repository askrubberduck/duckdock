// A group's tab menu (panes-split.html 3): Keep open (a preview), Split right, Split down, Move left and right
// in its row, Move to (the other groups), Close.
import { boxes, groupOf, type Box, type Layout } from '../../client/layout.ts'
import { t } from '../../i18n/index.ts'
import type { MenuItems } from '../ui/menu.tsx'

type PaneMenuModel = {
  tree: Layout // the workspace's, as it renders
  phone: boolean // one group: no split, nowhere to move
  title: (pane: string) => string // a group's first tab, beside its place
  closable: boolean // a tab that Close takes out (a terminal's tab has its own ×, a column pane none)
  canClose?: (pane: string) => boolean // whether another tab in the same group is closable
  preview: boolean // a file's tab that the next file takes
  starts?: boolean // a terminal: its split starts a new one, so it needs no other tab
  row: (own: string[]) => string[] // the tabs that a group's row shows, in its order
  pinned: (pane: string) => boolean // a pinned chat: it stays among the pinned ones
}
type PaneMenuActions = {
  split: (pane: string, dir: 'row' | 'col') => void
  move: (pane: string, to: string) => void // to: a pane of the group it goes to
  put: (pane: string, to: string, after: boolean) => void // before or after another tab of its row
  keep: (pane: string) => void // the preview becomes a tab of its own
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
  { tree, phone, title, closable, canClose, preview, starts, row, pinned }: PaneMenuModel,
  { split, move, put, keep, close, closeMany }: PaneMenuActions,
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
  const others = own && canClose ? own.panes.filter((p) => p !== pane && canClose(p)) : []
  const tabs = own ? row(own.panes) : [],
    at = tabs.indexOf(pane)
  const right = canClose && at >= 0 ? tabs.slice(at + 1).filter(canClose) : []
  const step = (label: string, to: string | undefined, after: boolean) => ({
    label,
    disabled: to === undefined || pinned(to) !== pinned(pane),
    act: () => to !== undefined && put(pane, to, after),
  })
  return [
    ...(preview ? [{ label: t('tab.keep'), act: () => keep(pane) }] : []),
    ...(phone || !own
      ? []
      : [
          { label: t('pane.splitRight'), disabled: !starts && own.panes.length < 2, act: () => split(pane, 'row') },
          { label: t('pane.splitDown'), disabled: !starts && own.panes.length < 2, act: () => split(pane, 'col') },
        ]),
    ...(phone || at < 0 || tabs.length < 2
      ? []
      : [step(t('pane.moveLeft'), tabs[at - 1], false), step(t('pane.moveRight'), tabs[at + 1], true)]),
    ...(to.length > 1 ? [{ label: t('pane.moveTo'), sub: to }] : []),
    ...(closable && own ? [{ label: t('tab.close'), act: () => close(pane) }] : []),
    ...(closeMany && others.length ? [{ label: t('tab.closeOthers'), act: () => closeMany(others) }] : []),
    ...(closeMany && right.length ? [{ label: t('tab.closeRight'), act: () => closeMany(right) }] : []),
  ]
}
