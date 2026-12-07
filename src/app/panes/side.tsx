/** @jsxImportSource react */
// The right column: the panel over the dock (dock.tsx Side).
import type { Dispatch, SetStateAction } from 'react'

import { panelPane } from '../../client/layout.ts'
import { wsLabel } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { Project, ScriptState, WorkspacePort } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { Side, scriptTitle, type DockTerm, type useDock } from '../dock.tsx'
import type { WsRow } from '../hooks/use-workspace.ts'
import type { Cmd } from '../items/palette.tsx'
import { kbd } from '../keys.ts'
import { dragTab } from '../layout/split.tsx'
import type { MenuOn } from '../main.tsx'
import { terminals } from '../models.tsx'
import { panelBody, type PanelView } from '../panel.tsx'
import { Icon } from '../ui/icons.tsx'
import type { MenuItems } from '../ui/menu.tsx'
import { Boundary, IconButton } from '../ui/ui.tsx'
import type { PanelTab } from './registry.tsx'
export type SidePaneModel = {
  client: WsClient
  rightOpen: boolean
  phone: boolean
  tick: number
  ports: WorkspacePort[] // the workspace's listening ports (main.tsx reads them while the column shows)
  wsKey: string | null
  wsRow: WsRow | undefined
  project: Project | undefined
  dock: ReturnType<typeof useDock>
  defScript: ScriptState | undefined
  behind: boolean
  away: (x: DockTerm) => boolean // a terminal moved into the main area
  panelView: PanelView | undefined // the panel's reads and tabs (panel.tsx usePanel)
  awayPanel: (x: PanelTab) => boolean // a panel tab moved into the main area
}
export type SidePaneActions = {
  setPanel: Dispatch<SetStateAction<PanelTab>>
  closeSide: () => void
  cmd: (id: string) => Cmd
  menuOn: MenuOn
  termMenu: (x: DockTerm) => MenuItems
  panelMenu: (x: PanelTab) => MenuItems // a panel tab's: Move to the main area's groups
  dragPane: ((pane: string | null) => void) | undefined // a terminal's or a panel tab dragged onto a group (layout/split.tsx dragTab)
}

export const sidePane = (
  {
    client,
    rightOpen,
    phone,
    tick,
    ports,
    wsKey,
    wsRow,
    project,
    dock,
    defScript,
    behind,
    away,
    panelView,
    awayPanel,
  }: SidePaneModel,
  { setPanel, closeSide, cmd, menuOn, termMenu, panelMenu, dragPane }: SidePaneActions,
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
      open={rightOpen}
      phone={phone}
      away={away}
      termMenu={phone ? undefined : (x) => ({ ...menuOn(() => termMenu(x)), ...dragTab(`term:${x.n}`, dragPane) })}
      head={
        phone && rightOpen && wsRow ? (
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
      acts={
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
      }
      panel={
        panelView && (
          <Boundary key={wsKey}>
            {panelBody(
              panelView,
              setPanel,
              awayPanel,
              phone ? undefined : (x) => ({ ...menuOn(() => panelMenu(x)), ...dragTab(panelPane(x), dragPane) }),
            )}
          </Boundary>
        )
      }
    />
  )
}
