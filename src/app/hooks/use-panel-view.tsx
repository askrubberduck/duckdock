/** @jsxImportSource react */
// The right panel's reads and tabs (panel.tsx usePanel), for the panel and for a tab of it moved into the main area;
// none without a workspace.
import type { Dispatch, JSX, SetStateAction } from 'react'

import type { Project, PullRequest, WorkspaceStatus } from '../../protocol.ts'
import type { TicketList } from '../../tickets-shared.ts'
import type { WsClient } from '../app-types.ts'
import type { Confirm, useChanges } from '../changes.tsx'
import type { FileMenus } from '../items/files.tsx'
import { LaneSide, type Lane } from '../lane.tsx'
import type { MenuOn, ShowChanges } from '../main.tsx'
import type { Overlay } from '../overlay.ts'
import { usePanel, type PanelProps } from '../panel.tsx'
import type { PanelTab } from '../panes/registry.tsx'
import type { PrActs } from '../pr-parts.tsx'
import type { MenuItems } from '../ui/menu.tsx'
import type { WsRow } from './use-workspace.ts'

type PanelViewModel = {
  client: WsClient
  wsKey: string | null
  wsRow: WsRow | undefined
  project: Project | undefined
  panel: PanelTab
  rightOpen: boolean
  tick: number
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
  prActs: PrActs | undefined
  panelShown: PanelTab[] // the panel tabs that the main area's groups show
}
type PanelViewActions = {
  setOverlay: Dispatch<SetStateAction<Overlay | null>>
  openFile: PanelProps['openFile']
  confirm: Confirm
  showChanges: ShowChanges
  fileMenu: FileMenus['fileMenu']
  menuOn: MenuOn
  dots: (items: () => MenuItems) => JSX.Element
}

export function usePanelView(
  {
    client,
    wsKey,
    wsRow,
    project,
    panel,
    rightOpen,
    tick,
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
    prActs,
    panelShown,
  }: PanelViewModel,
  { setOverlay, openFile, confirm, showChanges, fileMenu, menuOn, dots }: PanelViewActions,
) {
  return usePanel(
    client,
    wsRow && prActs
      ? {
          host: wsRow.host.name,
          ws: wsRow.ws,
          shown: rightOpen || panelShown.length > 0,
          tick,
          want: panel,
          wantArts: panelShown.includes('artifacts'),
          openFile,
          git: !!project?.git,
          confirm,
          st: wst,
          stErr: wstErr,
          branch: liveBranch,
          thePr,
          stack: thePrStack,
          changes,
          open: showChanges,
          menu: { on: menuOn, dots, file: fileMenu },
          refresh: prActs.refresh,
          pr: { list: prList, others: wsRow.host.workspaces, acts: prActs },
          ticket:
            curTicket && tl && !tl.unset
              ? { key: curTicket, view: () => client.tickets.view(curTicket, project?.approvedOrigin ?? undefined) }
              : undefined,
          work: curTicket ? { key: curTicket, open: () => setOverlay({ k: 'work', item: curTicket }) } : undefined,
          lane: lane && (
            <LaneSide
              lane={lane}
              page={curTicket ? () => setOverlay({ k: 'work', item: curTicket }) : undefined}
            />
          ),
        }
      : undefined,
    wsKey,
  )
}
