// The menus of the sidebar's terminals: a terminal's (its tab, its group's ⋯) and a space's row.
import { groupOf, groups, panesOf } from '../../client/layout.ts'
import type { SpaceRow } from '../../client/spaces.ts'
import { wsLabel } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { Spaces } from '../hooks/use-spaces.ts'
import type { MenuItems } from '../ui/menu.tsx'

type Model = Pick<Spaces, 'rows' | 'rowName' | 'nameOf' | 'ended' | 'hostsOf' | 'placesOf' | 'zoomed'> & {
  phone: boolean
}
type Actions = Pick<
  Spaces['acts'],
  'split' | 'join' | 'move' | 'place' | 'apart' | 'zoom' | 'send' | 'restart' | 'close'
> & {
  setRenaming: (k: string) => void
}

export function termMenu(m: Model, a: Actions, pane: string): MenuItems {
  const row = m.rows.find((r) => panesOf(r.tree).includes(pane))
  if (!row) return []
  const own = groupOf(row.tree, pane),
    alone = panesOf(row.tree).length === 1
  const tabs = own?.panes ?? [],
    at = tabs.indexOf(pane)
  const places = m.placesOf(pane)
  const to: MenuItems = [
    ...(m.phone ? [] : groups(row.tree))
      .filter((g) => g !== own)
      .map((g) => ({ label: g.panes.map(m.nameOf).join(', '), act: () => a.move(pane, g.active) })),
    ...m.rows
      .filter((r) => r !== row)
      .map((r) => ({ label: m.rowName(r), aside: m.hostsOf(r).join(', '), act: () => a.join(pane, r.id) })),
    ...(alone ? [] : [null, { label: t('space.apart'), act: () => a.apart(pane) }]),
  ]
  return [
    ...(m.ended(pane) ? [{ label: t('term.restart'), act: () => void a.restart(pane) }] : []),
    { label: t('term.rename'), act: () => a.setRenaming(pane) },
    ...(m.phone
      ? []
      : [
          { label: t('pane.splitRight'), act: () => a.split(pane, 'row') },
          { label: t('pane.splitDown'), act: () => a.split(pane, 'col') },
          ...(groups(row.tree).length > 1
            ? [{ label: t(m.zoomed ? 'space.unzoom' : 'space.zoom'), act: () => a.zoom(pane) }]
            : []),
        ]),
    ...(m.phone || tabs.length < 2
      ? []
      : [
          { label: t('pane.moveLeft'), disabled: !at, act: () => a.place(pane, tabs[at - 1]!, false) },
          {
            label: t('pane.moveRight'),
            disabled: at === tabs.length - 1,
            act: () => a.place(pane, tabs[at + 1]!, true),
          },
        ]),
    ...(to.length ? [null, { label: t('pane.moveTo'), sub: to[0] ? to : to.slice(1) }] : []),
    ...(places.length && !m.ended(pane)
      ? [
          ...(to.length ? [] : [null]),
          {
            label: t('space.toWs'),
            sub: places.map(({ w, project }) => ({
              label: wsLabel(w),
              aside: project,
              act: () => void a.send(pane, w),
            })),
          },
        ]
      : []),
    null,
    { label: t('term.end'), danger: true, act: () => a.close(pane) },
  ]
}

// at: its place among the rows.
export const spaceMenu = (
  r: SpaceRow,
  { at, of }: { at: number; of: number },
  a: Pick<Actions, 'close'> & { rename: () => void; endAll: () => void; order: (to: number) => void },
): MenuItems => {
  const [one, more] = panesOf(r.tree)
  return [
    { label: t('menu.rename'), act: a.rename },
    ...(of < 2
      ? []
      : [
          { label: t('menu.moveUp'), disabled: !at, act: () => a.order(at - 1) },
          { label: t('menu.moveDown'), disabled: at === of - 1, act: () => a.order(at + 1) },
        ]),
    null,
    more
      ? { label: t('space.endAll'), danger: true, act: a.endAll }
      : { label: t('term.end'), danger: true, act: () => a.close(one!) },
  ]
}
