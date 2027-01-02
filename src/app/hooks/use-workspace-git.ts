// The open workspace's git as the panel and All changes show it: its status kept current, its PR and stack, the
// ticket lane, and the changes.
import { useEffect, type Dispatch, type SetStateAction } from 'react'

import { askedPick, diffBases, prOf, stackOf } from '../../client/prs/prs.ts'
import { peekPrs, peekTickets } from '../../client/scope.ts'
import { useGitPoll, useWsStatus } from '../../client/use-ws-git.ts'
import type { Project, ProjectId, Workspace } from '../../protocol.ts'
import type { WsClient, Row } from '../app-types.ts'
import { useLane } from '../factory/lane.tsx'
import { type Confirm, useChanges, loadDiff } from '../files/changes.tsx'
import type { SetDialog } from '../overlay.ts'
import type { WsRow } from './use-workspace.ts'

export function useWorkspaceGit({
  client,
  onChanges,
  onPanel,
  setDialog,
  rightOpen,
  tick,
  seen,
  setSeen,
  call,
  wsRow,
  project,
  main,
  cur,
}: {
  client: WsClient
  onChanges: boolean // All changes is the shown tab
  onPanel: boolean // a panel tab moved into the main area shows
  setDialog: SetDialog
  rightOpen: boolean
  tick: number
  seen: number
  setSeen: Dispatch<SetStateAction<number>>
  call: WsClient['call']
  wsRow: WsRow | undefined
  project: Project | undefined
  // the open workspace and its project: its ticket's and lane's; wsRow and project are its own, or a task's picked repository
  main: { ws?: Workspace; project?: Project }
  cur: Row | undefined
}) {
  const tl = main.project?.approvedOrigin ? peekTickets(main.project.approvedOrigin) : undefined
  const linked = main.ws?.ticket
  // the chat's ticket lane (factory/lane.tsx): its pin, task card, this run's cards and needs-you
  const lane = useLane(client, cur?.host.name ?? '', cur?.host.connected ? cur.session : undefined, {
    origin: main.project?.approvedOrigin ?? undefined,
  })
  const prsOf = (host: string, projectId: ProjectId) => peekPrs(host, projectId)?.prs ?? []
  const prFor = (host: string, w: Workspace) => prOf(prsOf(host, w.projectId), w.branch, w.createdAt)
  const curPr = wsRow?.ws.branch && project ? prFor(wsRow.host.name, wsRow.ws) : undefined
  const curStack = curPr ? stackOf(prsOf(wsRow!.host.name, project!.id), curPr) : null
  // The panel's and All changes': workspace.status while either shows (the panel: its column, or a tab of it moved into
  // the main area); the PR by the live branch once loaded, else
  // Workspace.branch; one diff for the panel's list and the main view (files/changes.tsx).
  const shownWs = !!wsRow && (rightOpen || onChanges || onPanel)
  // Kept on screen while a refresh is asked (reset only by another workspace): a null between would blink the panel.
  const { st: wst, err: wstErr } = useWsStatus(call, wsRow?.host.name, wsRow?.ws.id, {
    on: shownWs,
    again: [wsRow?.ws.branch, tick, seen],
  })
  const liveBranch = wst?.branch ?? wsRow?.ws.branch ?? null
  useGitPoll(
    call,
    wsRow && { host: wsRow.host.name, ws: wsRow.ws.id, up: wsRow.host.connected },
    wst,
    () => setSeen((n) => n + 1),
    { focused: () => document.hasFocus() },
  )
  const prList = wsRow && project ? peekPrs(wsRow.host.name, project.id) : undefined
  const thePr = wsRow && prList && !prList.error ? prOf(prList.prs, liveBranch, wsRow.ws.createdAt) : undefined
  const thePrStack = thePr ? stackOf(prList!.prs, thePr) : null
  const confirm: Confirm = (text, label, act, danger) => setDialog({ k: 'confirm', text, label, act, danger })
  const changes = useChanges({
    client,
    at: wsRow && { host: wsRow.host.name, ws: wsRow.ws.id, chats: wsRow.ws.parent },
    on: shownWs && !wsRow.ws.archivedAt, // archive drops the worktree: nothing to diff
    branch: liveBranch,
    chat: !cur || wsRow?.ws.parent ? undefined : { id: cur.session.id, k: cur.key },
    tick: tick + seen,
    bases: diffBases(thePr, thePrStack),
    confirm,
    canRevert: wsRow?.ws.mode === 'worktree',
    task: wsRow?.ws.mode === 'task',
    pr: thePr,
    asked: (pick) => askedPick(pick, thePr, thePrStack, wst),
  })
  useEffect(() => void (shownWs && loadDiff()), [shownWs])
  return {
    tl,
    curTicket: lane?.pin.key ?? linked?.key,
    lane,
    prsOf,
    prFor,
    curStack,
    wst,
    wstErr,
    liveBranch,
    prList,
    thePr,
    thePrStack,
    confirm,
    changes,
  }
}
export type WorkspaceGit = ReturnType<typeof useWorkspaceGit>
