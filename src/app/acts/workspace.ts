// App's workspace and project acts: picking a workspace, chat, host or project; creating, switching, archiving,
// restoring and removing workspaces; adding and removing projects; the sidebar's groups.
import type { Dispatch, SetStateAction } from 'react'

import type { Op } from '../../client/journal.ts'
import { reopen } from '../../client/last.ts'
import { liveWss } from '../../client/new-ws.ts'
import { prOf } from '../../client/prs.ts'
import { addToHost, landing, type Group, type UserGroup, type Place } from '../../client/sidebar.ts'
import {
  chatMark,
  folderWs,
  key,
  notify,
  rows,
  select,
  tabbed,
  wsLabel,
  removeProjectText,
} from '../../client/store.ts'
import type { HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { isKind, type Project, type PullRequest, type Session, type Workspace } from '../../protocol.ts'
import { decomposeDraft, type Ticket } from '../../tickets-shared.ts'
import type { Confirm } from '../changes.tsx'
import type { ChatState } from '../hooks/use-chat.ts'
import type { WorkspaceState } from '../hooks/use-workspace.ts'
import { addable, chatable, hostPickItems } from '../items/sidebar.tsx'
import { parent, run, type WsParams, type Overlay, type Client } from '../modals.tsx'
import { ok, undoable } from '../notices.ts'
import { prefs, setPrefs } from '../prefs.ts'
import { shelf, shelfOp } from '../shared.ts'
import { isRemote } from '../tauri.ts'
import type { Anchor, MenuItems } from '../ui/menu.tsx'

// What workspaceActs reads from App.
export type WorkspaceDeps = Pick<WorkspaceState, 'lastChat' | 'wsRow'>
  & Pick<ChatState, 'toChat' | 'resetComposer' | 'setDraft'> & {
    setWsSel: Dispatch<SetStateAction<string | null>>
    setProjSel: Dispatch<SetStateAction<string | null>>
    setPane: Dispatch<SetStateAction<'list' | 'main' | 'side'>>
    setOverlay: Dispatch<SetStateAction<Overlay | null>>
    setTick: Dispatch<SetStateAction<number>>
    call: Client['call']
    flashWs: (k: string) => void
    client: Client
    setCtx: Dispatch<SetStateAction<{ at: Anchor; items: MenuItems } | null>>
    addProject: (host?: string, q?: string) => void
    setRenaming: Dispatch<SetStateAction<string | null>>
    setCompose: Dispatch<SetStateAction<boolean>>
  }

export function workspaceActs(deps: WorkspaceDeps) {
  function pickWs(host: string, wsId: string) {
    const k = key(host, wsId)
    leaveWork()
    deps.setPane('main')
    deps.setWsSel(k)
    deps.setProjSel(null)
    deps.resetComposer()
    setPrefs({ recent: [k, ...prefs().recent.filter((x) => x !== k)].slice(0, 5) })
    // its chats with tabs (store.ts tabbed): a reviewer's reply never reopens over the human's chat
    const here = rows().filter(
      (r) => r.host.name === host && r.session.workspace.id === wsId && tabbed(r.session, false),
    )
    const open = reopen(
      here.map((r) => r.key),
      deps.lastChat.current.get(k),
      (x) => {
        const r = here.find((y) => y.key === x)!
        return chatMark(r.host.name, r.session)
      },
    )
    if (open) select(open)
    deps.toChat()
  }
  function pickChat(host: string, s: Session) {
    leaveWork()
    deps.setPane('main')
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
  }
  // In place: a dirty tree asks first, then saves it to a checkpoint (force). A PR another workspace has opens that one.
  async function switchPr(h: HostState, w: Workspace, pr: PullRequest) {
    const other = h.workspaces.find(
      (x) => x.id !== w.id && x.projectId === w.projectId && !x.archivedAt && prOf([pr], x.branch, x.createdAt),
    )
    if (other) return pickWs(h.name, other.id)
    if (pr.state !== 'open') return notify(t('pr.mergedRow', { n: pr.number }), 'error')
    const branch = pr.crossRepo ? `pr/${pr.number}` : pr.head
    const go = (force: boolean) =>
      deps.call(h.name, 'workspace.switch', { id: w.id, pr: pr.number, ...(force && { force }) }).then((r) => {
        if (r.existing) return (notify(t('pr.existing', { branch, name: wsLabel(r) })), pickWs(h.name, r.id))
        ok(t('pr.switched', { name: wsLabel(w), branch: r.branch ?? branch }))
        deps.setTick((n) => n + 1)
      })
    const ask = () =>
      deps.setOverlay({
        k: 'confirm',
        text: t('pr.dirty', { name: wsLabel(w), n: pr.number, branch }),
        label: t('pr.switchForce'),
        act: () => go(true),
      })
    if ((await deps.call(h.name, 'workspace.status', { id: w.id })).dirty) return ask()
    // the tree changed since: hostd's refusal asks the same question
    await go(false).catch((e: Error) => (isKind(e, 'dirty') ? ask() : Promise.reject(e)))
  }
  async function createWs(host: string, p: Project, v: WsParams) {
    const w = await deps.call(host, 'workspace.create', { project: p.id, ...v })
    if (w.existing) notify(t('pr.existing', { branch: w.branch ?? '', name: wsLabel(w) }))
    pickWs(host, w.id)
    deps.flashWs(key(host, w.id))
    return w
  }
  // The ticket as a workspace's new-chat draft, unless one is typed there: never sent by itself (untrusted text). Its
  // key and title only: the agent reads it with ticket_get, the chat's task card shows it (no pasted copy).
  const fillTicket = (host: string, p: Project, w: Workspace, x: Ticket, breakdown: boolean) =>
    (breakdown
      ? deps.client.tickets
          .view(x.key, p.approvedOrigin ?? undefined)
          .catch(() => ({ ticket: x, body: '', comments: [] }))
          .then(decomposeDraft)
      : Promise.resolve(t('lane.startDraft', { key: x.key, title: x.title }))
    ).then((d) => deps.setDraft(`new:${key(host, w.id)}`, (was) => was || d))
  // hostd refuses a busy workspace (an agent turn, approval, task or shell) unless forced: go(false), then that asks
  // again (ask: an overlay's own confirm, main's would replace it).
  const unlessBusy = (
    go: (force: boolean) => Promise<unknown>,
    text: string,
    label: string,
    ask: Confirm = (text, label, act) => deps.setOverlay({ k: 'confirm', text, label, act }),
  ) =>
    go(false).catch((e: Error) => {
      if (!isKind(e, 'busy')) throw e
      ask(text, label, () => go(true))
    })
  // At once, Undo in its toast restores it (the branch and chats are kept); a busy one still asks.
  const archiveWs = (h: HostState, w: Workspace, ask?: Confirm) =>
    run(
      unlessBusy(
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
        .then(() => (ok(t('toast.restored', { name: wsLabel(w) })), pickWs(h.name, w.id))),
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
    deps.setOverlay(null)
    if (ws) pickWs(host, ws.id)
    else pickProject(host, p.id)
  }
  function pickProject(host: string, id: string) {
    leaveWork()
    deps.setPane('main')
    setPrefs({ host })
    deps.setProjSel(key(host, id))
    deps.resetComposer()
    deps.toChat()
  }
  // New workspace: its dialog (branch, ticket, PR, name). A paired device has no dialog (commands.tsx REMOTE_OFF):
  // it creates one at once.
  const newWsIn = (host: string, p: Project) =>
    isRemote ? createNow(host, p) : deps.setOverlay({ k: 'workspace', host, project: p })
  // At once: a worktree (or the folder workspace) named by its id, then the composer.
  const createNow = (host: string, p: Project) =>
    run(
      deps
        .call(host, 'workspace.create', { project: p.id, mode: p.git ? 'worktree' : 'folder' })
        .then(
          (w) => (ok(t('toast.wsCreated', { name: wsLabel(w) })), pickWs(host, w.id), deps.flashWs(key(host, w.id))),
        ),
    )
  // New chat in a project of the chats layout: a git one's dialog (where it runs, new-chat.tsx); outside git, the
  // composer at once in the project's folder workspace (made if it has none).
  // A paired device makes no workspace (serve's remote.ts): there only a folder workspace that exists.
  const newChatIn = (host: string, p: Project) => {
    if (p.git) return deps.setOverlay({ k: 'chat', host, project: p })
    const compose = (w: Workspace) => (pickWs(host, w.id), deps.setCompose(true))
    if (!isRemote) return run(folderWs(deps.call, host, p.id).then(compose))
    const w = liveWss(host, p).find((x) => x.mode === 'folder')
    return w ? compose(w) : notify(t('newChat.remoteNone'), 'error')
  }
  const removeProject = (h: HostState, p: Project) => {
    const wss = h.workspaces.filter((w) => w.projectId === p.id)
    deps.setOverlay({
      k: 'confirm',
      text: removeProjectText(p.name, wss.length),
      act: () => deps.call(h.name, 'project.remove', { id: p.id, force: true }),
    })
  }
  // The group's new workspace (on: where one may be added) or new chat (any connected copy): on its one host at once,
  // else on the host picked.
  const inGroup = (go: (host: string, p: Project) => unknown, ok: typeof addable) => (g: Group, at: Anchor) => {
    const on = ok(g),
      pick = (h: HostState, p: Project) => void go(h.name, p)
    if (on.length === 1) pick(on[0]!.h, on[0]!.p)
    else if (on.length) deps.setCtx({ at, items: hostPickItems(g, pick, deps.wsRow, on) })
  }
  const newWs = inGroup(newWsIn, addable),
    newChat = inGroup(newChatIn, chatable)
  // Not set up there: a clone of the origin (the new project joins this one), else a folder picked on that host.
  const addTo = (g: Group, host: string) => {
    const p = addToHost(deps.call, g, host)
    if (!p) return deps.addProject(host, '~/')
    notify(t('side.cloning', { name: g.name, host }))
    void run(p.then((x) => ok(t('side.cloned', { name: x.name, host }))))
  }
  // A dirty tree is saved to a checkpoint either way.
  const removeWs = (h: HostState, w: Workspace) =>
    unlessBusy(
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
  const leaveWork = () =>
    deps.setOverlay((o) =>
      o?.k === 'work' || o?.k === 'report' || o?.k === 'accounts' || o?.k === 'factory' || o?.k === 'board' ? null : o,
    )
  // Groups and pins (sidebar.ts): read at act time, a menu may outlive a change.
  const putWs = (k: string, to: Place) => (shelfOp({ t: 'place', key: k, where: to }), deps.flashWs(k))
  const editGroup = (id: string, p: Partial<Pick<UserGroup, 'name' | 'color' | 'collapsed'>>) =>
    shelfOp({ t: 'group.edit', id, ...p })
  return {
    pickWs,
    pickChat,
    switchHost,
    switchPr,
    createWs,
    fillTicket,
    archiveWs,
    restoreWs,
    addProjectAt,
    openProject,
    pickProject,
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
    editGroup,
  }
}
export type WorkspaceActs = ReturnType<typeof workspaceActs>
