/** @jsxImportSource react */
// The right column, shown or hidden as one, its bodies mounted while hidden: its groups, or their strip, under the PR's
// head; a tablet's drawer; a phone's pane, the panel or the dock.
import type { ReactNode } from 'react'

import { wsLabel } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { Project, WorkspacePort } from '../../protocol.ts'
import { terminals } from '../agents/models.tsx'
import type { WsClient } from '../app-types.ts'
import type { WsRow } from '../hooks/use-workspace.ts'
import { Dock, type useDock } from '../layout/dock.tsx'
import { Boundary, IconButton, Resizer } from '../ui/ui.tsx'
export type SidePaneModel = {
  client: WsClient
  columnShown: boolean // usePanes columnShown
  phone: boolean
  tick: number
  ports: WorkspacePort[] // the workspace's listening ports (main.tsx reads them while the column shows)
  wsKey: string | null
  wsRow: WsRow | undefined
  project: Project | undefined
  dock: ReturnType<typeof useDock>
  dockOn: boolean // a phone's pane shows the dock, else the panel (use-panes.ts dockOn)
  behind: boolean
  column: ReactNode // its groups or their strip (layout/main-area.tsx side)
  strip: boolean
  width: number | undefined // its own in px, dragged (client/domains/layout.ts); none: the stylesheet's
  phead?: ReactNode // a phone's head and tabs (bar.tsx phoneHead) over its pane; a terminal keeps its own bar
}
export type SidePaneActions = {
  closeSide: () => void
  size: (width?: number) => void
}

export const sidePane = (
  {
    client,
    columnShown,
    phone,
    tick,
    ports,
    wsKey,
    wsRow,
    project,
    dock,
    dockOn,
    behind,
    column,
    strip,
    width,
    phead,
  }: SidePaneModel,
  { closeSide, size }: SidePaneActions,
) => {
  const head = phone && columnShown ? wsRow : undefined // a phone's pane of its own: its bar, the panel or the dock
  const docked = head && dockOn ? head : undefined
  const at = docked && terminals() ? dock.mine.find((x) => x.tid === dock.tab) : undefined // the phone's open terminal
  const shown = !!wsRow && (!!head || (!!column && (columnShown || strip))) // a tree with no column: none
  return (
    <aside
      className={`right${strip ? ' strip' : ''}${docked ? ' dock-only' : ''}${at ? ' term-full' : ''}`}
      inert={behind}
      aria-label={strip ? t('panel.folded') : undefined}
      style={{ width: head || strip ? undefined : width, display: shown ? 'flex' : 'none' }}
    >
      {!strip && (
        <Resizer
          edge="left"
          set={size}
          min={280}
          max={() => innerWidth * 0.6}
          label={t('panel.resize')}
        />
      )}
      {head && !at && phead}
      {head && (at || !phead) && (
        <div className="bar phone-side-bar">
          <IconButton
            icon="arrowLeft"
            className="phone-back"
            label={at ? t('dock.terms') : t('phone.backChat')}
            onClick={at ? () => dock.show('terms') : closeSide}
          />
          <span className="tt">
            {at
              ? `${dock.nameOf(at)} · ${at.host}`
              : project && wsLabel(head.ws) !== project.name
                ? `${project.name} / ${wsLabel(head.ws)}`
                : wsLabel(head.ws)}
          </span>
        </div>
      )}
      {column && <Boundary key={wsKey}>{column}</Boundary>}
      {docked && (
        <Dock
          client={client}
          d={dock}
          host={docked.host.name}
          ws={docked.ws}
          ports={ports}
          tick={tick}
        />
      )}
    </aside>
  )
}
