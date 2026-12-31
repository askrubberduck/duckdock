/** @jsxImportSource react */
// The sidebar's menus: a project's, a project group's, a workspace's, a user group's, and the pin, group and move
// items they share.
import type { Dispatch, SetStateAction } from 'react'

import { type Moving, movingOf } from '../../client/hosts/move-project.ts'
import { run } from '../../client/notices.ts'
import { forgeName } from '../../client/prs/prs.ts'
import {
  type ArchivedRow,
  type chatRows,
  everywhere,
  groups,
  groupWss,
  type Place,
  placeOf,
  type Group,
  type UserGroup,
} from '../../client/sidebar.ts'
import { key, rows, state, removeWsText } from '../../client/store.ts'
import type { HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import {
  type FeedOff,
  LAYOUTS,
  type Project,
  type ProjectId,
  type ProjectLayout,
  type PullRequest,
  type Session,
  type Workspace,
} from '../../protocol.ts'
import type { AwayActs } from '../acts/away.ts'
import type { ChatActs } from '../acts/chat.ts'
import type { LinkActs } from '../acts/links.ts'
import type { WorkspaceActs } from '../acts/workspace.ts'
import { links } from '../chat/markdown.tsx'
import { kbd } from '../keys.ts'
import type { SetDialog } from '../overlay.ts'
import { screens } from '../shared-prefs.ts'
import { shelf } from '../shared.ts'
import { copy, isRemote } from '../tauri.ts'
import type { MenuItems } from '../ui/menu.tsx'
import type { FileMenus } from './files.tsx'
import { canAddWs } from './palette.tsx'

// The copies that may get a new workspace.
export const addable = (g: Group) => g.on.filter(({ h, p }) => h.connected && canAddWs(h, p))
// Where a new chat may start (the chats layout): any connected copy.
export const chatable = (g: Group) => g.on.filter(({ h }) => h.connected)

// What sidebarMenus reads from App.
export type SidebarMenuDeps = {
  setDialog: SetDialog
  openEditor: LinkActs['openEditor']
  projectSettings: (host: string, id: ProjectId) => void
  newWsIn: WorkspaceActs['newWsIn']
  removeProject: WorkspaceActs['removeProject']
  setRenaming: Dispatch<SetStateAction<string | null>>
  addTo: WorkspaceActs['addTo']
  putWs: WorkspaceActs['putWs']
  orderProject: WorkspaceActs['orderProject']
  orderWs: WorkspaceActs['orderWs']
  newGroup: WorkspaceActs['newGroup']
  ungroup: WorkspaceActs['ungroup']
  editGroup: WorkspaceActs['editGroup']
  deleteGroup: WorkspaceActs['deleteGroup']
  archiveWs: WorkspaceActs['archiveWs']
  restoreWs: WorkspaceActs['restoreWs']
  editorItems: FileMenus['editorItems']
  showScreen: (host: string, ws: Workspace['id']) => void
  removeWs: WorkspaceActs['removeWs']
  curHost: string
  newChatIn: WorkspaceActs['newChatIn']
  setLayout: (h: string, p: Project, layout: ProjectLayout) => Promise<unknown>
  // board.workspaceOff or board.off: a workspace's chats, or a chat, out of the feed or back
  setFeed: (h: string, at: { id: Workspace['id'] } | { session: Session['id'] }, off: boolean) => Promise<unknown>
  pinnedChat: (k: string) => boolean
  pinChat: (k: string) => void
  remove: ChatActs['remove']
  archiveChat: ChatActs['archiveChat']
  restoreChat: ChatActs['restoreChat']
  prFor: (host: string, w: Workspace) => PullRequest | undefined
  away: AwayActs
}
// A chat's row in a project of the chats layout (client/sidebar.ts chatRows).
export type ChatRow = ReturnType<typeof chatRows>[number]

export function sidebarMenus(deps: SidebarMenuDeps) {
  // The feed's toggle of a workspace or a chat; while a wider level keeps it out, a disabled line naming that level.
  const feedItem = (h: HostState, off: FeedOff | undefined, own: 'workspace' | 'chat', set: (off: boolean) => void) =>
    off && off !== own
      ? { label: t('menu.feedOffBy', { why: t(`board.off.${off}`) }), disabled: true }
      : {
          label: t(off ? `menu.feedOn.${own}` : `menu.feedOff.${own}`),
          disabled: !h.connected,
          act: () => set(!off),
        }
  // The other connected hosts a row can move to; none for one that does not move.
  const hostItems = (h: HostState, what: Moving | null) =>
    !what
      ? []
      : state.hosts
          .filter((x) => x.connected && x.name !== h.name)
          .map((x) => ({
            label: t('move.toHost', { host: x.name }),
            disabled: !h.connected,
            act: () => deps.setDialog({ k: 'move', host: h.name, what, to: x.name }),
          }))
  // Move up and Move down: k past its neighbour in the rows of its list (ks); a list of one has none.
  const stepItems = (ks: string[], k: string, on: boolean, put: (to: string, after: boolean) => void): MenuItems => {
    const i = ks.indexOf(k)
    if (i < 0 || ks.length < 2) return []
    const step = (label: string, to: string | undefined, after: boolean) => ({
      label,
      disabled: !on || to === undefined,
      act: () => to !== undefined && put(to, after),
    })
    return [step(t('menu.moveUp'), ks[i - 1], false), step(t('menu.moveDown'), ks[i + 1], true)]
  }
  // The rows beside workspace k in its place: the pins' or its group's on this host, else its project's (none in the
  // chats layout, whose rows are chats).
  const besideWs = (h: HostState, w: Workspace, at: Place) => {
    const s = shelf(),
      p = h.projects.find((x) => x.id === w.projectId)
    if (at !== null) {
      const live = new Set(h.workspaces.filter((x) => !x.archivedAt).map((x) => key(h.name, x.id)))
      return (at === 'pin' ? s.pins : s.groups.find((g) => g.id === at)!.members).filter((m) => live.has(m))
    }
    if (!p || p.layout === 'chats') return []
    return groupWss({ key: '', name: '', on: [{ h, p }] })
      .filter((x) => !x.w.archivedAt)
      .map((x) => key(h.name, x.w.id))
      .filter((k) => placeOf(s, k) === null)
  }
  // A project row's (one copy: groups() gives a second clone on one host its own row).
  const groupMenu = (g: Group): MenuItems => {
    const { h, p } = g.on[0]!
    const on = everywhere(state.hosts, g).on,
      missing = state.hosts.filter((x) => x.connected && !on.some((y) => y.h.name === x.name)),
      to = hostItems(h, movingOf({ p })),
      side = groups(state.hosts, h.name),
      steps = stepItems(
        side.map((x) => x.key),
        g.key,
        h.connected,
        (k, after) => deps.orderProject(side, g.key, k, after),
      ),
      move = [...steps, ...(steps.length && to.length ? [null] : []), ...to]
    return [
      // the chats layout: a new chat first, then a workspace for one
      ...(p.layout === 'chats'
        ? [{ label: t('cmd.newChat'), kbd: kbd('n'), disabled: !h.connected, act: () => deps.newChatIn(h.name, p) }]
        : []),
      {
        label: t('menu.newWs'),
        kbd: kbd('N'),
        disabled: !(canAddWs(h, p) && h.connected),
        act: () => deps.newWsIn(h.name, p),
      },
      null,
      ...(isRemote ? [] : [{ label: t('menu.openEditor'), act: () => deps.openEditor(h.name, p.path) }]), // the Mac's
      { label: t('menu.copyPath'), hint: p.path, act: () => copy(`${h.name}:${p.path}`) },
      // what the sidebar lists under it, this copy's own setting (settings.setLocal)
      {
        label: t('menu.layout'),
        disabled: !h.connected,
        sub: LAYOUTS.map((l) => ({
          label: t(`layout.${l}`),
          checked: p.layout === l,
          act: () => void run(deps.setLayout(h.name, p, l)),
        })),
      },
      null,
      { label: t('menu.rename'), disabled: !h.connected, act: () => deps.setRenaming(`p${g.key}`) },
      {
        label: t('side.addToHost'),
        disabled: !missing.length,
        sub: missing.map((x) => ({ label: x.name, act: () => deps.addTo(g, x.name) })),
      },
      ...(move.length ? [{ label: t('menu.move'), sub: move }] : []),
      { label: t('menu.projectSettings'), act: () => deps.projectSettings(h.name, p.id) },
      null,
      { label: t('side.removeProject'), danger: true, act: () => deps.removeProject(h, p) },
    ]
  }
  const userGroupMenu = (g: UserGroup): MenuItems => [
    { label: t('menu.rename'), act: () => deps.setRenaming(`g${g.id}`) },
    {
      label: t('menu.color'),
      sub: [1, 2, 3, 4, 5, 6].map((c) => ({
        label: `${t('menu.color')} ${c}`,
        bare: true,
        checked: g.color === c,
        glyph: <span className={`tag t-${c}`} />,
        act: () => deps.editGroup(g.id, { color: c }),
      })),
    },
    null,
    { label: t('menu.deleteGroup'), danger: true, act: () => deps.deleteGroup(g) },
  ]
  // The sidebar row's and the header's (by the crumb), as the design draws it: open, screen, rename, pin, move, archive, remove.
  // The rest has its own place: New chat (the tabs' +, ⌘N), the terminal and ports (the dock), changes (the Diff tab),
  // review and the feed (⌘K), the path and the branch (the header, Open in's Copy path).
  const wsMenu = (h: HostState, w: HostState['workspaces'][number]): MenuItems => {
    const ss = rows().filter((r) => r.host.name === h.name && r.session.workspace.id === w.id)
    const k = key(h.name, w.id),
      at = placeOf(shelf(), k),
      grp = shelf().groups.find((x) => x.id === at),
      to = hostItems(h, movingOf({ w }))
    const ticketAction = (detach: boolean) => ({
      label: t(detach ? 'ticket.detach' : w.ticket ? 'ticket.replace' : 'ticket.attach'),
      disabled: !h.connected,
      hint: w.ticket?.key,
      act: () =>
        deps.setDialog({
          k: 'workspaceTicket',
          host: h.name,
          ws: w,
          origin: h.projects.find((p) => p.id === w.projectId)?.approvedOrigin ?? undefined,
          detach,
        }),
    })
    const steps = w.archivedAt
      ? []
      : stepItems(besideWs(h, w, at), k, h.connected || at !== null, (to, after) =>
          deps.orderWs(h, w.projectId, k, to, after),
        )
    const move: MenuItems = [
      ...(steps.length ? [...steps, null] : []),
      ...(w.archivedAt
        ? []
        : [
            ...shelf().groups.map((g) => ({
              label: g.name,
              checked: g.id === at,
              glyph: <span className={`tag t-${g.color}`} />,
              act: () => deps.putWs(k, g.id),
            })),
            { label: t('menu.newGroup'), act: () => deps.newGroup(k) },
            ...(grp ? [{ label: t('menu.removeFromGroup'), act: () => deps.ungroup(k, grp) }] : []),
          ]),
      ...(to.length ? [null, ...to] : []),
    ]
    return [
      // a paired device: no editor on the Mac
      ...(isRemote ? [] : [{ label: t('menu.openWith'), kbd: kbd('e'), sub: deps.editorItems(h.name, w.dir) }]),
      ...(screens() && !w.archivedAt
        ? [{ label: t('cmd.screen'), disabled: !h.connected, act: () => deps.showScreen(h.name, w.id) }]
        : []),
      {
        label: t('menu.rename'),
        kbd: 'F2',
        disabled: !h.connected,
        act: () => deps.setRenaming(`w${k}`),
      },
      ...(w.archivedAt
        ? []
        : [
            {
              label: t(at === 'pin' ? 'menu.unpin' : 'menu.pin'),
              kbd: kbd('P'),
              act: () => deps.putWs(k, at === 'pin' ? null : 'pin'),
            },
          ]),
      ...(!isRemote && !w.archivedAt ? [ticketAction(false), ...(w.ticket ? [ticketAction(true)] : [])] : []),
      ...(move.length ? [{ label: t('menu.move'), hint: grp?.name, sub: move }] : []),
      ...(w.archivedAt ? [] : deps.away.items(h, deps.away.ofWs(h, w))),
      ...(w.mode === 'folder'
        ? []
        : w.archivedAt
          ? [{ label: t('side.restore'), disabled: !h.connected, act: () => deps.restoreWs(h, w) }]
          : [{ label: t('cmd.archive'), kbd: kbd('A'), disabled: !h.connected, act: () => deps.archiveWs(h, w) }]),
      null,
      {
        label: t('side.removeWs'),
        danger: true,
        act: () =>
          deps.setDialog({
            k: 'confirm',
            text: removeWsText(w, ss.length),
            act: () => deps.removeWs(h, w),
          }),
      },
    ]
  }
  // A chat row's: pin, rename, move to another host and archive the chat, then, for a chat outside the project's folder,
  // its workspace's branch, PR and archive.
  const chatRowMenu = ({ h, w, s, key: k, folder }: ChatRow): MenuItems => {
    const pr = folder ? undefined : deps.prFor(h.name, w),
      to = hostItems(h, movingOf({ w, s }))
    return [
      { label: t(deps.pinnedChat(k) ? 'menu.unpin' : 'menu.pin'), act: () => deps.pinChat(k) },
      { label: t('menu.rename'), disabled: !h.connected, act: () => deps.setRenaming(`c${k}`) },
      feedItem(h, s.feedOff, 'chat', (off) => void run(deps.setFeed(h.name, { session: s.id }, off))),
      ...(to.length ? [{ label: t('menu.move'), sub: to }] : []),
      ...deps.away.items(h, deps.away.ofChat(h, s)),
      { label: t('cmd.archiveChat'), disabled: !h.connected, act: () => deps.archiveChat(h, s) },
      ...(folder
        ? []
        : [
            null,
            ...(w.branch ? [{ label: t('menu.copyBranch'), hint: w.branch, act: () => copy(w.branch!) }] : []),
            ...(pr
              ? [
                  {
                    label: t('work.menu.openPr', { n: pr.number, forge: forgeName(pr) }),
                    act: () => links.git(pr.url, h.name),
                  },
                ]
              : []),
            ...(!w.archivedAt
              ? [{ label: t('cmd.archive'), disabled: !h.connected, act: () => deps.archiveWs(h, w) }]
              : []),
          ]),
    ]
  }
  // An archived chat's row (the Archived section): restore it, or remove it for good.
  const archivedChatMenu = ({ h, s }: ArchivedRow & { s: Session }): MenuItems => [
    { label: t('side.restore'), disabled: !h.connected, act: () => deps.restoreChat(h, s) },
    null,
    {
      label: t('cmd.removeChat'),
      danger: true,
      disabled: !h.connected,
      act: () => deps.remove({ host: h, session: s, key: key(h.name, s.id) }),
    },
  ]
  return { groupMenu, userGroupMenu, wsMenu, chatRowMenu, archivedChatMenu }
}
export type SidebarMenus = ReturnType<typeof sidebarMenus>
