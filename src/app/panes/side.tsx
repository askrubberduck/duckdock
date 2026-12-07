/** @jsxImportSource react */
// The right column: the panel over the dock (dock.tsx Side).
import type { ComponentProps, JSX, Dispatch, SetStateAction } from 'react'

import { wsLabel } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { Project, WorkspaceStatus, PullRequest, ScriptState, WorkspacePort } from '../../protocol.ts'
import type { TicketList } from '../../tickets-shared.ts'
import type { WsClient } from '../app-types.ts'
import type { useChanges, Confirm } from '../changes.tsx'
import { Side, scriptTitle, type DockTerm, type useDock } from '../dock.tsx'
import type { WsRow } from '../hooks/use-workspace.ts'
import type { FileMenus } from '../items/files.tsx'
import type { Cmd } from '../items/palette.tsx'
import { kbd } from '../keys.ts'
import { LaneSide, type Lane } from '../lane.tsx'
import { dragTab } from '../layout/split.tsx'
import type { MenuOn, ShowChanges } from '../main.tsx'
import { terminals } from '../models.tsx'
import type { Overlay } from '../overlay.ts'
import { Panel } from '../panel.tsx'
import { type PrActs } from '../pr-parts.tsx'
import { Icon } from '../ui/icons.tsx'
import type { MenuItems } from '../ui/menu.tsx'
import { Boundary, IconButton } from '../ui/ui.tsx'
import type { PanelTab } from './registry.tsx'
export type SidePaneModel = {
  client: WsClient
  panel: PanelTab
  rightOpen: boolean
  phone: boolean
  tick: number
  ports: WorkspacePort[] // the workspace's listening ports (main.tsx reads them while the column shows)
  wsKey: string | null
  wsRow: WsRow | undefined
  project: Project | undefined
  tl: TicketList | undefined
  curTicket: string | undefined
  lane: Lane | null
  wst: WorkspaceStatus | null
  wstErr: unknown
  liveBranch: string | null
  prList: { prs: PullRequest[]; error?: string; fetchedAt: number } | undefined
  thePr: PullRequest | undefined
  thePrStack: PullRequest[] | null
  changes: ReturnType<typeof useChanges>
  dock: ReturnType<typeof useDock>
  defScript: ScriptState | undefined
  behind: boolean
  prActs: PrActs | undefined
  away: (x: DockTerm) => boolean // a terminal moved into the main area
}
export type SidePaneActions = {
  setOverlay: Dispatch<SetStateAction<Overlay | null>>
  setPanel: Dispatch<SetStateAction<PanelTab>>
  openFile: ComponentProps<typeof Panel>['openFile']
  closeSide: () => void
  confirm: Confirm
  showChanges: ShowChanges
  fileMenu: FileMenus['fileMenu']
  cmd: (id: string) => Cmd
  menuOn: MenuOn
  dots: (items: () => MenuItems) => JSX.Element
  termMenu: (x: DockTerm) => MenuItems
  dragPane: ((pane: string | null) => void) | undefined // a terminal's tab dragged onto a group (layout/split.tsx dragTab)
}

export const sidePane = (
  {
    client,
    panel,
    rightOpen,
    phone,
    tick,
    ports,
    wsKey,
    wsRow,
    project,
    tl,
    curTicket,
    lane,
    wst,
    wstErr,
    liveBranch,
    prList,
    thePr,
    thePrStack,
    changes,
    dock,
    defScript,
    behind,
    prActs,
    away,
  }: SidePaneModel,
  {
    setOverlay,
    setPanel,
    openFile,
    closeSide,
    confirm,
    showChanges,
    fileMenu,
    cmd,
    menuOn,
    dots,
    termMenu,
    dragPane,
  }: SidePaneActions,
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
        wsRow
        && prActs && (
          <Boundary key={wsKey}>
            <Panel
              client={client}
              host={wsRow.host.name}
              ws={wsRow.ws}
              shown={rightOpen}
              tick={tick}
              tab={panel}
              setTab={setPanel}
              openFile={openFile}
              git={!!project?.git}
              confirm={confirm}
              st={wst}
              stErr={wstErr}
              branch={liveBranch}
              thePr={thePr}
              stack={thePrStack}
              changes={changes}
              open={showChanges}
              menu={{ on: menuOn, dots, file: fileMenu }}
              refresh={prActs.refresh}
              pr={{ list: prList, others: wsRow.host.workspaces, acts: prActs }}
              ticket={
                curTicket && tl && !tl.unset
                  ? { key: curTicket, view: () => client.tickets.view(curTicket, project?.approvedOrigin ?? undefined) }
                  : undefined
              }
              work={curTicket ? { key: curTicket, open: () => setOverlay({ k: 'work', item: curTicket }) } : undefined}
              lane={
                lane && (
                  <LaneSide
                    lane={lane}
                    page={curTicket ? () => setOverlay({ k: 'work', item: curTicket }) : undefined}
                  />
                )
              }
            />
          </Boundary>
        )
      }
    />
  )
}
