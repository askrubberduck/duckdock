/** @jsxImportSource react */
// Right panel for the selected workspace: the PR's head (panel-pr.tsx), then Changes (the list, changes.tsx; a file opens
// in the main view, diff.tsx), Checks (the PR's, pr-checks.tsx), Ticket (the branch's, tickets.ts), Artifacts, Files,
// Status; the scripts are in the dock (dock.tsx). Refetches when `tick` moves (manual refresh, a turn_end or a script
// exit in this workspace, or a script run).
import { Fragment, type ReactNode, useRef } from 'react'

import { useArtifacts, useThreads } from '../client/artifacts.ts'
import type { Client } from '../client/types.ts'
import { t, tn } from '../i18n/index.ts'
import { type PullRequest, type Result, type Workspace, type WorkspaceStatus } from '../protocol.ts'
import type { Changes, Confirm } from './changes.tsx'
import type { TabFile } from './file-view.tsx'
import { panelItems } from './items/panel.ts'
import { LinkHost } from './markdown.tsx'
import { lab } from './models.tsx'
import type { RowMenu } from './panel-files.tsx'
import { PrHead } from './panel-pr.tsx'
import type { TicketView } from './panel-ticket.tsx'
import { PANEL_ORDER, panelPanes, type PanelTab } from './panes/registry.tsx'
import { type PrActs, usePrView, viewSum } from './pr-parts.tsx'
import { Icon } from './ui/icons.tsx'
import { MenuButton } from './ui/menu.tsx'
import { IconButton, Tab, Tabs } from './ui/ui.tsx'

// st, stErr: use-workspace-git.ts's workspace.status; branch: the live one (st's once loaded); thePr, stack: the PR by it. changes:
// the list's model (changes.tsx), shared with the main view; open: a file shown there. openFile: a file or an artifact
// in a main-area tab. shown: the side column is open.
export function Panel({
  client,
  host,
  ws,
  shown,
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
  shown: boolean
  tick: number
  tab: PanelTab
  setTab: (t: PanelTab) => void
  git: boolean // Project.git: outside git only the Files and Status tabs
  refresh: () => void
  pr: { list?: Result<'pr.list'>; others: Workspace[]; acts: PrActs }
  ticket?: Parameters<typeof TicketView>[0]['ticket'] // the branch names a ticket and a tracker is set up
  // the branch names a ticket: its Work item, atop the Ticket tab, else in the ⋯ menu
  work?: { key: string; open: () => void }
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
  openFile: (f: TabFile, pin?: boolean) => void // pin: a double click keeps its tab
}) {
  const { list, others, acts } = pr
  // one read for the head and Checks; in a closed column nothing moves, so it reads nothing and keeps its view
  const seen = useRef<{ tick: number; hard: number; pr?: PullRequest }>({ tick, hard: acts.hard })
  if (shown) seen.current = { tick, hard: acts.hard, pr: thePr }
  const [v, vErr, again] = usePrView(client, host, ws.projectId, seen.current.pr, seen.current.tick, seen.current)
  const failed = v?.checks.filter((c) => c.state === 'fail').length ?? 0
  const arts = useArtifacts(client, lab('artifacts') ? host : undefined, ws)?.v ?? null // Labs' artifacts off: none
  // read while the Artifacts tab shows: its rows' counts
  const threads = useThreads(client, lab('artifacts') && want === 'artifacts' ? host : undefined, ws)?.v ?? undefined
  // Its tab is there while it lists one.
  const hasArts = lab('artifacts') && !!arts?.length
  const menuWork = git && (ticket || lane) ? undefined : work // the Ticket tab (workLink, LaneSide) links it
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
    <span
      className="count"
      title={[s.behind && tn('panel.commitsToPull', s.behind), s.ahead && tn('panel.commitsToPush', s.ahead)]
        .filter(Boolean)
        .join(', ')}
    >
      {[s.behind && `↓${s.behind}`, s.ahead && `↑${s.ahead}`].filter(Boolean).join(' ')}
    </span>
  ) : null
  const p = panelPanes({
    client,
    host,
    ws,
    tick,
    git,
    refresh,
    ticket,
    lane,
    confirm,
    st,
    stErr,
    branch,
    thePr,
    changes,
    open,
    menu,
    openFile,
    list,
    acts,
    v,
    vErr,
    again,
    failed,
    arts,
    threads,
    hasArts,
    sync,
    workLink,
  })
  const tab = (p[want].open ?? p[want].listed) ? want : git ? 'changes' : 'files'
  return (
    <LinkHost.Provider value={host}>
      <div className="panel">
        <PrHead
          host={host}
          ws={ws}
          pr={thePr}
          sum={thePr ? viewSum(thePr, v) : null}
          failed={failed}
          stack={stack}
          others={others}
          branch={branch}
          acts={acts}
        />
        <div className="bar">
          <Tabs>
            {PANEL_ORDER.filter((x) => p[x].listed).map((x) => (
              <Tab
                key={x}
                on={tab === x}
                onClick={() => setTab(x)}
              >
                {p[x].title}
              </Tab>
            ))}
          </Tabs>
          <div className="acts">
            {menuWork ? (
              <MenuButton
                className="x"
                label={t('menu.more')}
                first
                items={() => panelItems(menuWork.key, { refresh, openWork: menuWork.open })}
              >
                <Icon name="more" />
              </MenuButton>
            ) : (
              <IconButton
                icon="refresh"
                label={t('common.refresh')}
                onClick={refresh}
              />
            )}
          </div>
        </div>
        <Fragment key={tab}>{p[tab].render()}</Fragment>
      </div>
    </LinkHost.Provider>
  )
}
