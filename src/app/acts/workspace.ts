// App's workspace and project acts: picking a workspace, chat, host or project; creating, switching, archiving,
// restoring and removing workspaces; adding and removing projects; the sidebar's groups.
import type { Dispatch, SetStateAction } from 'react'

import { tabbed } from '../../client/children.ts'
import { unlessBusy } from '../../client/force.ts'
import type { Op } from '../../client/journal.ts'
import { reopen } from '../../client/last.ts'
import { lastChatOf } from '../../client/layout-domain.ts'
import { notify, run } from '../../client/notices.ts'
import { switchPr as switchPrFlow } from '../../client/prs.ts'
import { labOn, scope } from '../../client/scope.ts'
import { addToHost, landing, placeOf, wsOrder, type Group, type UserGroup, type Place } from '../../client/sidebar.ts'
import {
  chatMark,
  folderWs,
  key,
  rows,
  select,
  state,
  wsLabel,
  removeProjectText,
  type WsParams,
} from '../../client/store.ts'
import { reposIn, rowWs } from '../../client/task-folder.ts'
import type { HostState } from '../../client/types.ts'
import { parent } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { type Project, type ProjectId, type PullRequest, type Session, type Workspace } from '../../protocol.ts'
import type { Ticket } from '../../tickets-shared.ts'
import type { WsClient } from '../app-types.ts'
import type { Confirm } from '../changes.tsx'
import type { ChatState } from '../hooks/use-chat.ts'
import type { WorkspaceState } from '../hooks/use-workspace.ts'
import { addable, chatable } from '../items/sidebar.tsx'
import { undoable } from '../notices.ts'
import { isPage, type LeaveScreen, type SetDialog, type SetScreen } from '../overlay.ts'
import { prefs, setPrefs } from '../prefs.ts'
import { shelf, shelfOp } from '../shared.ts'

// What workspaceActs reads from App.
export type WorkspaceDeps = Pick<WorkspaceState, 'wsRow'>
  & Pick<ChatState, 'toChat' | 'resetComposer'> & {
    setWsSel: Dispatch<SetStateAction<string | null>>
    setProjSel: Dispatch<SetStateAction<string | null>>
    picked: () => void
    setScreen: SetScreen
    leaveScreen: LeaveScreen
    setDialog: SetDialog
    setTick: Dispatch<SetStateAction<number>>
    call: WsClient['call']
    flashWs: (k: string) => void
    client: WsClient
    addProject: (host?: string, q?: string) => void
    setRenaming: Dispatch<SetStateAction<string | null>>
    setCompose: Dispatch<SetStateAction<boolean>>
    setPreset: (t: Ticket | null) => void
    setRepo: Dispatch<SetStateAction<string | null>> // the task's repository the panel shows
  }

type NavEntry = { host: string; wsId: string; sessionId?: string }
type NavHistory = { stack: NavEntry[]; at: number; jumping: boolean }
const navByClient = new WeakMap<WsClient, NavHistory>()
const navOf = (c: WsClient): NavHistory => {
  let h = navByClient.get(c)
  if (!h) navByClient.set(c, (h = { stack: [], at: -1, jumping: false }))
  return h
}

export function workspaceActs(deps: WorkspaceDeps) {
  const nav = navOf(deps.client)
  const pushNav = (e: NavEntry) => {
    if (nav.jumping) return
    const cur = nav.stack[nav.at]
    if (cur && cur.host === e.host && cur.wsId === e.wsId && cur.sessionId === e.sessionId) return
    nav.stack.splice(nav.at + 1)
    nav.stack.push(e)
    if (nav.stack.length > 50) nav.stack.shift()
    nav.at = nav.stack.length - 1
  }
  const hostOf = (host: string) => state.hosts.find((h) => h.name === host)
  // A task's worktree (a branch or a PR that it holds) opens its task, on that repository.
  function pickWs(host: string, id: string) {
    const wsId = rowWs(hostOf(host), id)
    if (wsId !== id) deps.setRepo(key(host, id))
    const k = key(host, wsId)
    pushNav({ host, wsId })
    leaveWork()
    deps.picked()
    deps.setWsSel(k)
    deps.setProjSel(null)
    deps.resetComposer()
    setPrefs({ recent: [k, ...prefs().recent.filter((x) => x !== k)].slice(0, 5) })
    // its chats with tabs (children.ts tabbed): a reviewer's reply never reopens over the human's chat; a pinned one does
    const here = rows().filter(
      (r) =>
        r.host.name === host
        && r.session.workspace.id === wsId
        && tabbed(r.session, false, shelf().chatPins.includes(r.key)),
    )
    const open = reopen(
      here.map((r) => r.key),
      lastChatOf(scope.read('layouts').by[k]), // the chat focused last there
      (x) => {
        const r = here.find((y) => y.key === x)!
        return chatMark(r.host.name, r.session)
      },
    )
    if (open) select(open)
    deps.toChat()
  }
  function pickChat(host: string, s: Session) {
    pushNav({ host, wsId: s.workspace.id, sessionId: s.id })
    // a bot's conversation is a page of its own
    if (s.talk && s.helper && !s.archivedAt && labOn('bots'))
      return (deps.picked(), deps.setScreen({ k: 'bot', host, id: s.helper }))
    leaveWork()
    deps.picked()
    deps.setWsSel(key(host, s.workspace.id))
    deps.setProjSel(null)
    deps.resetComposer()
    select(key(host, s.id))
    deps.toChat()
  }
  // The switcher (sidebar.ts landing); nothing to open there: its empty state.
  function switchHost(h: HostState) {
    const to = landing(h, prefs().lastWs[h.name])
    if (to.chat) return pickChat(h.name, to.chat)
    if (to.ws) return pickWs(h.name, to.ws)
    setPrefs({ host: h.name })
    deps.setWsSel('') // not the selected chat's workspace: the empty state
    deps.setProjSel(null)
    deps.resetComposer()
    leaveWork()
  }
  const switchPr = (h: HostState, w: Workspace, pr: PullRequest) =>
    switchPrFlow(
      {
        call: deps.call,
        notify,
        pickWs: (id) => pickWs(h.name, id),
        ask: (c) => deps.setDialog({ k: 'confirm', ...c }),
        newWs: (project, pr) =>
          deps.call(h.name, 'workspace.create', { project, mode: 'worktree', pr }).then((n) => {
            deps.flashWs(key(h.name, n.id))
            return n
          }),
        refresh: (why) => why === 'switched' && deps.setTick((n) => n + 1),
      },
      h,
      w,
      pr,
    )
  async function createWs(host: string, p: Pick<Project, 'id'>, v: WsParams) {
    const w = await deps.call(host, 'workspace.create', { project: p.id, ...v })
    if (w.existing) notify(t('pr.existing', { branch: w.branch ?? '', name: wsLabel(w) }))
    pickWs(host, w.id)
    deps.flashWs(key(host, w.id))
    return w
  }
  // ask: takes the question instead (Work's: the busy ones asked once, together).
  const orForce = (
    go: (force: boolean) => Promise<unknown>,
    text: string,
    label: string,
    ask: Confirm = (text, label, act) => deps.setDialog({ k: 'confirm', text, label, act }),
  ) => unlessBusy(go, (yes) => ask(text, label, yes))
  // At once, Undo in its toast restores it (the branch and chats are kept); a busy one still asks.
  const archiveWs = (h: HostState, w: Workspace, ask?: Confirm) =>
    run(
      orForce(
        (force) =>
          deps
            .call(h.name, 'workspace.archive', { id: w.id, ...(force && { force }) })
            .then(() => undoable(t('toast.archived', { name: wsLabel(w) }), () => restoreWs(h, w))),
        t('confirm.archiveBusy', { name: wsLabel(w) }),
        t('confirm.archiveForce'),
        ask,
      ),
    )
  const restoreWs = (h: HostState, w: Workspace) =>
    run(
      deps
        .call(h.name, 'workspace.restore', { id: w.id })
        .then(() => (notify(t('toast.restored', { name: wsLabel(w) }), 'ok'), pickWs(h.name, w.id))),
    )
  const addProjectAt = async (host: string, path: string) =>
    openProject(host, await deps.call(host, 'project.add', { path }))
  // A project just added, cloned or found: its parent goes to the folder picker's recent dirs, then it opens.
  async function openProject(host: string, p: Project) {
    const dirs = prefs().recentDirs
    setPrefs({
      recentDirs: {
        ...dirs,
        [host]: [parent(p.path), ...(dirs[host] ?? []).filter((x) => x !== parent(p.path))].slice(0, 5),
      },
    })
    // Nothing is created here: an existing workspace opens, else the project's empty state offers one.
    const ws = (await deps.call(host, 'workspace.list', { project: p.id }))[0]
    deps.setScreen(null)
    if (ws) pickWs(host, ws.id)
    else pickProject(host, p.id)
  }
  function pickProject(host: string, id: string) {
    leaveWork()
    deps.picked()
    setPrefs({ host })
    deps.setProjSel(key(host, id))
    deps.resetComposer()
    deps.toChat()
  }
  // New workspace: the project's screen (new-place.tsx), where its first chat runs and the message. ticket: Start
  // work's, its list open on it.
  const newWsIn = (host: string, p: Project, ticket?: Ticket) => {
    pickProject(host, p.id)
    if (ticket) deps.setPreset(ticket)
  }
  // New chat in a project of the chats layout: a git one's New workspace screen, a folder's with repositories (a new
  // task) too; else the composer at once in
  // the project's folder workspace (made if it has none). open: the form is there, cleared.
  const newChatIn = (host: string, p: Project, open?: () => void) => {
    if (p.git || reposIn(hostOf(host), p).length) return (newWsIn(host, p), open?.())
    return run(folderWs(deps.call, host, p.id).then((w) => (pickWs(host, w.id), deps.setCompose(true), open?.())))
  }
  const removeProject = (h: HostState, p: Project) => {
    const wss = h.workspaces.filter((w) => w.projectId === p.id)
    deps.setDialog({
      k: 'confirm',
      text: removeProjectText(p.name, wss.length),
      act: () => deps.call(h.name, 'project.remove', { id: p.id, force: true }),
    })
  }
  // A sidebar row's new workspace (where one may be added) or new chat (a connected copy): on its one copy.
  const inGroup = (go: (host: string, p: Project) => unknown, ok: typeof addable) => (g: Group) => {
    const x = ok(g)[0]
    if (x) void go(x.h.name, x.p)
  }
  const newWs = inGroup(newWsIn, addable),
    newChat = inGroup(newChatIn, chatable)
  // Not set up there: a clone of the origin (the new project joins this one), else a folder picked on that host.
  const addTo = (g: Group, host: string) => {
    const p = addToHost(deps.call, g, host)
    if (!p) return deps.addProject(host, '~/')
    notify(t('side.cloning', { name: g.name, host }))
    void run(p.then((x) => notify(t('side.cloned', { name: x.name, host }), 'ok')))
  }
  // A dirty tree is saved to a checkpoint either way.
  const removeWs = (h: HostState, w: Workspace) =>
    orForce(
      (force) => deps.call(h.name, 'workspace.remove', { id: w.id, ...(force && { force }) }),
      t('confirm.removeWsBusy', { name: wsLabel(w) }),
      t('confirm.removeWsForce'),
    )
  const newGroup = (k?: string) => {
    const gs = shelf().groups,
      id = `g${Date.now().toString(36)}`
    shelfOp({ t: 'group.create', id, name: t('side.groupName'), color: (gs.length % 6) + 1 })
    if (k) putWs(k, id)
    deps.setRenaming(`g${id}`)
  }
  // Out of its group at once; Undo puts it back where it was in it.
  const ungroup = (k: string, g: UserGroup) => {
    const i = g.members.indexOf(k)
    putWs(k, null)
    // The group deleted since: it comes back holding this one; undoing that delete adds the rest.
    undoable(t('toast.ungrouped', { name: g.name }), () =>
      shelfOp(
        { t: 'group.create', id: g.id, name: g.name, color: g.color, collapsed: g.collapsed },
        { t: 'place', key: k, where: g.id, at: i },
      ),
    )
  }
  // At once; Undo brings it back as it was: its place in the list, name, colour and members in order.
  const deleteGroup = (g: UserGroup) => {
    const at = shelf().groups.findIndex((x) => x.id === g.id)
    shelfOp({ t: 'group.delete', id: g.id })
    undoable(t('toast.groupDeleted', { name: g.name }), () =>
      shelfOp(
        { t: 'group.create', id: g.id, name: g.name, color: g.color, collapsed: g.collapsed, at },
        ...g.members.map((key, j): Op => ({ t: 'place', key, where: g.id, at: j })),
      ),
    )
  }
  // A pick (the sidebar's, an item's chat) leaves the Work board or the usage report.
  const leaveWork = () => deps.leaveScreen(isPage)
  // Groups and pins (sidebar.ts): read at act time, a menu may outlive a change.
  // at: its index among the place's other members (all hosts'), from a drop on a row; absent: the end.
  const putWs = (k: string, to: Place, at?: number) => (
    shelfOp({ t: 'place', key: k, where: to, ...(at !== undefined && { at }) }),
    deps.flashWs(k)
  )
  // Project k before or after project to in the sidebar's list (gs). Each host keeps the order of its projects
  // (project.order); another host's projects keep theirs.
  const orderProject = (gs: Group[], k: string, to: string, after: boolean) => {
    const ks = gs.map((g) => g.key).filter((x) => x !== k)
    ks.splice(ks.indexOf(to) + (after ? 1 : 0), 0, k)
    const on = ks.flatMap((x) => gs.find((g) => g.key === x)!.on).filter((x) => x.h.connected)
    for (const host of new Set(on.map((x) => x.h.name)))
      void run(deps.call(host, 'project.order', { ids: on.filter((x) => x.h.name === host).map((x) => x.p.id) }))
  }
  // Workspace d before or after k, a workspace of h's project. In a pin or group it takes that place among all the
  // place's members (every host's); in a project, among the host's workspaces of that project (workspace.order).
  const orderWs = (h: HostState, project: ProjectId, d: string, k: string, after: boolean) => {
    const s = shelf(),
      to = placeOf(s, k)
    if (to !== null) {
      const ms = (to === 'pin' ? s.pins : s.groups.find((g) => g.id === to)!.members).filter((m) => m !== d)
      return putWs(d, to, ms.indexOf(k) + (after ? 1 : 0))
    }
    const mine = h.workspaces.filter((w) => w.projectId === project).sort(wsOrder),
      dw = mine.find((w) => key(h.name, w.id) === d)
    if (placeOf(s, d) !== null) putWs(d, null)
    if (!dw) return // another host's or project's: back to its own project only
    const ids = mine.filter((w) => w !== dw).map((w) => w.id)
    ids.splice(ids.findIndex((id) => key(h.name, id) === k) + (after ? 1 : 0), 0, dw.id)
    void run(deps.call(h.name, 'workspace.order', { project, ids }))
  }
  const editGroup = (id: string, p: Partial<Pick<UserGroup, 'name' | 'color' | 'collapsed'>>) =>
    shelfOp({ t: 'group.edit', id, ...p })
  const goNav = (d: -1 | 1) => {
    let next = nav.at + d
    while (next >= 0 && next < nav.stack.length) {
      const e = nav.stack[next]!
      const h = hostOf(e.host)
      const w = h?.workspaces.find((x) => x.id === e.wsId && !x.archivedAt)
      const s = e.sessionId ? h?.sessions.find((x) => x.id === e.sessionId && !x.archivedAt) : undefined
      if (s || w) {
        nav.at = next
        nav.jumping = true
        try {
          if (s) pickChat(e.host, s)
          else pickWs(e.host, e.wsId)
        } finally {
          nav.jumping = false
        }
        return
      }
      next += d
    }
  }
  const navBack = () => goNav(-1)
  const navForward = () => goNav(1)
  return {
    pickWs,
    pickChat,
    navBack,
    navForward,
    switchHost,
    switchPr,
    createWs,
    archiveWs,
    restoreWs,
    addProjectAt,
    openProject,
    newWsIn,
    newChatIn,
    removeProject,
    newWs,
    newChat,
    addTo,
    removeWs,
    newGroup,
    ungroup,
    deleteGroup,
    putWs,
    orderProject,
    orderWs,
    editGroup,
  }
}
export type WorkspaceActs = ReturnType<typeof workspaceActs>
