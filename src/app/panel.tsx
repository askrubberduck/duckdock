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
// in a main-area tab. shown: the side column is open, or a panel tab shows in the main area (moved there). want: the
// tab the panel would show.
export type PanelProps = {
  host: string
  ws: Workspace
  shown: boolean
  tick: number
  want: PanelTab
  wantArts: boolean // the Artifacts tab shows in the main area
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
}

// The panel's reads and its tabs (registry.tsx panelPanes), for the panel and for a tab moved into the main area; none
// without a workspace. Its reads start again with each workspace (key).
export function usePanel(client: Client, c: PanelProps | undefined, key: string | null) {
  const { host, ws, shown, tick, want, wantArts, git, pr, ticket, work, lane, thePr } = c ?? {}
  // one read for the head and Checks; in a closed column nothing moves, so it reads nothing and keeps its view
  const seen = useRef({ key, tick: tick ?? 0, hard: pr?.acts.hard ?? 0, pr: thePr })
  if (shown || seen.current.key !== key) seen.current = { key, tick: tick ?? 0, hard: pr?.acts.hard ?? 0, pr: thePr }
  const [v, vErr, again] = usePrView(
    client,
    host ?? '',
    ws?.projectId,
    seen.current.pr,
    seen.current.tick,
    seen.current,
    key ?? undefined,
  )
  const failed = v?.checks.filter((x) => x.state === 'fail').length ?? 0
  const arts = useArtifacts(client, lab('artifacts') ? host : undefined, ws)?.v ?? null // Labs' artifacts off: none
  // read while the Artifacts tab shows: its rows' counts
  const threads =
    useThreads(client, lab('artifacts') && (want === 'artifacts' || wantArts) ? host : undefined, ws)?.v ?? undefined
  if (!c) return undefined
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
  const s = c.st?.sync,
    conflicts = c.st?.conflicts?.length ?? 0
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
    ...c,
    client,
    list: c.pr.list,
    acts: c.pr.acts,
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
  // Whether it has each tab, as the panel opens one (Ticket: in git, with no ticket or lane too; its listing follows the
  // chat's lane); undefined while it is not known yet (the artifacts not read).
  const has = (k: PanelTab): boolean | undefined =>
    k === 'artifacts' && arts === null && lab('artifacts') ? undefined : (p[k].open ?? p[k].listed)
  return { ...c, p, v, failed, menuWork, has }
}
export type PanelView = NonNullable<ReturnType<typeof usePanel>>

// The panel: the PR's head over its tabs. away: a tab moved into the main area (its tab is gone here); tabOf: a tab's
// menu and drag (items/panes.ts, layout/split.tsx dragTab).
export function panelBody(
  c: PanelView,
  setTab: (t: PanelTab) => void,
  away: (x: PanelTab) => boolean,
  tabOf?: (x: PanelTab) => object,
) {
  const { host, ws, want, refresh, pr, thePr, stack, branch, p, v, failed, menuWork } = c
  const { others, acts } = pr
  const listed = PANEL_ORDER.filter((x) => p[x].listed && !away(x))
  const tab = (p[want].open ?? p[want].listed) && !away(want) ? want : listed[0]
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
            {listed.map((x) => (
              <Tab
                key={x}
                on={tab === x}
                onClick={() => setTab(x)}
                {...tabOf?.(x)}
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
        {tab && <Fragment key={tab}>{p[tab].render()}</Fragment>}
      </div>
    </LinkHost.Provider>
  )
}
