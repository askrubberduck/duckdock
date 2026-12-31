import { type Put, putAway, putBack } from '../../client/away.ts'
import { wsFeedOff } from '../../client/board/board.ts'
import { renameChat, renameValue } from '../../client/ducks.ts'
import { findBrowsers } from '../../client/hosts/browser.ts'
import { defaultPlace, spots } from '../../client/new-ws.ts'
import { notify, run } from '../../client/notices.ts'
import { readDock } from '../../client/prefs.ts'
import { labOn } from '../../client/scope.ts'
import { chatsNeedYou } from '../../client/sidebar.ts'
import { connectedHosts, dockHub, key, loadTickets, state, wsLabel } from '../../client/store.ts'
import { reposIn } from '../../client/task-folder.ts'
import { ticketChoices, resolveTicket, linkOf } from '../../client/tickets/workspace-ticket.ts'
import { type Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { type Until } from '../../protocol.ts'
import { sessionTicket, sessionTracker } from '../../trackers/shared.ts'
import { type Tickets } from '../../trackers/tickets.ts'
import { type ArtView } from '../hooks/use-art-view.ts'
import { type Away } from '../hooks/use-away.ts'
import { type Board } from '../hooks/use-board.ts'
import { type Changes } from '../hooks/use-changes.ts'
import { type Devices } from '../hooks/use-devices.ts'
import { type ChatForm } from '../hooks/use-form.tsx'
import { type Nav } from '../hooks/use-nav.ts'
import { type Scripts } from '../hooks/use-scripts.ts'
import { type TicketOps } from '../hooks/use-tickets.ts'
import { type WsOps } from '../hooks/use-ws-ops.ts'
import { putOf, snoozeMenu } from '../items/away.ts'
import { about } from '../items/helpers.ts'
import { termsMenu } from '../items/terms.ts'
import { place } from '../nav.ts'

type WsActsModel = Pick<
  Nav,
  'alsoOf' | 'at' | 'cur' | 'focusRef' | 'setPop' | 'later' | 'pickChat' | 'pickWs' | 'setWsPick' | 'wsCur' | 'wsIds'
>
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
  & Pick<
    WsOps,
    | 'gitOp'
    | 'moveWs'
    | 'openChecks'
    | 'removeWs'
    | 'restartHostd'
    | 'restoreWs'
    | 'stackStep'
    | 'stackRebase'
    | 'stackSync'
  >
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
    later,
    gitOp,
    moveWs,
    openBoard,
    commentArt,
    openArts,
    openChecks,
    openForm,
    order,
    pickChat,
    pickWs,
    setWsPick,
    wsCur,
    wsIds,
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
    stackRebase,
    stackSync,
    suspended,
    tickets,
    toggleFold,
    turnStep,
  } = m
  const w = at?.w
  // The chats put away (items/away.ts putOf). The next chat that waits takes the screen; with none, the list goes to the
  // next live row, and the chat view stays.
  const onRow = () => focusRef.current === 'ws' || alsoOf(focusRef.current) === 'ws'
  const target = (away: boolean) => {
    const p = putOf(at, cur, onRow())
    return p && p.ss.every((s) => s.away) === away ? p : undefined
  }
  const put = (p: Put, until?: Until) => {
    const i = wsIds.indexOf(wsCur ?? ''),
      next = chatsNeedYou(state.hosts, p.host).find((x) => !p.ss.some((s) => s.id === x.s.id)),
      row = [...wsIds.slice(i + 1), ...wsIds.slice(0, i).reverse()].find((id) => {
        const x = place(id)
        return x?.w && !x.w.archivedAt && !x.s?.away && !x.s?.archivedAt
      }),
      was = cur?.key
    // at once, so that the shelf does not open for the row that leaves; a refusal goes back
    if (next) pickChat(key(next.h.name, next.s.id))
    else if (!onRow()) setWsPick(null)
    else if (row) pickWs(row)
    else setWsPick(wsIds.find((id) => id.startsWith('p:')) ?? null)
    return putAway(call, p, until).then(
      ({ said, undo }) => notify(said, 'info', { act: { label: t('toast.undo'), run: () => void run(undo()) } }),
      (e: unknown) => {
        if (was) pickChat(was)
        throw e
      },
    )
  }
  const bringBack = () => {
    const p = target(true)
    return p ? void run(putBack(call, p).then(() => setWsPick(null))) : false
  }
  // A new chat in a project (the app's New workspace screen): the places of a git one, or of a folder with repositories
  // in it (items/new-chat.ts); else the new-chat form in the project's folder at once (startChat makes its workspace if it has none).
  const chatIn = () => {
    if (!at?.h.connected) return false
    const host = at.h.name,
      project = at.p.id
    const places = spots(at.p, reposIn(at.h, at.p))
    if (places.length > 1)
      return setPop({
        k: 'menu',
        kind: 'newChat',
        q: '',
        idx: places.indexOf(defaultPlace(at.p, reposIn(at.h, at.p)).spot),
        host,
        project,
        // as the footer's n names it: a new chat in the chats layout, else a new workspace
        title: t(at.p.layout === 'chats' ? 'newChat.title' : 'modal.newWs', { name: at.p.name }),
      })
    openForm('new', undefined, undefined, { host, project, at: { k: 'folder' }, label: t('newChat.folder') })
  }
  const ACT: Record<string, (id?: string) => unknown> = {
    // A new workspace, either layout: where its first chat runs (chatIn); the form's empty message makes the workspace
    // alone.
    newWs: () => (at ? chatIn() : false),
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
    board: () => (at && labOn('board') ? openBoard(at.h.name, at.p.id) : false),
    automations: () => setPop({ k: 'menu', kind: 'automations', q: '', idx: 0, title: t('auto.title') }),
    helpers: () =>
      labOn('bots') || labOn('factory')
        ? setPop({ k: 'menu', kind: 'helpers', q: '', idx: 0, title: t('helper.title') })
        : false,
    aboutBot: () => {
      const s = cur?.session
      if (!cur || !s?.talk || !s.helper) return false
      setPop(about(cur.host.name, { id: s.helper, name: s.title }))
    },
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
    terminals: () => setPop(termsMenu()),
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
    ticketAttach: () => {
      if (!w || !at?.h.connected || w.archivedAt) return false
      const expected = w.ticket ?? null,
        host = at.h.name,
        origin = at.p.approvedOrigin ?? undefined
      const load = later()
      const title = t(expected ? 'ticket.replace' : 'ticket.attach')
      void run(
        ticketChoices(w, origin, () => tickets.list(origin), tickets.view).then(({ tickets: xs, suggested }) => {
          load.open({
            k: 'rename',
            text: title + ' · ' + t('ticket.query'),
            q: suggested?.key ?? '',
            note: [expected?.key, 'jira:DD-1 · linear:ENG-1'].filter(Boolean).join(' · '),
            save: async (q) => {
              const confirm = later()
              const x = await resolveTicket(q, xs, origin, tickets.view)
              confirm.open({
                k: 'choose',
                title,
                at: Date.now(),
                text: (expected ? expected.key + ' → ' : '') + x.key + ' · ' + x.title,
                opts: { y: () => run(call(host, 'workspace.setTicket', { id: w.id, expected, ticket: linkOf(x) })) },
              })
            },
          })
        }),
      )
    },
    ticketDetach: () => {
      if (!w?.ticket || !at?.h.connected || w.archivedAt) return false
      const expected = w.ticket,
        host = at.h.name
      setPop({
        k: 'choose',
        at: Date.now(),
        text: t('ticket.detach') + ' · ' + expected.key,
        opts: { y: () => run(call(host, 'workspace.setTicket', { id: w.id, expected, ticket: null })) },
      })
    },
    ticketView: () => {
      const k = at?.s ? sessionTicket(at.s) : w?.ticket?.key
      if (!k) return at?.w ? void notify(t('ticket.none')) : false
      void run(
        showTicket(
          k,
          at!.p.approvedOrigin ?? undefined,
          undefined,
          { host: at!.h.name, project: at!.p.id },
          undefined,
          at?.s ? sessionTracker(at.s) : w?.ticket?.tracker,
        ),
      )
    },
    // F: the row's chat, else its workspace, out of the feed or back (as the app's menus); a wider level's off is said.
    feed: () => {
      if (!at?.h.connected || !labOn('board')) return false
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
    snooze: () => {
      const p = target(false)
      return p ? setPop(snoozeMenu(p, { put: (until) => run(put(p, until)), setPop })) : bringBack()
    },
    markDone: () => {
      const p = target(false)
      return p ? void run(put(p)) : bringBack()
    },
    bringBack,
    removeWs,
    restoreWs,
    restartHostd,
    moveWs,
    gitFetch: () => gitOp('fetch'),
    gitPull: () => gitOp('pull'),
    gitPush: () => gitOp('push'),
    stackDown: () => stackStep(-1),
    stackUp: () => stackStep(1),
    stackRebase,
    stackSync,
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
