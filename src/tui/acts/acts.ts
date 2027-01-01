// What the TUI's keys do. acts() joins the groups of this folder by binding id, and keys.ts says which key each one has.
import { traitsOf } from '../../agents.ts'
import { boxesOn } from '../../client/box/box.ts'
import { liveTurn } from '../../client/changes.ts'
import { parentOf } from '../../client/chat/children.ts'
import { movingOf } from '../../client/hosts/move-project.ts'
import { membersOf, moveHub } from '../../client/hub.ts'
import { notify, run } from '../../client/notices.ts'
import { syncDue, syncKey, syncOn } from '../../client/prs/stack-sync.ts'
import { hubMove, labOn, moveAsk, type MoveOk } from '../../client/scope.ts'
import { connectedHosts, canInterrupt, dockHub, state } from '../../client/store.ts'
import { hasChanges } from '../../client/task-folder.ts'
import { type Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { canSubchat, midTurn } from '../../protocol.ts'
import { type Away } from '../hooks/use-away.ts'
import { type Changes } from '../hooks/use-changes.ts'
import { type FactorySettingsHook } from '../hooks/use-factory-settings.ts'
import { type HostInfo } from '../hooks/use-host-info.ts'
import { type Nav } from '../hooks/use-nav.ts'
import { type Prompts } from '../hooks/use-prompts.ts'
import { type Running } from '../hooks/use-running.ts'
import { type TermPane } from '../hooks/use-term-pane.ts'
import { putOf } from '../items/away.ts'
import { hostItems, type Ver, type VerActs } from '../items/host.ts'
import { helpItems } from '../items/palette.ts'
import { subsOn } from '../items/subs.ts'
import { type Binding } from '../keys.ts'
import { wsStack } from '../panel/info.tsx'
import { type ChatActs } from './chat.ts'
import { type NavActs } from './nav.ts'
import { type WsActs } from './ws.ts'

type ActsModel = Pick<Nav, 'also' | 'at' | 'ctx' | 'cur' | 'setPop'>
  & Pick<Changes, 'st'>
  & Pick<Prompts, 'next'>
  & Pick<Running, 'taskRows'>
  & Pick<ChatActs, 'lostHere'>
  & Pick<
    HostInfo,
    | 'missing'
    | 'signin'
    | 'loadSignin'
    | 'keep'
    | 'autoUpdate'
    | 'screen'
    | 'agentTerms'
    | 'reread'
    | 'group'
    | 'setGroup'
    | 'blocked'
    | 'sys'
    | 'terms'
    | 'mcp'
    | 'mcpOpen'
    | 'found'
    | 'setFound'
    | 'setMcpOpen'
    | 'hubArm'
    | 'setHubArm'
    | 'procs'
    | 'boxes'
    | 'setProcs'
  >
  & Pick<Away, 'install' | 'login' | 'logout' | 'selfUpdate' | 'signing'>
  & Pick<FactorySettingsHook, 'openFacSettings'>
  & Pick<TermPane, 'openHost'>
  & Pick<Ver, 'update'>
  & Pick<VerActs, 'check'> & {
    call: Client['call']
    chatACT: ChatActs['ACT']
    navACT: NavActs['ACT']
    wsACT: WsActs['ACT']
  }
const TASK_ONLY = ['removeWs', 'rename', 'moveWs', 'newWs', 'layout']
// Actions by binding id, given the key; returning false passes the key on (to the next binding, or the input).
// The table joins the contexts' (acts-nav, acts-ws, acts-chat) and the help and host popups', which list it.
// live: the bindings that act now.
export function acts(m: ActsModel) {
  const {
    also,
    at,
    call,
    chatACT,
    ctx,
    cur,
    taskRows,
    install,
    signing,
    selfUpdate,
    update,
    check,
    login,
    logout,
    lostHere,
    missing,
    signin,
    loadSignin,
    navACT,
    openFacSettings,
    next,
    setPop,
    reread,
    keep,
    autoUpdate,
    screen,
    agentTerms,
    group,
    setGroup,
    blocked,
    st,
    sys,
    terms,
    openHost,
    wsACT,
    mcp,
    mcpOpen,
    found,
    setFound,
    setMcpOpen,
    procs,
    setProcs,
    boxes,
    hubArm,
    setHubArm,
  } = m
  // The dock's hub from now on (null: none), set up over this client's ssh.
  const setHub = (hub: string | null, ok: MoveOk = {}): Promise<unknown> => {
    const old = dockHub()
    return hubMove(hub, () => moveHub(call, state.hosts, hub, ok.own, undefined, ok.behind))
      .then(() =>
        notify(
          hub
            ? t('tui.hub.made', { host: hub, members: membersOf(state.hosts, hub).join(', ') })
            : t('tui.hub.stopped', { host: old ?? '' }),
          'info',
        ),
      )
      .catch((e) => {
        const ask = moveAsk(e, hub)
        if (!ask) throw e
        setPop({
          k: 'choose',
          at: Date.now(),
          text: ask.text,
          opts: { y: () => void run(setHub(hub, { ...ok, ...ask.ok })) },
        })
      })
      .finally(() => setHubArm(false))
  }
  const w = at?.w
  const ACT: Record<string, (id?: string) => unknown> = {
    ...chatACT,
    ...wsACT,
    ...navACT,
    hostInfo: () => {
      const host = cur?.host.name ?? at?.h.name ?? connectedHosts()[0]
      if (!host) return false
      // the first row that runs past the resources' (procs) rows, held by its id as rows load above it; gone, the first
      // row that runs (home)
      const rows = hostRows(host),
        i = rows.findIndex((x) => x.run && !x.id?.startsWith('procs'))
      return setPop({ k: 'menu', kind: 'host', q: '', idx: Math.max(0, i), sel: rows[i]?.id, home: true, host })
    },
    help: () =>
      setPop({
        k: 'menu',
        kind: 'help',
        q: '',
        idx: Math.max(
          0,
          helpRows().findIndex((x) => x.run),
        ),
      }),
  }

  // A task's repository (Workspace.parent) has none of the verbs of a whole workspace: its task has them.
  if (w?.parent) for (const id of TASK_ONLY) ACT[id] = () => false

  // Keys that do something here: no chat open, no chat verbs but new chat and import; a row's own by the row.
  const stack = w ? wsStack(at.h, w, st) : undefined
  const put = putOf(at, cur, ctx === 'ws' || also === 'ws')
  const live = (b: Binding) =>
    !(w?.parent && TASK_ONLY.includes(b.id))
    && (cur
      || (ctx !== 'chats' && ctx !== 'main')
      || !b.ctx.includes('chats')
      || b.id === 'newChat'
      || b.id === 'approvals')
    && (b.id !== 'helpers' || labOn('bots') || labOn('factory'))
    && (b.id !== 'aboutBot' || !!cur?.session.talk)
    && (b.id !== 'ticketAttach' || (!!at?.h.connected && !!w && !w.archivedAt))
    && (b.id !== 'ticketDetach' || (!!at?.h.connected && !!w?.ticket && !w.archivedAt))
    && (b.id !== 'run' || (!!cur && !cur.session.talk && boxesOn(cur.session)))
    && (b.id !== 'usageLimit' || !!cur?.session.limit)
    && (b.id !== 'planMode' || (!!cur && !cur.session.talk && traitsOf(cur.session.agent).plan))
    && (b.id !== 'remote' || (!!cur && traitsOf(cur.session.agent).remote))
    && (!['snooze', 'markDone', 'bringBack'].includes(b.id)
      || (!!put && (b.id === 'bringBack') === put.ss.every((s) => s.away)))
    && (b.id === 'approvals'
      ? !!next()
      : b.id === 'changesTab' || b.id === 'scriptsTab'
        ? !!w && (b.id === 'scriptsTab' || hasChanges(at.p, w))
        : b.id === 'interrupt'
          ? !!cur && canInterrupt(cur.key, cur.session)
          : b.id === 'forkTab' || b.id === 'forkWs' || b.id === 'forkHost' || b.id === 'rewind'
            ? !!cur && !midTurn(cur.session.status)
            : b.id === 'sub'
              ? !!cur && canSubchat(cur.session)
              : b.id === 'subs'
                ? subsOn(cur)
                : b.id === 'subReturn' || b.id === 'subParent'
                  ? !!cur && !!(b.id === 'subParent' ? parentOf(cur.session) : cur.session.parent)
                  : b.id === 'subWrite' || b.id === 'subRead'
                    ? !!cur?.session.parent && !!cur.session.readOnly === (b.id === 'subWrite')
                    : b.id === 'keepWarm'
                      ? !!cur && !cur.session.talk && traitsOf(cur.session.agent).keepWarm
                      : b.id === 'restoreWs'
                        ? !!w?.archivedAt || !!at?.s?.archivedAt
                        : b.id === 'removeWs'
                          ? (b.label === 'tui.k.archiveChat') === (!!at?.s && !at.s.archivedAt)
                          : b.id === 'newWs'
                            ? (b.label === 'tui.k.newChat') === (at?.p.layout === 'chats')
                            : b.id === 'restartHostd'
                              ? !!at?.h.connected
                              : b.id === 'tasks'
                                ? taskRows.length > 0
                                : b.id === 'lostCopy' || b.id === 'lostDismiss'
                                  ? lostHere.length > 0
                                  : b.id === 'turnDiff'
                                    ? liveTurn(cur?.session) !== undefined && !!at && hasChanges(at.p, w)
                                    : b.id === 'moveWs'
                                      ? !!at && !!movingOf(at)
                                      : b.id === 'gitFetch' || b.id === 'gitPull' || b.id === 'gitPush'
                                        ? !!st?.branch && !!st.origin && !w?.archivedAt
                                        : b.id === 'checks'
                                          ? !!stack?.pr
                                          : b.id === 'stackDown' || b.id === 'stackUp'
                                            ? !!stack?.stack && stack.pr?.state !== 'merged'
                                            : b.id === 'stackRebase'
                                              ? !!stack?.stack && stack.pr?.state === 'open' && !w?.archivedAt
                                              : b.id === 'stackSync'
                                                ? !!stack?.stack
                                                  && syncDue(stack.stack)
                                                  && !syncOn(syncKey(at!.h.name, stack.stack))
                                                  && !w?.archivedAt
                                                : true)
  // the host and help popups' rows (their first selectable one is where they open)
  const hostRows = (h: string) =>
    hostItems(
      {
        host: h,
        sys,
        terms,
        keep,
        autoUpdate,
        screen,
        agentTerms,
        group,
        blocked,
        missing,
        signin,
        lab: labOn('factory'),
        mcp,
        mcpOpen,
        found,
        hubArm,
        update,
        procs,
        boxes,
      },
      {
        call,
        run,
        setPop,
        loadSignin,
        login,
        logout,
        install,
        signing,
        reread,
        setGroup,
        openFacSettings,
        setHub,
        setHubArm,
        setMcpOpen,
        setFound,
        selfUpdate,
        check,
        setProcs,
        openTerm: (n) => (setPop(null), openHost(h, n)),
      },
    )
  const helpRows = () =>
    helpItems({ ctx, also, host: cur?.host.name ?? at?.h.name, live, update }, { ACT, selfUpdate, check })
  return { ACT, live, hostRows, helpRows }
}
export type Acts = ReturnType<typeof acts>
