/** @jsxImportSource react */
// Right panel for the selected workspace: the PR's head (panel/pr.tsx), then Changes (the list, files/changes.tsx; a file opens
// in the main view, files/diff.tsx), Checks (the PR's, pr/checks.tsx), Ticket (the workspace's, trackers/tickets.ts), Artifacts, Files,
// Status; the scripts are in the dock (dock.tsx). Refetches when `tick` moves (Status' fetch, a turn_end or a script
// exit in this workspace, or a script run).
import { type ReactNode, useRef } from 'react'

import { useArtifacts, useThreads } from '../../client/artifacts.ts'
import type { Client } from '../../client/types.ts'
import { t, tn } from '../../i18n/index.ts'
import { type PullRequest, type Result, type SessionId, type Workspace, type WorkspaceStatus } from '../../protocol.ts'
import { LinkHost } from '../chat/markdown.tsx'
import type { Changes, Confirm } from '../files/changes.tsx'
import type { TabFile } from '../files/file-view.tsx'
import { panelItems } from '../items/panel.ts'
import { PANEL_ORDER, panelPanes, type PanelTab } from '../panes/registry.tsx'
import { type PrActs, usePrView } from '../pr/parts.tsx'
import { lab } from '../shared-prefs.ts'
import { Icon } from '../ui/icons.tsx'
import { MenuButton } from '../ui/menu.tsx'
import type { RowMenu } from './files.tsx'
import { PrHead } from './pr.tsx'
import { TaskBack, TaskHead, type TaskPanel } from './task.tsx'
import type { TicketView } from './ticket.tsx'

// st, stErr: use-workspace-git.ts's workspace.status; branch: the live one (st's once loaded); thePr, stack: the PR by it. changes:
// the list's model (files/changes.tsx), shared with the main view; open: a file shown there. openFile: a file or an artifact
// in a main-area tab. shown: the side column is open, or a panel tab shows in the main area.
export type PanelProps = {
  host: string
  ws: Workspace
  shown: boolean
  tick: number
  wantArts: boolean // the Artifacts tab shows
  git: boolean // Project.git: outside git only the Files and Status tabs
  refresh: () => void
  pr: { list?: Result<'pr.list'>; others: Workspace[]; acts: PrActs }
  ticket?: Parameters<typeof TicketView>[0]['ticket'] // the workspace has a linked ticket
  // a linked ticket: its Work item, atop the Ticket tab, else in the ⋯ menu
  work?: { key: string; open: () => void }
  lane?: ReactNode // the chat's ticket lane (factory/lane.tsx LaneSide), atop the Ticket tab
  task?: TaskPanel // the workspace is a task: its repositories; ws, git, st… are the shown one's (task.at)
  confirm: Confirm
  st: WorkspaceStatus | null
  stErr: unknown // the failure itself, for the Status panel
  branch: string | null | undefined
  thePr?: PullRequest
  stack: PullRequest[] | null
  changes: Changes
  open: (path: string) => void
  chat?: SessionId // the chat shown, when it is the workspace's own (not a task's)
  showPick: (pick: string, by?: SessionId) => void // All changes on a pick, the panel's tab kept; by: a turn's chat
  menu: RowMenu
  openFile: (f: TabFile, pin?: boolean) => void // pin: a double click keeps its tab
}

// The panel's reads and its tabs (registry.tsx panelPanes), for the panel and for a tab moved into the main area; none
// without a workspace. Its reads start again with each workspace (key).
export function usePanel(client: Client, c: PanelProps | undefined, key: string | null) {
  const { host, ws, shown, tick, wantArts, pr, ticket, work, lane, thePr } = c ?? {}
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
  const threads = useThreads(client, lab('artifacts') && wantArts ? host : undefined, ws)?.v ?? undefined
  if (!c) return undefined
  // Its tab is there while it lists one.
  const hasArts = lab('artifacts') && !!arts?.length
  const menuWork = ticket || lane ? undefined : work // the Ticket tab (workLink, LaneSide) links it
  const workLink = work && (
    <button
      className="btn ghost work-link"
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
      className="meta err"
      title={t('git.conflicts', { n: conflicts })}
    >
      !{conflicts}
    </span>
  ) : s && (s.ahead || s.behind) ? (
    <span
      className="meta"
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
  // the tabs it lists, in their order: a group's (layout.ts fit)
  return { ...c, p, v, failed, menuWork, has, tabs: PANEL_ORDER.filter((k) => p[k].listed) }
}
export type PanelView = NonNullable<ReturnType<typeof usePanel>>

// The right column's head: the PR's, a task's or the way back to it from one repository, over its groups (layout/main-area.tsx).
export const panelHead = ({ host, ws, pr, thePr, stack, branch, failed, st, task }: PanelView) => (
  <LinkHost.Provider value={host}>
    {task?.at && (
      <TaskBack
        at={task.at}
        pick={task.pick}
      />
    )}
    {task && !task.at ? (
      <TaskHead trees={task.trees} />
    ) : (
      <PrHead
        host={host}
        ws={ws}
        pr={thePr}
        failed={failed}
        stack={stack}
        st={st}
        others={pr.others}
        branch={branch}
        acts={pr.acts}
      />
    )}
  </LinkHost.Provider>
)

// A group of panel tabs' acts, after its tab row: the ⋯ menu with the work item, where the Ticket tab does not link it.
export const panelActs = ({ menuWork }: PanelView) =>
  menuWork && (
    <div className="acts">
      <MenuButton
        className="icon-btn"
        label={t('menu.more')}
        first
        items={() => panelItems(menuWork.key, menuWork.open)}
      >
        <Icon name="more" />
      </MenuButton>
    </div>
  )
