/** @jsxImportSource react */
// Right panel for the selected workspace: a PR header (stack position, number, state, Ready for review), then
// Changes (the list, changes.tsx; a file opens in the main view, diff.tsx), PR (details, checks), Ticket (the branch's, tickets.ts), Files, Status; the scripts are in the dock (dock.tsx). Refetches when `tick`
// moves (manual refresh, a turn_end or a script exit in this workspace, or a script run).
import { type ReactNode } from 'react'

import { useArtifacts, useThreads } from '../client/artifacts.ts'
import type { Client } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { type PullRequest, type Result, type Workspace, type WorkspaceStatus } from '../protocol.ts'
import { type Changes, ChangesList, type Confirm } from './changes.tsx'
import type { TabFile } from './file-view.tsx'
import { LinkHost } from './markdown.tsx'
import { lab } from './models.tsx'
import { Artifacts, Files, type RowMenu } from './panel-files.tsx'
import { PrHead, PrView, prAct } from './panel-pr.tsx'
import { Status } from './panel-status.tsx'
import { TicketView } from './panel-ticket.tsx'
import { Err } from './settings-kit.tsx'
import { Icon } from './ui/icons.tsx'
import { Empty, IconButton, Tab, Tabs } from './ui/ui.tsx'

export type PanelTab = 'changes' | 'files' | 'artifacts' | 'status' | 'pr' | 'ticket' // pr: the PR tab (details, checks, stack)

// st, stErr: use-workspace-git.ts's workspace.status; branch: the live one (st's once loaded); thePr, stack: the PR by it. changes:
// the list's model (changes.tsx), shared with the main view; open: a file shown there. openFile: a file or an artifact
// in a main-area tab.
export function Panel({
  client,
  host,
  ws,
  openFile,
  tick,
  tab: want,
  setTab,
  git,
  refresh,
  pr,
  ticket,
  work,
  lane,
  confirm,
  st,
  stErr,
  branch,
  thePr,
  stack,
  changes,
  open,
  menu,
}: {
  client: Client
  host: string
  ws: Workspace
  tick: number
  tab: PanelTab
  setTab: (t: PanelTab) => void
  git: boolean // Project.git: outside git only the Files and Status tabs
  refresh: () => void
  pr: { list?: Result<'pr.list'> } & Pick<
    Parameters<typeof PrView>[0],
    'others' | 'switchTo' | 'jump' | 'archive' | 'fix'
  >
  ticket?: Parameters<typeof TicketView>[0]['ticket'] // the branch names a ticket and a tracker is set up
  work?: { key: string; open: () => void } // the branch names a ticket: its Work item, linked atop the PR and Ticket tabs
  lane?: ReactNode // the chat's ticket lane (lane.tsx LaneSide), atop the Ticket tab
  confirm: Confirm
  st: WorkspaceStatus | null
  stErr: unknown // the failure itself, for notifyError
  branch: string | null | undefined
  thePr?: PullRequest
  stack: PullRequest[] | null
  changes: Changes
  open: (path: string) => void
  menu: RowMenu
  openFile: (f: TabFile) => void
}) {
  const { list, ...prActs } = pr
  const arts = useArtifacts(client, lab('artifacts') ? host : undefined, ws)?.v ?? null // Labs' artifacts off: none
  // read while the Artifacts tab shows: its rows' counts
  const threads = useThreads(client, lab('artifacts') && want === 'artifacts' ? host : undefined, ws)?.v ?? undefined
  // Its tab is there while it lists one.
  const hasArts = lab('artifacts') && !!arts?.length
  const artsTab = hasArts ? (['artifacts'] as const) : []
  const tab =
    (git || want === 'status' || want === 'artifacts') && (want !== 'artifacts' || hasArts)
      ? want
      : git
        ? 'changes'
        : 'files'
  const count = changes.count
  const ready = () => thePr && prAct('ready', client.call, confirm, host, ws.projectId, thePr, refresh)
  const merge = () => thePr && prAct('merge', client.call, confirm, host, ws.projectId, thePr, refresh)
  const workLink = work && (
    <button
      className="ghost work-link"
      onClick={work.open}
    >
      <Icon
        name="layers"
        size={12}
      />
      <span className="grow">{t('work.link', { key: work.key })}</span>
      <Icon
        name="chevronRight"
        size={12}
      />
    </button>
  )
  // Status: conflicts, else what is to pull and push.
  const s = st?.sync,
    conflicts = st?.conflicts?.length ?? 0
  const sync = conflicts ? (
    <span
      className="count err"
      title={t('git.conflicts', { n: conflicts })}
    >
      !{conflicts}
    </span>
  ) : s && (s.ahead || s.behind) ? (
    <span className="count">{[s.behind && `↓${s.behind}`, s.ahead && `↑${s.ahead}`].filter(Boolean).join(' ')}</span>
  ) : null
  const label = (x: PanelTab) =>
    x === 'changes' && count !== null ? (
      <>
        {t('panel.tab.changes')} <span className="count">{count}</span>
      </>
    ) : x === 'artifacts' && arts?.length ? (
      <>
        {t('panel.tab.artifacts')} <span className="count">{arts.length}</span>
      </>
    ) : x === 'status' && sync ? (
      <>
        {t('panel.tab.status')} {sync}
      </>
    ) : (
      t(`panel.tab.${x}`)
    )
  return (
    <LinkHost.Provider value={host}>
      <div className="panel">
        <PrHead
          host={host}
          pr={thePr}
          stack={stack}
          ready={ready}
          branch={branch}
        />
        <div className="bar">
          <Tabs>
            {(git
              ? ([
                  'changes',
                  'pr',
                  ...(ticket || lane ? ['ticket' as const] : []),
                  ...artsTab,
                  'files',
                  'status',
                ] as const)
              : ([...artsTab, 'files', 'status'] as const)
            ).map((x) => (
              <Tab
                key={x}
                on={tab === x}
                onClick={() => setTab(x)}
              >
                {label(x)}
              </Tab>
            ))}
          </Tabs>
          <div className="acts">
            <IconButton
              icon="refresh"
              label={t('common.refresh')}
              onClick={refresh}
            />
          </div>
        </div>
        {tab === 'changes' && (
          <ChangesList
            c={changes}
            open={open}
            menu={{ on: menu.on, dots: menu.dots, items: (f) => menu.file(f.path, () => open(f.path), f) }}
          />
        )}
        {tab === 'artifacts' && (
          <Artifacts
            list={arts}
            threads={threads}
            open={openFile}
          />
        )}
        {tab === 'files' && (
          <Files
            client={client}
            host={host}
            ws={ws}
            tick={tick}
            open={openFile}
            menu={menu}
          />
        )}
        {tab === 'status' && (
          <Status
            client={client}
            host={host}
            ws={ws}
            st={st}
            err={stErr}
            done={refresh}
            confirm={confirm}
          />
        )}
        {(tab === 'pr' || (tab === 'ticket' && !lane)) && workLink}
        {tab === 'pr'
          && (!branch ? (
            <Empty>{t('pr.noBranch')}</Empty>
          ) : !list ? (
            <Empty>{t('common.loading')}</Empty>
          ) : list.error ? (
            <div className="pad">
              <Err
                e={list.error}
                retry={refresh}
              />
            </div>
          ) : !thePr ? (
            <Empty>{t('pr.none', { branch })}</Empty>
          ) : (
            <PrView
              client={client}
              host={host}
              ws={ws}
              tick={tick}
              pr={thePr}
              stack={stack}
              ready={ready}
              merge={merge}
              {...prActs}
            />
          ))}
        {tab === 'ticket' && lane}
        {tab === 'ticket'
          && (ticket ? (
            <TicketView
              host={host}
              ticket={ticket}
              tick={tick}
            />
          ) : (
            !lane && <Empty>{t('ticket.none')}</Empty>
          ))}
      </div>
    </LinkHost.Provider>
  )
}
