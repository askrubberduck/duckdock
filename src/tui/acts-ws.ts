import { readLabs } from '../client/prefs.ts'
import { loadTickets, notify, wsLabel } from '../client/store.ts'
import { type Client } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { type Tickets, keyOf as ticketKey } from '../tickets.ts'
import { type Away } from './hooks/use-away.ts'
import { type Board } from './hooks/use-board.ts'
import { type Changes } from './hooks/use-changes.ts'
import { type Devices } from './hooks/use-devices.ts'
import { type ChatForm } from './hooks/use-form.tsx'
import { type Nav } from './hooks/use-nav.ts'
import { type Scripts } from './hooks/use-scripts.ts'
import { type TicketOps } from './hooks/use-tickets.ts'
import { type WsOps } from './hooks/use-ws-ops.ts'
import { run, wsId, connectedHosts } from './nav.ts'

type WsActsModel = Pick<Nav, 'alsoOf' | 'at' | 'cur' | 'focusRef' | 'setPop' | 'setWsPick'>
  & Pick<ChatForm, 'openForm'>
  & Pick<
    Changes,
    'baseStep' | 'file' | 'filePathRef' | 'files' | 'order' | 'setAsTree' | 'setDiffTick' | 'toggleFold' | 'turnStep'
  >
  & Pick<Away, 'suspended'>
  & Pick<Board, 'openBoard'>
  & Pick<Devices, 'refreshDevices'>
  & Pick<TicketOps, 'showTicket'>
  & Pick<WsOps, 'gitOp' | 'moveWs' | 'openChecks' | 'removeWs' | 'restartHostd' | 'restoreWs' | 'stackStep'>
  & Pick<Scripts, 'script'> & { call: Client['call']; client: Client; tickets: Tickets }
// The workspaces' and projects' bindings: new, add, the editor, trust, tickets, remove, archive, move, git, the
// PR stack, rename; the changes' and scripts' own; the board, factory, labs and devices popups.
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
    setWsPick,
    showTicket,
    stackStep,
    suspended,
    tickets,
    toggleFold,
    turnStep,
  } = m
  const w = at?.w
  const ACT: Record<string, (id?: string) => unknown> = {
    // A new workspace opens the new-chat form on it, filled in as the form fills itself; esc or its "no chat" row
    // leave the workspace without a chat.
    newWs: () => {
      if (!at) return false
      const host = at.h.name,
        p = at.p
      void run(
        call(host, 'workspace.create', { project: p.id, mode: p.git ? 'worktree' : 'folder' }).then((x) => {
          setWsPick(wsId(host, x.id))
          openForm('new', { host, id: x.id })
        }),
      )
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
    factory: () => setPop({ k: 'menu', kind: 'factory', q: '', idx: 0 }),
    board: () => (at ? openBoard(at.h.name, at.p.id) : false),
    labs: () => setPop({ k: 'menu', kind: 'labs', q: '', idx: 1 }),
    devices: () => {
      if (!readLabs().includes('remote')) return
      void refreshDevices()
      setPop({ k: 'menu', kind: 'devices', q: '', idx: 0 })
    },
    trust: () => {
      if (!at) return false
      setPop({ k: 'menu', kind: 'trust', q: '', idx: 0, host: at.h.name, project: at.p.id })
    },
    ticketWs: () => {
      if (!at?.p.git) return false
      setPop({ k: 'menu', kind: 'tickets', q: '', idx: 0, host: at.h.name, project: at.p.id })
      void loadTickets((o) => tickets.list(o), at.p.origin ?? '')
    },
    ticketView: () => {
      const k = at?.w && ticketKey(at.w.branch)
      if (!k) return at?.w ? void notify(t('ticket.none')) : false
      void run(showTicket(k, at!.p.origin ?? undefined, undefined, { host: at!.h.name, project: at!.p.id }))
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
    newChat: () => openForm('new'),
    import: () => openForm('import'),
    rename: () => {
      if (focusRef.current === 'ws' || alsoOf(focusRef.current) === 'ws') {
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
          session = cur.session.id
        setPop({
          k: 'rename',
          text: t('tui.renameChat', { id: session }),
          q: cur.session.title,
          save: (title) => call(host, 'session.rename', { session, title }),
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
