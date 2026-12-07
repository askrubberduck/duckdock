/** @jsxImportSource react */
// The right column: its groups, or their strip, under the PR's head (dock.tsx Side); a phone's pane over its dock.
import type { ReactNode } from 'react'

import { wsLabel } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { Project, ScriptState, WorkspacePort } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { Side, scriptTitle, type useDock } from '../dock.tsx'
import type { WsRow } from '../hooks/use-workspace.ts'
import type { Cmd } from '../items/palette.tsx'
import { kbd } from '../keys.ts'
import { terminals } from '../models.tsx'
import { Icon } from '../ui/icons.tsx'
import { Boundary, IconButton } from '../ui/ui.tsx'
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
  const at = phone && terminals() ? dock.mine.find((x) => x.tid === dock.tab) : undefined // the phone's open terminal
  return (
    <Side
      client={client}
      d={dock}
      host={wsRow?.host.name}
      ws={wsRow?.ws}
      ports={ports}
      tick={tick}
      inert={behind}
      open={columnShown}
      strip={strip}
      width={width}
      size={size}
      min={dockFolded}
      fold={foldDock}
      head={
        phone && columnShown && wsRow ? (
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
                : project && wsLabel(wsRow.ws) !== project.name
                  ? `${project.name} / ${wsLabel(wsRow.ws)}`
                  : wsLabel(wsRow.ws)}
            </span>
          </div>
        ) : undefined
      }
      acts={acts}
      column={column && <Boundary key={wsKey}>{column}</Boundary>}
    />
  )
}
