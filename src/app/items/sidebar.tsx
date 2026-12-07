/** @jsxImportSource react */
// The sidebar's menus: a project's, a project group's, a workspace's, a user group's, and the pin, group and move
// items they share.
import type { Dispatch, SetStateAction } from 'react'

import { wsFeedOff } from '../../client/board.ts'
import { portUrl } from '../../client/ports.ts'
import { forgeName } from '../../client/prs.ts'
import {
  type ArchivedRow,
  type chatRows,
  everywhere,
  placeOf,
  type Group,
  type UserGroup,
} from '../../client/sidebar.ts'
import { key, rows, state, removeWsText, run, tilde } from '../../client/store.ts'
import type { HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import {
  type FeedOff,
  LAYOUTS,
  type Project,
  type ProjectLayout,
  type PullRequest,
  type Session,
  type Workspace,
  type WorkspacePort,
} from '../../protocol.ts'
import type { ChatActs } from '../acts/chat.ts'
import type { LinkActs } from '../acts/links.ts'
import type { WorkspaceActs } from '../acts/workspace.ts'
import { useDock } from '../dock.tsx'
import { kbd } from '../keys.ts'
import type { ShowChanges } from '../main.tsx'
import { links } from '../markdown.tsx'
import { terminals } from '../models.tsx'
import type { Overlay } from '../overlay.ts'
import { prefs } from '../prefs.ts'
import { shelf } from '../shared.ts'
import { copy, isRemote } from '../tauri.ts'
import type { MenuItems } from '../ui/menu.tsx'
import { EDITORS, type FileMenus } from './files.tsx'
import { canAddWs } from './palette.tsx'

// The copies that may get a new workspace.
export const addable = (g: Group) => g.on.filter(({ h, p }) => h.connected && canAddWs(h, p))
// Where a new chat may start (the chats layout): any connected copy.
export const chatable = (g: Group) => g.on.filter(({ h }) => h.connected)

// What sidebarMenus reads from App.
export type SidebarMenuDeps = {
  setOverlay: Dispatch<SetStateAction<Overlay | null>>
  openEditor: LinkActs['openEditor']
  projectSettings: (host: string, p: Project) => void
  newWsIn: WorkspaceActs['newWsIn']
  removeProject: WorkspaceActs['removeProject']
  setRenaming: Dispatch<SetStateAction<string | null>>
  addTo: WorkspaceActs['addTo']
  putWs: WorkspaceActs['putWs']
  newGroup: WorkspaceActs['newGroup']
  ungroup: WorkspaceActs['ungroup']
  editGroup: WorkspaceActs['editGroup']
  deleteGroup: WorkspaceActs['deleteGroup']
  archiveWs: WorkspaceActs['archiveWs']
  restoreWs: WorkspaceActs['restoreWs']
  dock: Pick<ReturnType<typeof useDock>, 'add'>
  setCompose: Dispatch<SetStateAction<boolean>>
  pickWs: WorkspaceActs['pickWs']
  showChanges: ShowChanges
  review: ChatActs['review']
  editorItems: FileMenus['editorItems']
  wsViewOpen: LinkActs['wsViewOpen']
  viewsOf: (h: HostState, projectId: string) => string[]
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
  portsOf: (host: string, ws: Workspace['id']) => WorkspacePort[] // scope.ts peekPorts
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
  // Its listening ports to open: one an item, more a group; none listening, its own port (DUCKDOCK_PORT) as before.
  const portItems = (h: HostState, w: Workspace): MenuItems => {
    const ps = deps.portsOf(h.name, w.id)
    const open = (p: WorkspacePort) => () => links.host(portUrl(p), h.name)
    if (ps.length > 1)
      return [{ label: t('menu.openPorts'), sub: ps.map((p) => ({ label: `:${p.port}`, hint: p.name, act: open(p) })) }]
    if (ps[0]) return [{ label: t('menu.openListening', { port: ps[0].port }), hint: ps[0].name, act: open(ps[0]) }]
    return w.port === undefined
      ? []
      : [
          {
            label: t('menu.openPort', { port: w.port }),
            title: t('bar.portTip', { port: w.port }),
            act: () => links.host(`http://localhost:${w.port}`, h.name),
          },
        ]
  }
  // A project row's (one copy: groups() gives a second clone on one host its own row).
  const groupMenu = (g: Group): MenuItems => {
    const { h, p } = g.on[0]!
    const on = everywhere(state.hosts, g).on,
      missing = state.hosts.filter((x) => x.connected && !on.some((y) => y.h.name === x.name))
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
      { label: t('menu.projectSettings'), act: () => deps.projectSettings(h.name, p) },
      null,
      { label: t('side.removeProject'), danger: true, act: () => deps.removeProject(h, p) },
    ]
  }
  const shelfItems = (k: string): MenuItems => {
    const at = placeOf(shelf(), k),
      g = shelf().groups.find((x) => x.id === at)
    return [
      {
        label: t(at === 'pin' ? 'menu.unpin' : 'menu.pin'),
        kbd: kbd('P'),
        act: () => deps.putWs(k, at === 'pin' ? null : 'pin'),
      },
      {
        label: t('menu.addToGroup'),
        sub: [
          ...shelf().groups.map((g) => ({
            label: g.name,
            checked: g.id === at,
            glyph: <span className={`tag t-${g.color}`} />,
            act: () => deps.putWs(k, g.id),
          })),
          null,
          { label: t('menu.newGroup'), act: () => deps.newGroup(k) },
        ],
      },
      ...(g ? [{ label: t('menu.removeFromGroup'), act: () => deps.ungroup(k, g) }] : []),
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
  // Pin and group, move, archive or restore.
  const placeItems = (h: HostState, w: Workspace): MenuItems => {
    const to = state.hosts.filter((x) => x.connected && x.name !== h.name)
    return [
      ...(w.archivedAt ? [] : shelfItems(key(h.name, w.id))),
      ...(w.mode === 'worktree' && !w.archivedAt && to.length
        ? [
            {
              label: t('move.menu'),
              disabled: !h.connected,
              sub: to.map((x) => ({
                label: x.name,
                act: () => deps.setOverlay({ k: 'move', host: h.name, ws: w, to: x.name }),
              })),
            },
          ]
        : []),
      ...(w.mode !== 'worktree'
        ? []
        : w.archivedAt
          ? [{ label: t('side.restore'), disabled: !h.connected, act: () => deps.restoreWs(h, w) }]
          : [{ label: t('cmd.archive'), kbd: kbd('A'), disabled: !h.connected, act: () => deps.archiveWs(h, w) }]),
    ]
  }
  const wsMenu = (h: HostState, w: HostState['workspaces'][number]): MenuItems => {
    const ss = rows().filter((r) => r.host.name === h.name && r.session.workspace.id === w.id)
    // the sidebar row's and the header's (by the crumb): one list, frequent first, Remove last
    return [
      {
        label: t('cmd.newChat'),
        kbd: kbd('n'),
        disabled: !h.connected,
        act: () => (deps.pickWs(h.name, w.id), deps.setCompose(true)),
      },
      ...(terminals()
        ? [
            {
              label: t('cmd.shell'),
              kbd: kbd('t'),
              disabled: !h.connected,
              act: () => (deps.pickWs(h.name, w.id), deps.dock.add({ host: h.name, id: w.id, dir: w.dir })),
            },
          ]
        : []),
      // a paired device: no editor or port on the Mac
      ...(isRemote
        ? []
        : [
            {
              label: t('bar.openIn', { editor: EDITORS[prefs().editor]() }),
              kbd: kbd('e'),
              act: () => deps.openEditor(h.name, w.dir),
            },
            { label: t('menu.openWith'), sub: deps.editorItems(h.name, w.dir).slice(0, 3) },
          ]),
      ...(isRemote ? [] : portItems(h, w)),
      // a view (ViewSettings): built first unless ready, then opened from the host
      ...deps.viewsOf(h, w.projectId).map((name) => ({
        label: t('menu.view', { name }),
        title: t('view.openTip', { name }),
        disabled: !h.connected,
        act: () => deps.wsViewOpen(h.name, w, name),
      })),
      {
        label: t('menu.showChanges'),
        act: () => (deps.pickWs(h.name, w.id), deps.showChanges(undefined, undefined, { host: h.name, ws: w.id })),
      },
      {
        label: t('review.action'),
        title: t('review.tip'),
        disabled: !h.connected || !ss.some((r) => !r.session.reviewOf),
        act: () => deps.review(h.name, w.id),
      },
      null,
      {
        label: t('menu.rename'),
        kbd: 'F2',
        disabled: !h.connected,
        act: () => deps.setRenaming(`w${key(h.name, w.id)}`),
      },
      { label: t('menu.copyPath'), hint: tilde(h.name, w.dir), act: () => copy(w.dir) },
      ...(w.branch ? [{ label: t('menu.copyBranch'), hint: w.branch, act: () => copy(w.branch!) }] : []),
      null,
      ...(w.archivedAt
        ? []
        : [feedItem(h, wsFeedOff(h, w), 'workspace', (off) => void run(deps.setFeed(h.name, { id: w.id }, off)))]),
      ...placeItems(h, w),
      null,
      {
        label: t('side.removeWs'),
        danger: true,
        act: () =>
          deps.setOverlay({
            k: 'confirm',
            text: removeWsText(w, ss.length),
            act: () => deps.removeWs(h, w),
          }),
      },
    ]
  }
  // A chat row's: pin, rename and archive the chat, then, for a chat outside the project's folder, its workspace's
  // branch, PR and archive.
  const chatRowMenu = ({ h, w, s, key: k, folder }: ChatRow): MenuItems => {
    const pr = folder ? undefined : deps.prFor(h.name, w)
    return [
      { label: t(deps.pinnedChat(k) ? 'menu.unpin' : 'menu.pin'), act: () => deps.pinChat(k) },
      { label: t('menu.rename'), disabled: !h.connected, act: () => deps.setRenaming(`c${k}`) },
      feedItem(h, s.feedOff, 'chat', (off) => void run(deps.setFeed(h.name, { session: s.id }, off))),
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
            ...(w.mode === 'worktree' && !w.archivedAt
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
