import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react'

import { diffBases, prOf, stackOf } from '../../client/prs.ts'
import { peekPrs, peekTickets } from '../../client/scope.ts'
import { key } from '../../client/store.ts'
import type { Project, ProjectId, Workspace, WorkspaceStatus } from '../../protocol.ts'
import type { WsClient, Row } from '../app-types.ts'
import { type Confirm, useChanges, loadDiff } from '../changes.tsx'
import { useLane } from '../lane.tsx'
import type { Overlay } from '../overlay.ts'
import { useLoad } from '../settings-kit.tsx'
// The open workspace's git as the panel and All changes show it: its status kept current, its PR and stack, the
// ticket lane, and the changes.
import type { WsRow } from './use-workspace.ts'

export function useWorkspaceGit({
  client,
  onChanges,
  onPanel,
  setOverlay,
  rightOpen,
  tick,
  seen,
  setSeen,
  call,
  wsRow,
  project,
  cur,
}: {
  client: WsClient
  onChanges: boolean // All changes is the shown tab
  onPanel: boolean // a panel tab moved into the main area shows
  setOverlay: Dispatch<SetStateAction<Overlay | null>>
  rightOpen: boolean
  tick: number
  seen: number
  setSeen: Dispatch<SetStateAction<number>>
  call: WsClient['call']
  wsRow: WsRow | undefined
  project: Project | undefined
  cur: Row | undefined
}) {
  const tl = project?.approvedOrigin ? peekTickets(project.approvedOrigin) : undefined
  const linked = wsRow?.ws.ticket
  // the chat's ticket lane (lane.tsx): its pin, task card, this run's cards and needs-you
  const lane = useLane(client, cur?.host.name ?? '', cur?.host.connected ? cur.session : undefined, {
    origin: project?.approvedOrigin ?? undefined,
    tracker: !!linked || (!!tl && !tl.unset),
    title: tl?.tickets.find((x) => x.key === linked?.key && x.tracker === linked.tracker)?.title,
  })
  const prsOf = (host: string, projectId: ProjectId) => peekPrs(host, projectId)?.prs ?? []
  const prFor = (host: string, w: Workspace) => prOf(prsOf(host, w.projectId), w.branch, w.createdAt)
  const curPr = wsRow?.ws.branch && project ? prFor(wsRow.host.name, wsRow.ws) : undefined
  const curStack = curPr ? stackOf(prsOf(wsRow!.host.name, project!.id), curPr) : null
  // The panel's and All changes': workspace.status while either shows (the panel: its column, or a tab of it moved into
  // the main area); the PR by the live branch once loaded, else
  // Workspace.branch; one diff for the panel's list and the main view (changes.tsx).
  const shownWs = !!wsRow && (rightOpen || onChanges || onPanel)
  // Kept on screen while a refresh is asked (reset only by another workspace): a null between would blink the panel.
  const [wst, , , wstErr] = useLoad<WorkspaceStatus | null>(
    () => (wsRow && shownWs ? call(wsRow.host.name, 'workspace.status', { id: wsRow.ws.id }) : Promise.resolve(null)),
    [wsRow?.host.name, wsRow?.ws.id, wsRow?.ws.branch, tick, seen, shownWs],
    [wsRow?.host.name, wsRow?.ws.id],
  )
  const liveBranch = wst?.branch ?? wsRow?.ws.branch ?? null
  // The selected workspace's git kept current as a git client does: once its status first shows and then each minute
  // while the window has focus, its status and diff asked again, its remote fetched first (quietly) when the last
  // fetch is over 2 min old.
  const wstRef = useRef(wst)
  wstRef.current = wst
  const poll = () => {
    const st = wstRef.current,
      again = () => setSeen((n) => n + 1)
    if (!wsRow?.host.connected) return
    if (st?.branch && st.origin && (!st.fetchedAt || Date.now() - st.fetchedAt > 2 * 60_000))
      void call(wsRow.host.name, 'workspace.git', { id: wsRow.ws.id, op: 'fetch' }).then(again, again)
    else again()
  }
  const polled = useRef('')
  useEffect(() => {
    const k = wsRow ? key(wsRow.host.name, wsRow.ws.id) : ''
    if (wst && polled.current !== k) ((polled.current = k), poll())
  }, [wst])
  const pollRef = useRef(poll)
  pollRef.current = poll
  useEffect(() => {
    const timer = setInterval(() => document.hasFocus() && pollRef.current(), 60_000)
    return () => clearInterval(timer)
  }, [wsRow?.host.name, wsRow?.ws.id])
  const prList = wsRow && project ? peekPrs(wsRow.host.name, project.id) : undefined
  const thePr = wsRow && prList && !prList.error ? prOf(prList.prs, liveBranch, wsRow.ws.createdAt) : undefined
  const thePrStack = thePr ? stackOf(prList!.prs, thePr) : null
  const confirm: Confirm = (text, label, act, danger) => setOverlay({ k: 'confirm', text, label, act, danger })
  const changes = useChanges({
    client,
    at: wsRow && { host: wsRow.host.name, ws: wsRow.ws.id },
    on: shownWs && !wsRow.ws.archivedAt, // archive drops the worktree: nothing to diff
    branch: liveBranch,
    chat: cur && { id: cur.session.id, k: cur.key },
    tick: tick + seen,
    bases: diffBases(thePr, thePrStack),
    confirm,
    canRevert: wsRow?.ws.mode === 'worktree',
    pr: thePr,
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
