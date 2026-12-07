/** @jsxImportSource react */
// The right column, shown or hidden as one, its bodies mounted while hidden: its groups, or their strip, under the PR's
// head; a tablet's drawer; a phone's pane over its dock.
import type { ReactNode } from 'react'

import { wsLabel } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { Project, ScriptState, WorkspacePort } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { Dock, scriptTitle, type useDock } from '../dock.tsx'
import type { WsRow } from '../hooks/use-workspace.ts'
import type { Cmd } from '../items/palette.tsx'
import { kbd } from '../keys.ts'
import { terminals } from '../models.tsx'
import { Icon } from '../ui/icons.tsx'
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
  dockFolded: boolean // a phone's dock folded (use-panes.ts dockFolded)
  acts: ReactNode // the dock's bar end (dockActs)
  behind: boolean
  column: ReactNode // its groups or their strip (layout/main-area.tsx side)
  strip: boolean
  width: number | undefined // its own in px, dragged (layout-domain.ts); none: the stylesheet's
}
export type SidePaneActions = {
  closeSide: () => void
  size: (width?: number) => void
  foldDock: (on: boolean) => void
}

// A dock's bar end: the default run script's run, or its stop while it runs (⌘R).
export const dockActs = (defScript: ScriptState | undefined, cmd: (id: string) => Cmd) =>
  defScript && (
    <button
      className="x"
      title={`${t('bar.runTip', { name: scriptTitle(defScript), command: defScript.command })} (${kbd('r')})`}
      aria-label={cmd('run').label}
      onClick={cmd('run').run}
    >
      {defScript.running ? (
        <span className="ok">
          <Icon
            name="stop"
            size={12}
          />
        </span>
      ) : (
        <Icon
          name="play"
          size={12}
        />
      )}
    </button>
  )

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
    dockFolded,
    acts,
    behind,
    column,
    strip,
    width,
  }: SidePaneModel,
  { closeSide, size, foldDock }: SidePaneActions,
) => {
  const head = phone && columnShown ? wsRow : undefined // a phone's pane of its own: its bar, the panel over the dock
  const at = head && terminals() ? dock.mine.find((x) => x.tid === dock.tab) : undefined // the phone's open terminal
  const shown = !!wsRow && (!!head || (!!column && (columnShown || strip))) // a tree with no column: none
  return (
    <aside
      className={`right${strip ? ' strip' : ''}${at ? ' term-full' : ''}`}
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
      {head && (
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
      {head && (
        <Dock
          client={client}
          d={dock}
          host={head.host.name}
          ws={head.ws}
          ports={ports}
          tick={tick}
          acts={acts}
          min={dockFolded}
          fold={foldDock}
        />
      )}
    </aside>
  )
}
