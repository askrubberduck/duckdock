import { wsFeedOff } from '../client/board.ts'
import { findBrowsers } from '../client/browser.ts'
import { renameChat, renameValue } from '../client/ducks.ts'
import { readDock, readLabs } from '../client/prefs.ts'
import { dockHub, loadTickets, notify, wsLabel } from '../client/store.ts'
import { type Client } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { type Tickets, keyOf as ticketKey } from '../tickets.ts'
import { type ArtView } from './hooks/use-art-view.ts'
import { type Away } from './hooks/use-away.ts'
import { type Board } from './hooks/use-board.ts'
import { type Changes } from './hooks/use-changes.ts'
import { type Devices } from './hooks/use-devices.ts'
import { type ChatForm } from './hooks/use-form.tsx'
import { type Nav } from './hooks/use-nav.ts'
import { type Scripts } from './hooks/use-scripts.ts'
import { type TicketOps } from './hooks/use-tickets.ts'
import { type WsOps } from './hooks/use-ws-ops.ts'
import { run, connectedHosts } from './nav.ts'

type WsActsModel = Pick<Nav, 'alsoOf' | 'at' | 'cur' | 'focusRef' | 'setPop'>
  & Pick<ChatForm, 'openForm'>
  & Pick<
    Changes,
    'baseStep' | 'file' | 'filePathRef' | 'files' | 'order' | 'setAsTree' | 'setDiffTick' | 'toggleFold' | 'turnStep'
  >
  & Pick<Away, 'suspended'>
  & Pick<ArtView, 'commentArt' | 'openArts'>
  & Pick<Board, 'openBoard'>
  & Pick<Devices, 'refreshDevices'>
  & Pick<TicketOps, 'showTicket'>
  & Pick<WsOps, 'gitOp' | 'moveWs' | 'openChecks' | 'removeWs' | 'restartHostd' | 'restoreWs' | 'stackStep'>
  & Pick<Scripts, 'script'> & { call: Client['call']; client: Client; tickets: Tickets }
// The workspaces' and projects' bindings: new, add, the editor, trust, tickets, remove, archive, move, git, the
// PR stack, rename; the changes' and scripts' own; the board, factory, labs, devices and archive popups.
export function wsActs(m: WsActsModel) {
  const {
    alsoOf,
    at,
    baseStep,
    call,
    client,
    cur,
    file,
    filePathRef,
    files,
    focusRef,
    gitOp,
    moveWs,
    openBoard,
    commentArt,
    openArts,
    openChecks,
    openForm,
    order,
    refreshDevices,
    removeWs,
    restartHostd,
    restoreWs,
    script,
    setAsTree,
    setDiffTick,
    setPop,
    showTicket,
    stackStep,
    suspended,
    tickets,
    toggleFold,
    turnStep,
  } = m
  const w = at?.w
  // A new chat in a project of the chats layout (the app's newChatIn): a git one's Where (items/new-chat.ts); outside
  // git, the new-chat form in the project's folder at once (startChat makes its workspace if it has none).
  const chatIn = () => {
    if (!at?.h.connected) return false
    const host = at.h.name,
      project = at.p.id
    if (at.p.git)
      return setPop({
        k: 'menu',
        kind: 'newChat',
        q: '',
        idx: 0,
        host,
        project,
        title: t('newChat.title', { name: at.p.name }),
      })
    openForm('new', undefined, undefined, { host, project, at: { k: 'folder' }, label: t('newChat.folder') })
  }
  const ACT: Record<string, (id?: string) => unknown> = {
    // A new workspace: its popup (items/new-ws.ts), as the app's dialog; the workspace made, the new-chat form on it
    // (use-new-ws.ts), filled in as the form fills itself; esc or its "no chat" row leave it without a chat. The chats
    // layout: a new chat (chatIn).
    newWs: () => {
      if (!at) return false
      if (at.p.layout === 'chats') return chatIn()
      setPop({ k: 'menu', kind: 'newWs', q: '', idx: 0, host: at.h.name, project: at.p.id, src: 'new' })
    },
    // v: the row's project switches its layout, this copy's own setting (settings.setLocal), as the app's Layout menu.
    layout: () => {
      if (!at?.h.connected) return false
      const layout = at.p.layout === 'chats' ? 'workspaces' : 'chats'
      void run(call(at.h.name, 'settings.setLocal', { project: at.p.id, patch: { layout } }))
    },
    addProject: () => {
      const hosts = connectedHosts()
      const host = at && hosts.includes(at.h.name) ? at.h.name : hosts[0]
      if (!host) return false
      setPop({ k: 'menu', kind: 'add', q: '~/', idx: 0, host })
    },
    // $VISUAL (else $EDITOR, vi) on the host, in the workspace or project dir; from changes, on the file.
    editor: () => {
      if (!at || (focusRef.current === 'changes' && !file)) return false
      const host = at.h.name,
        dir = w?.dir ?? at.p.path,
        f = focusRef.current === 'changes' ? file!.path : '.'
      void run(
        suspended(() =>
          client.interactive(host, ['sh', '-lc', 'cd "$1" && exec ${VISUAL:-${EDITOR:-vi}} "$2"', 'sh', dir, f]),
        ).then(() => setDiffTick((n) => n + 1)),
      )
    },
    arts: () => openArts(), // the workspace's artifacts (use-art-view.ts)
    artComment: () => commentArt(), // the open artifact's (use-art-view.ts)
    factory: () => setPop({ k: 'menu', kind: 'factory', q: '', idx: 0 }),
    board: () => (at && readLabs().includes('board') ? openBoard(at.h.name, at.p.id) : false),
    labs: () => setPop({ k: 'menu', kind: 'labs', q: '', idx: 1 }),
    accounts: () => setPop({ k: 'menu', kind: 'accounts', q: '', idx: 0 }),
    devices: () => {
      void refreshDevices()
      setPop({ k: 'menu', kind: 'devices', q: '', idx: 0 })
    },
    groups: () => setPop({ k: 'menu', kind: 'groups', q: '', idx: 0, title: t('settings.page.groups') }),
    kits: () => setPop({ k: 'menu', kind: 'kits', q: '', idx: 0, title: t('settings.page.kits') }),
    env: () => setPop({ k: 'menu', kind: 'env', q: '', idx: 0, title: t('settings.page.env') }),
    prefs: () => setPop({ k: 'menu', kind: 'prefs', q: '', idx: 0, browsers: findBrowsers() }),
    statusline: () => setPop({ k: 'menu', kind: 'statusline', q: '', idx: 0, title: t('statusline.title') }),
    permissions: () => setPop({ k: 'menu', kind: 'permissions', q: '', idx: 0, title: t('settings.page.permissions') }),
    subchats: () => setPop({ k: 'menu', kind: 'subchats', q: '', idx: 0, title: t('settings.page.subchats') }),
    archive: () =>
      setPop({
        k: 'menu',
        kind: 'archive',
        q: '',
        idx: 0,
        title: t('tui.archive.title', {
          where:
            readDock()?.archive?.to === 'hub' ? t('archive.toHub', { host: dockHub() ?? '—' }) : t('archive.toMac'),
        }),
      }),
    trust: () => {
      if (!at) return false
      setPop({ k: 'menu', kind: 'trust', q: '', idx: 0, host: at.h.name, project: at.p.id })
    },
    ticketWs: () => {
      if (!at?.p.git) return false
      setPop({ k: 'menu', kind: 'tickets', q: '', idx: 0, host: at.h.name, project: at.p.id })
      void loadTickets((o) => tickets.list(o), at.p.approvedOrigin ?? '')
    },
    ticketView: () => {
      const k = at?.w && ticketKey(at.w.branch)
      if (!k) return at?.w ? void notify(t('ticket.none')) : false
      void run(showTicket(k, at!.p.approvedOrigin ?? undefined, undefined, { host: at!.h.name, project: at!.p.id }))
    },
    // F: the row's chat, else its workspace, out of the feed or back (as the app's menus); a wider level's off is said.
    feed: () => {
      if (!at?.h.connected || !readLabs().includes('board')) return false
      const chat = at.s && !at.s.archivedAt ? at.s : undefined
      if (!chat && (!w || w.archivedAt)) return false
      const off = chat ? chat.feedOff : wsFeedOff(at.h, w!),
        own = chat ? 'chat' : 'workspace'
      if (off && off !== own) return void notify(t('menu.feedOffBy', { why: t(`board.off.${off}`) }))
      void run(
        chat
          ? call(at.h.name, 'board.off', { session: chat.id, off: !off })
          : call(at.h.name, 'board.workspaceOff', { id: w!.id, off: !off }),
      )
    },
    removeWs,
    restoreWs,
    restartHostd,
    moveWs,
    gitFetch: () => gitOp('fetch'),
    gitPull: () => gitOp('pull'),
    gitPush: () => gitOp('push'),
    stackDown: () => stackStep(-1),
    stackUp: () => stackStep(1),
    newChat: () => (at?.p.layout === 'chats' ? chatIn() : openForm('new')),
    import: () => openForm('import'),
    rename: () => {
      // a chat's row (the chats layout) renames its chat, as the chat view does
      if (!at?.s && (focusRef.current === 'ws' || alsoOf(focusRef.current) === 'ws')) {
        if (!at) return false
        if (!w) {
          const host = at.h.name,
            id = at.p.id // a project row: its display name on this host
          return setPop({
            k: 'rename',
            text: t('tui.renameProject', { name: at.p.path }),
            q: at.p.name,
            save: (name) => call(host, 'project.rename', { id, name }),
          })
        }
        const host = at.h.name,
          id = w.id
        setPop({
          k: 'rename',
          text: t('tui.renameWs', { name: w.mode === 'worktree' ? (w.branch ?? w.name) : w.name }),
          q: wsLabel(w),
          save: (label) => call(host, 'workspace.rename', { id, label }),
        })
      } else {
        if (!cur) return false
        const host = cur.host.name,
          s = cur.session
        setPop({
          k: 'rename',
          text: t('tui.renameChat', { id: s.id }),
          q: renameValue(s),
          save: (v) => renameChat(call, host, s, v),
        })
      }
    },
    fold: () =>
      ((f) => (f ? toggleFold(f.path) : false))(
        files?.find((x) => x.path === filePathRef.current) ?? files?.[order[0]!],
      ),
    tree: () => setAsTree((x) => !x),
    turnPrev: () => turnStep(-1),
    turnNext: () => turnStep(1),
    base: () => baseStep(),
    checks: () => openChecks(),
    toggle: () => script(false),
    restart: () => script(true),
  }
  return { ACT }
}
export type WsActs = ReturnType<typeof wsActs>
