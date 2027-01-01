import { useRenderer, useTerminalDimensions } from '@opentui/react'
import { useSyncExternalStore } from 'react'

import { type ArchiveRunner } from '../client/archive/run.ts'
import { useArtifacts } from '../client/artifacts.ts'
import { sentRefs } from '../client/chat/complete.ts'
import { removeHost, unlistHost } from '../client/hub.ts'
import { useLastOpen, type LastStore } from '../client/last.ts'
import { notify, run } from '../client/notices.ts'
import { useScriptPorts } from '../client/ports/scripts.ts'
import { readDock } from '../client/prefs.ts'
import { useDomainValue, useHostReads, useListReads, usePorts } from '../client/scope.ts'
import { openHit, type MsgRow } from '../client/search.ts'
import { connectedHosts, subscribeTo, versionOf, state, dockHub, key, type Slice } from '../client/store.ts'
import { type Client } from '../client/types.ts'
import { useListsPoll } from '../client/use-lists-poll.ts'
import { useMessageSearch } from '../client/use-search.ts'
import { t } from '../i18n/index.ts'
import { type panel } from '../serve/remote/panel.ts'
import { type Tickets } from '../trackers/tickets.ts'
import { acts } from './acts/acts.ts'
import { chatActs } from './acts/chat.ts'
import { navActs } from './acts/nav.ts'
import { wsActs } from './acts/ws.ts'
import { useAddProject } from './hooks/use-add-project.ts'
import { useArchiveHub } from './hooks/use-archive-hub.ts'
import { useArtView } from './hooks/use-art-view.ts'
import { useAutomations } from './hooks/use-automations.ts'
import { useAway } from './hooks/use-away.ts'
import { useBoard } from './hooks/use-board.ts'
import { useBox } from './hooks/use-box.ts'
import { useChanges } from './hooks/use-changes.ts'
import { useChat } from './hooks/use-chat.ts'
import { useComposer } from './hooks/use-composer.ts'
import { useDevices } from './hooks/use-devices.ts'
import { useFactorySettings } from './hooks/use-factory-settings.ts'
import { useFactory } from './hooks/use-factory.ts'
import { useForm } from './hooks/use-form.tsx'
import { useHelpers } from './hooks/use-helpers.ts'
import { useHere } from './hooks/use-here.ts'
import { useHostInfo } from './hooks/use-host-info.ts'
import { useHostKeep } from './hooks/use-host-keep.ts'
import { useKeys } from './hooks/use-keys.ts'
import { useKits } from './hooks/use-kits.ts'
import { useLastChat } from './hooks/use-last-chat.ts'
import { useLinks } from './hooks/use-links.ts'
import { useLoadout } from './hooks/use-loadout.ts'
import { useMenus } from './hooks/use-menus.ts'
import { useNav } from './hooks/use-nav.ts'
import { useNewWs } from './hooks/use-new-ws.ts'
import { usePermissions } from './hooks/use-permissions.ts'
import { usePopsGone } from './hooks/use-pops-gone.ts'
import { usePrompts } from './hooks/use-prompts.ts'
import { useQuoteSel } from './hooks/use-quote-sel.ts'
import { useRunning } from './hooks/use-running.ts'
import { useScripts } from './hooks/use-scripts.ts'
import { useScroll } from './hooks/use-scroll.ts'
import { useSeen } from './hooks/use-seen.ts'
import { useSelfUpdate } from './hooks/use-self-update.ts'
import { useSlash } from './hooks/use-slash.ts'
import { useSyntax } from './hooks/use-syntax.ts'
import { useTermPane } from './hooks/use-term-pane.ts'
import { useTerminals } from './hooks/use-terminals.ts'
import { useTickets } from './hooks/use-tickets.ts'
import { useTitle } from './hooks/use-title.ts'
import { useTrust } from './hooks/use-trust.ts'
import { useVault } from './hooks/use-vault.ts'
import { useWsOps } from './hooks/use-ws-ops.ts'
import { sessionsOf } from './items/board.ts'
import { metricsLines, metricsOf } from './items/factory-metrics.ts'
import { factoryLayout, paint, screenOf } from './items/factory.ts'
import { sideCols, footBorder, selAt } from './keys.ts'
import { wsId, findProject } from './nav.ts'
import { pasteActs } from './paste.ts'
import { popKeys } from './pop-keys.ts'
import { chatsHead, composerView, transcriptView } from './screen/chat.tsx'
import { frameView } from './screen/frame.tsx'
import { wsView, changesView, scriptsView } from './screen/lists.tsx'
import { popupView } from './screen/popups.tsx'
import { slashRows } from './screen/slash.tsx'
import { statusView } from './screen/status.tsx'
import { termView } from './screen/term.tsx'
import { updateBox } from './screen/update.tsx'
import { type synced } from './synced.ts'
import { C } from './views.tsx'

// What App reads from its boot (main.tsx; app-harness.tsx in tests): the client, the trackers, the shared seen marks and
// drafts, the last-open store, the /log activity and its logger, the /devices panel, the clipboard, /archive's runner.
export type AppDeps = {
  client: Client
  tickets: Tickets
  shared: ReturnType<typeof synced>
  lastStore: LastStore
  activity: string[]
  remotePanel: ReturnType<typeof panel>
  copyOut: (s: string) => void
  archive: Pick<ArchiveRunner, 'now' | 'status' | 'restore'>
}

// The store's slices that App shows: a chat's own ones (its transcript, row and stream) for the selected chat alone.
const shows = (s: Slice) => !/^(chat|row|live):/.test(s) || s.slice(s.indexOf(':') + 1) === state.selected
const onShown = (fn: () => void) => subscribeTo(shows, fn)
const shownVersion = () => `${state.selected} ${versionOf(shows)}` // the sum alone may repeat across two chats

// The TUI: App composes the hooks (src/tui/hooks/), each one concern's state, effects and actions, in the order their
// effects run; the menus' rows come from the builders (src/tui/items/), the screen from src/tui/screen/.
export function App({ deps }: { deps: AppDeps }) {
  const { client, tickets, shared, lastStore, activity, remotePanel, copyOut, archive } = deps,
    savedDrafts = shared.drafts
  useSyncExternalStore(onShown, shownVersion)
  useDomainValue('notices', (s) => s.list) // the status line's notice
  useHostReads() // the menus' builders peek the hosts' answers
  useListReads() // and the PR and ticket listings
  const r = useRenderer()
  const { width: cols, height: lines } = useTerminalDimensions()
  const call: Client['call'] = (host, m, p) => client.call(host, m, p)
  const nav = useNav()
  // The message search of the palette (its best hits) and of the full list (ctrl+f, /search): one hook.
  const searchKind = nav.pop?.k === 'menu' && nav.pop.kind === 'search' ? 'recent' : 'best'
  const searchQ = nav.pop?.k === 'menu' && (nav.pop.kind === 'palette' || nav.pop.kind === 'search') ? nav.pop.q : ''
  const msgSearch = useMessageSearch(call, searchKind, searchQ)
  const palHits = msgSearch,
    allHits = msgSearch
  const openMsg = (x: MsgRow) => openHit(x, () => (nav.setFilter(null), nav.tabTo(x.x.key)))
  const links = useLinks({
    cur: nav.cur,
    setPop: nav.setPop,
    late: {
      showTicket: (k, origin) => void run(tk.showTicket(k, origin)),
      openTag: (tag) => {
        const c = nav.cur,
          r = c && sentRefs(tag, c.session.id)[0]
        if (r?.kind === 'chat') nav.pickChat(key(c!.host.name, r.ref))
        else if (r?.kind === 'file') artView.show(r.ref)
      },
    },
  })
  useScriptPorts((url, host) => links.openLink(url, 'host', host)) // a script began to listen
  usePorts(nav.cur?.host.name, nav.cur?.session.workspace.id) // the open chat's host's: the palette's items render with them
  useLastChat({
    at: nav.at,
    chats: nav.chats,
    cur: nav.cur,
    lastChat: nav.lastChat,
    pickWs: nav.pickWs,
    wsCur: nav.wsCur,
  })
  const syntax = useSyntax(r)
  const chat = useChat({ call, client, tickets, cur: nav.cur })
  const away = useAway({
    r,
    call,
    client,
    later: nav.later,
    setPop: nav.setPop,
    linkWays: links.linkWays,
    late: { leaveTick: () => title.leave() },
  })
  const pane = useTermPane({ call, client, cur: nav.cur, cols, lines })
  const terms = useTerminals({
    client,
    cur: nav.cur,
    pop: nav.pop,
    setPop: nav.setPop,
    pane,
    shared,
    host: nav.at?.h.name,
  })
  const covered = away.away || !!pane.at // the chat is not on screen
  const selfUp = useSelfUpdate({ selfUpdate: away.selfUpdate, away: away.away })
  const seen = useSeen({ cur: nav.cur, focus: nav.focus, pop: nav.pop, view: nav.view, away: covered })
  useHere(client, r)
  const title = useTitle({
    r,
    client,
    away: away.away,
    covered,
    term: pane.shown,
    at: nav.at,
    cur: nav.cur,
    pop: nav.pop,
    view: nav.view,
  })
  const scroll = useScroll({
    cols,
    lines,
    r,
    cur: nav.cur,
    mainRef: nav.mainRef,
    view: nav.view,
    shownChat: seen.shownChat,
    cleared: chat.cleared,
    turns: chat.turns,
    opened: chat.opened,
    toggleStep: chat.toggleStep,
    away: covered,
  })
  const comp = useComposer({
    savedDrafts,
    shared,
    call,
    cur: nav.cur,
    focus: nav.focus,
    focusOn: nav.focusOn,
    pop: nav.pop,
    covered: !!pane.at,
    late: { reslash: () => slash.reslash(), slashRun: (name) => wsOps.slashRun(name) },
  })
  const host = useHostInfo({ call, client, cur: nav.cur, pop: nav.pop })
  const running = useRunning({ call, at: nav.at, cur: nav.cur, pop: nav.pop, setPop: nav.setPop })
  const prompts = usePrompts({
    call,
    pending: chat.pending,
    quest: chat.quest,
    thePlan: chat.thePlan,
    asker: chat.asker,
    at: nav.at,
    cur: nav.cur,
    focus: nav.focus,
    focusOn: nav.focusOn,
    focusRef: nav.focusRef,
    pickChat: nav.pickChat,
    pop: nav.pop,
    popRef: nav.popRef,
    setPop: nav.setPop,
    view: nav.view,
    late: { openForm: (...a) => form.openForm(...a) },
  })
  // PRs and tickets while not away; a wrapper: tickets.list's second argument is a query, not loadTickets' refresh
  useListsPoll(client, (o) => tickets.list(o), !away.away, undefined, nav.at && key(nav.at.h.name, nav.at.p.id))
  const changes = useChanges({
    call,
    client,
    at: nav.at,
    cur: nav.cur,
    mainRef: nav.mainRef,
    mode: nav.mode,
    view: nav.view,
  })
  const scripts = useScripts({ call, client, at: nav.at, view: nav.view })
  const box = useBox({ call, cur: nav.cur, pop: nav.pop, setPop: nav.setPop })
  const trust = useTrust({ call, at: nav.at, pop: nav.pop, view: nav.view })
  usePopsGone({
    cur: nav.cur,
    pop: nav.pop,
    setPop: nav.setPop,
    approveAt: prompts.approveAt,
    pendList: prompts.pendList,
  })
  const loadout = useLoadout({
    call,
    cur: nav.cur,
    pickChat: nav.pickChat,
    popRef: nav.popRef,
    setPop: nav.setPop,
  })
  const addp = useAddProject({
    call,
    focusOn: nav.focusOn,
    pop: nav.pop,
    popRef: nav.popRef,
    setPop: nav.setPop,
    setWsPick: nav.setWsPick,
  })
  const helpers = useHelpers(client, nav.pop)
  const form = useForm({
    call,
    client,
    at: nav.at,
    cur: nav.cur,
    focusOn: nav.focusOn,
    popRef: nav.popRef,
    setFilter: nav.setFilter,
    setPop: nav.setPop,
    setWsPick: nav.setWsPick,
    modelTarget: loadout.modelTarget,
    slotLabel: loadout.slotLabel,
    slots: loadout.slots,
    drafts: comp.drafts,
    setDraft: comp.setDraft,
    formRef: comp.formRef,
    formRows: comp.formRows,
    setFormRows: comp.setFormRows,
    late: { reslash: () => slash.reslash() },
  })
  const slash = useSlash({
    call,
    formPrompt: form.formPrompt,
    cur: nav.cur,
    focus: nav.focus,
    pop: nav.pop,
    popRef: nav.popRef,
    cmds: comp.cmds,
    drafts: comp.drafts,
    formRef: comp.formRef,
    inputRef: comp.inputRef,
    setCmds: comp.setCmds,
    setSlash: comp.setSlash,
    setSlashErr: comp.setSlashErr,
    setSlashIdx: comp.setSlashIdx,
    setSlashShut: comp.setSlashShut,
    slashIdx: comp.slashIdx,
    slashMid: comp.slashMid,
    slashQ: comp.slashQ,
    slashShut: comp.slashShut,
    asking: prompts.asking,
    questing: prompts.questing,
  })
  const { at, cur, setPop, pickChat, setWsPick, view, focus } = nav
  // the workspace view's, while the Labs' artifacts are on
  const arts =
    useArtifacts(client, view === 'ws' && loadout.artsLab ? at?.h.name : undefined, at?.w ?? undefined)?.v ?? undefined
  const artView = useArtView({
    at,
    arts,
    call,
    client,
    cur,
    on: loadout.artsLab,
    screen: loadout.screenLab,
    focusOn: nav.focusOn,
    pickChat,
    quoteIn: comp.quoteIn,
    openLink: links.openLink,
    setFocus: nav.setFocus,
    setPop,
    view,
  })
  useLastOpen(
    lastStore,
    at?.w ? { host: at.h.name, ws: at.w.id, ...(cur && { chat: cur.session.id }) } : null,
    (host, ws, chat) => (chat ? pickChat(chat) : setWsPick(wsId(host, ws))),
  )
  const wsOps = useWsOps({
    call,
    shared,
    at: nav.at,
    focusRef: nav.focusRef,
    pickChat: nav.pickChat,
    pickWs: nav.pickWs,
    setPop: nav.setPop,
    setWsPick: nav.setWsPick,
    view: nav.view,
    setDiffTick: changes.setDiffTick,
    st: changes.st,
    stErr: changes.stErr,
    late: { act: () => act.ACT },
  })
  const factory = useFactory({ call, client, pop: nav.pop })
  const facSettings = useFactorySettings({ call, client, pop: nav.pop, setPop: nav.setPop })
  const devices = useDevices({
    remotePanel,
    open: nav.pop?.k === 'menu' && (nav.pop.kind === 'devices' || nav.pop.kind === 'devicesPick'),
  })
  const archiveHub = useArchiveHub({
    call,
    hub: dockHub(),
    open: nav.pop?.k === 'menu' && nav.pop.kind === 'archive' && readDock()?.archive?.to === 'hub',
    restoreOps: {
      restore: archive.restore,
      workspaces: (h) => client.call(h, 'workspace.list', {}),
      rekey: shared.rekey,
      removeHost: (h) =>
        removeHost(
          client,
          h,
          () => (process.env.DUCKDOCK_MOCK ? Promise.resolve() : unlistHost(h)),
          (s) => notify(`✕ ${s}`),
        ),
    },
  })
  let under = nav.pop // /groups, or a prompt over it
  while (under && !(under.k === 'menu' && under.kind === 'groups')) under = under.up ?? null
  const inGroups = !!under
  const kits = useKits({
    call,
    client,
    open: inGroups || (nav.pop?.k === 'menu' && nav.pop.kind === 'kits'),
    folders: inGroups,
    suspended: away.suspended,
  })
  const automations = useAutomations(client, nav.pop)
  const vault = useVault({
    call,
    client,
    open: nav.pop?.k === 'menu' && (nav.pop.kind === 'env' || nav.pop.kind === 'groups'),
    hosts: connectedHosts(),
  })
  const perms = usePermissions({
    call,
    hosts: state.hosts,
    open: nav.pop?.k === 'menu' && (nav.pop.kind === 'permissions' || nav.pop.kind === 'subchats'),
    dock: facSettings.dock,
  })
  const hostKeep = useHostKeep({
    call,
    hosts: connectedHosts(),
    open: nav.pop?.k === 'menu' && nav.pop.kind === 'archive',
  })
  const tk = useTickets({
    call,
    tickets,
    client,
    focusOn: nav.focusOn,
    later: nav.later,
    pickWs: nav.pickWs,
    pop: nav.pop,
    popRef: nav.popRef,
    setPop: nav.setPop,
    setWsPick: nav.setWsPick,
    tabTo: nav.tabTo,
    openLink: links.openLink,
    suspended: away.suspended,
    openForm: form.openForm,
  })
  const board = useBoard({ call, client, pop: nav.pop, popRef: nav.popRef, setPop: nav.setPop })
  const nws = useNewWs({
    call,
    client,
    tickets,
    pop: nav.pop,
  })
  const actsNav = navActs({
    r,
    closeArt: artView.closeArt,
    lines,
    activity,
    at: nav.at,
    steps: nav.steps,
    cur: nav.cur,
    cycle: nav.cycle,
    filter: nav.filter,
    focusOn: nav.focusOn,
    focusRef: nav.focusRef,
    mainRef: nav.mainRef,
    pickWs: nav.pickWs,
    setFilter: nav.setFilter,
    setFocus: nav.setFocus,
    setPop: nav.setPop,
    side: nav.side,
    tabStep: nav.tabStep,
    tabTo: nav.tabTo,
    wsCur: nav.wsCur,
    wsIds: nav.wsIds,
    wsPickRef: nav.wsPickRef,
    scrolled: scroll.scrolled,
    toBottom: scroll.toBottom,
    filePathRef: changes.filePathRef,
    files: changes.files,
    order: changes.order,
    setFilePath: changes.setFilePath,
    list: scripts.list,
    setScriptIdx: scripts.setScriptIdx,
    drafts: comp.drafts,
    openLink: links.openLink,
  })
  const actsChat = chatActs({
    archiveChat: wsOps.archiveChat,
    pane,
    call,
    shared,
    client,
    copyOut,
    chats: nav.chats,
    cur: nav.cur,
    focusOn: nav.focusOn,
    focusRef: nav.focusRef,
    pickChat: nav.pickChat,
    setPop: nav.setPop,
    setOpen: chat.setOpen,
    unsent: chat.unsent,
    suspended: away.suspended,
    turnLive: changes.turnLive,
    openRun: running.openRun,
    approveAt: prompts.approveAt,
    popRef: nav.popRef,
    openForm: form.openForm,
    next: prompts.next,
    compose: comp.compose,
    drafts: comp.drafts,
    inputRef: comp.inputRef,
    onText: comp.onText,
    setDraft: comp.setDraft,
    putBack: comp.putBack,
    setAsideTo: comp.setAsideTo,
  })
  const actsWs = wsActs({
    later: nav.later,
    call,
    openArts: artView.openArts,
    commentArt: artView.commentArt,
    client,
    tickets,
    alsoOf: nav.alsoOf,
    at: nav.at,
    cur: nav.cur,
    focusRef: nav.focusRef,
    pickChat: nav.pickChat,
    pickWs: nav.pickWs,
    setWsPick: nav.setWsPick,
    wsCur: nav.wsCur,
    wsIds: nav.wsIds,
    setPop: nav.setPop,
    openForm: form.openForm,
    baseStep: changes.baseStep,
    file: changes.file,
    filePathRef: changes.filePathRef,
    files: changes.files,
    order: changes.order,
    setAsTree: changes.setAsTree,
    setDiffTick: changes.setDiffTick,
    toggleFold: changes.toggleFold,
    turnStep: changes.turnStep,
    suspended: away.suspended,
    refreshDevices: devices.refreshDevices,
    showTicket: tk.showTicket,
    openBoard: board.openBoard,
    gitOp: wsOps.gitOp,
    moveWs: wsOps.moveWs,
    openChecks: wsOps.openChecks,
    removeWs: wsOps.removeWs,
    restartHostd: wsOps.restartHostd,
    restoreWs: wsOps.restoreWs,
    stackStep: wsOps.stackStep,
    stackRebase: wsOps.stackRebase,
    stackSync: wsOps.stackSync,
    script: scripts.script,
  })
  const act = acts({
    chatACT: actsChat.ACT,
    wsACT: actsWs.ACT,
    navACT: actsNav.ACT,
    call,
    also: nav.also,
    at: nav.at,
    ctx: nav.ctx,
    cur: nav.cur,
    setPop: nav.setPop,
    st: changes.st,
    next: prompts.next,
    taskRows: running.taskRows,
    lostHere: actsChat.lostHere,
    missing: host.missing,
    signin: host.signin,
    loadSignin: host.loadSignin,
    reread: host.reread,
    keep: host.keep,
    autoUpdate: host.autoUpdate,
    screen: host.screen,
    agentTerms: host.agentTerms,
    group: host.group,
    setGroup: host.setGroup,
    blocked: host.blocked,
    sys: host.sys,
    terms: host.terms,
    openHost: pane.openHost,
    mcp: host.mcp,
    mcpOpen: host.mcpOpen,
    found: host.found,
    setFound: host.setFound,
    setMcpOpen: host.setMcpOpen,
    procs: host.procs,
    setProcs: host.setProcs,
    boxes: host.boxes,
    hubArm: host.hubArm,
    setHubArm: host.setHubArm,
    install: away.install,
    login: away.login,
    logout: away.logout,
    selfUpdate: away.selfUpdate,
    signing: away.signing,
    update: selfUp.update,
    check: selfUp.check,
    openFacSettings: facSettings.openFacSettings,
  })
  const { menuItems } = useMenus({
    call,
    cols,
    lines,
    activity,
    remotePanel,
    copyOut,
    archive,
    nav,
    act,
    actsChat,
    allHits,
    palHits,
    openMsg,
    addp,
    archiveHub,
    automations,
    helpers,
    board,
    box,
    changes,
    chat,
    devices,
    facSettings,
    factory,
    form,
    terms,
    host,
    hostKeep,
    kits,
    links,
    loadout,
    nws,
    perms,
    slash,
    tk,
    trust,
    vault,
    away,
    wsOps,
  })

  // The workspaces column.
  const sideW = sideCols(cols)
  // Main view: follows the side panel.
  const mainW = cols - sideW
  const popk = popKeys({
    menuItems,
    call,
    toggleLine: () => {
      const o = screenOf(factory.fac, { connectedHosts, findProject, sessionsOf }, Date.now())
      void factory.toggleLine(o.projects, !o.stopped)
    },
    resumeProviders: factory.resumeProviders,
    lines,
    cur: nav.cur,
    docRef: nav.docRef,
    focusOn: nav.focusOn,
    mode: nav.mode,
    opener: nav.opener,
    pickWs: nav.pickWs,
    popRef: nav.popRef,
    setPop: nav.setPop,
    compose: comp.compose,
    approveKey: prompts.approveKey,
    boardKey: board.boardKey,
    addProject: addp.addProject,
    listed: addp.listed,
    cycle: addp.cycle,
    nextOwner: addp.nextOwner,
    taskRows: running.taskRows,
    taskIdx: running.taskIdx,
    runScript: running.runScript,
    sel: running.sel,
    task: running.task,
    taskKey: running.taskKey,
    taskOut: running.taskOut,
    copyOut,
    setWantScript: scripts.setWantScript,
    defaultWs: form.defaultWs,
    formFields: form.formFields,
    formPrompt: form.formPrompt,
    submitForm: form.submitForm,
    slashKey: slash.slashKey,
  })
  const paste = pasteActs({
    cur: nav.cur,
    filter: nav.filter,
    focusRef: nav.focusRef,
    mode: nav.mode,
    popRef: nav.popRef,
    setPop: nav.setPop,
    prompt: prompts.prompt,
    qRef: prompts.qRef,
    setQ: prompts.setQ,
    attach: comp.attach,
    attachPath: comp.attachPath,
    compose: comp.compose,
    inputRef: comp.inputRef,
    pasteIn: comp.pasteIn,
    boardPaste: board.boardPaste,
    addPaste: addp.addPaste,
  })
  const quoteSel = useQuoteSel(nav.mainRef)
  const keys = useKeys({
    pane,
    mainW,
    call,
    r,
    alsoOf: nav.alsoOf,
    cur: nav.cur,
    filter: nav.filter,
    focus: nav.focus,
    focusOn: nav.focusOn,
    focusRef: nav.focusRef,
    mode: nav.mode,
    pickWs: nav.pickWs,
    pop: nav.pop,
    popRef: nav.popRef,
    selection: nav.selection,
    setFilter: nav.setFilter,
    setPop: nav.setPop,
    wsCur: nav.wsCur,
    asking: prompts.asking,
    promptKey: prompts.promptKey,
    qRef: prompts.qRef,
    questing: prompts.questing,
    questionKey: prompts.questionKey,
    setQ: prompts.setQ,
    onPaste: paste.onPaste,
    pasteClip: paste.pasteClip,
    atts: comp.atts,
    liveTags: comp.liveTags,
    asideTo: comp.asideTo,
    setAsideTo: comp.setAsideTo,
    compose: comp.compose,
    drafts: comp.drafts,
    histKey: comp.histKey,
    inputRef: comp.inputRef,
    quoteIn: comp.quoteIn,
    quoteSel,
    setAtts: comp.setAtts,
    setBang: comp.setBang,
    ACT: act.ACT,
    slashKey: slash.slashKey,
    lane: chat.lane,
    laneBump: chat.laneBump,
    pending: chat.pending,
    quest: chat.quest,
    queueBack: actsChat.queueBack,
    exit: actsNav.exit,
    move: actsNav.move,
    popKey: popk.popKey,
    openRun: running.openRun,
    runLines: running.runLines,
    suspended: away.suspended,
    setScriptIdx: scripts.setScriptIdx,
  })
  const slashMenu = (max: number, w: number) =>
    slashRows(
      {
        slashList: slash.slashList,
        mentionList: slash.mentionList,
        mentionQ: slash.mentionQ,
        slashIdx: comp.slashIdx,
        slashQ: comp.slashQ,
        slashErr: comp.slashErr,
        setSlashIdx: comp.setSlashIdx,
        press: keys.press,
      },
      max,
      w,
    )
  const w = at?.w
  const port = w?.port === undefined ? '' : ` · ${t('tui.port', { port: w.port })}`
  const shown =
    view === 'chats' || !at
      ? ((tv) => ({
          ...tv,
          ...composerView({
            mainW,
            lines,
            statusFields: loadout.statusFields,
            model: tv.model,
            effort: tv.effort,
            slashRows: slashMenu,
            cur: nav.cur,
            focus: nav.focus,
            pop: nav.pop,
            asking: prompts.asking,
            otherAnswer: prompts.otherAnswer,
            pick: prompts.pick,
            qRef: prompts.qRef,
            questing: prompts.questing,
            setQ: prompts.setQ,
            asker: chat.asker,
            bot: chat.bot,
            pending: chat.pending,
            quest: chat.quest,
            thePlan: chat.thePlan,
            openRun: running.openRun,
            runLines: running.runLines,
            atts: comp.atts,
            bang: comp.bang,
            drafts: comp.drafts,
            dropTag: comp.dropTag,
            inRows: comp.inRows,
            inputRef: comp.inputRef,
            onText: comp.onText,
            plan: comp.plan,
            quotes: comp.quotes,
            quoteSel: quoteSel.sel,
            slashErr: comp.slashErr,
            submit: comp.submit,
            sending: comp.sending,
            pendingSend: comp.pendingSend,
            asideTo: comp.asideTo,
            lostHere: actsChat.lostHere,
            openQueue: actsChat.openQueue,
            openSubs: actsChat.openSubs,
            usageLimit: actsChat.usageLimit,
            resumeLimit: actsChat.resumeLimit,
            uKey: host.uKey,
            usage: host.usage,
            reslash: slash.reslash,
            slashList: slash.slashList,
            mentionList: slash.mentionList,
            syntax,
          }),
        }))(
          transcriptView({
            port,
            mainW,
            syntax,
            at: nav.at,
            cur: nav.cur,
            tabTo: nav.tabTo,
            briefSeq: chat.briefSeq,
            cleared: chat.cleared,
            evs: chat.evs,
            lane: chat.lane,
            artsLab: loadout.artsLab,
            turns: chat.turns,
            open: chat.open,
            opened: chat.opened,
            asker: chat.asker,
            bot: chat.bot,
            offers: chat.offers,
            pending: chat.pending,
            quest: chat.quest,
            started: chat.started,
            toggleStep: chat.toggleStep,
            unsent: chat.unsent,
            pendingSend: comp.pendingSend,
            scrolled: scroll.scrolled,
            transcriptRef: scroll.transcriptRef,
            links: links.links,
            openLink: links.openLink,
            dump: actsChat.dump,
          }),
        )
      : {
          composer: undefined,
          slash: undefined,
          typed: false,
          segs: [],
          ...(view === 'ws'
            ? wsView({
                at,
                arts,
                art: artView.art,
                threads: artView.threads,
                syntax,
                port,
                mainRef: nav.mainRef,
                wsCur: nav.wsCur,
                st: changes.st,
                stErr: changes.stErr,
                trustV: trust.trustV,
              })
            : view === 'changes'
              ? changesView({
                  mainW,
                  lines,
                  syntax,
                  at,
                  asTree: changes.asTree,
                  commits: changes.commits,
                  diffKey: changes.diffKey,
                  diffPick: changes.diffPick,
                  fileIdx: changes.fileIdx,
                  files: changes.files,
                  fold: changes.fold,
                  order: changes.order,
                  setFilePath: changes.setFilePath,
                  st: changes.st,
                  stErr: changes.stErr,
                  toggleFold: changes.toggleFold,
                  vs: changes.vs,
                  lift: prompts.lift,
                  cur: nav.cur,
                  focus: nav.focus,
                  focusOn: nav.focusOn,
                  mainRef: nav.mainRef,
                })
              : scriptsView({
                  at,
                  port,
                  lines,
                  mainW,
                  list: scripts.list,
                  logs: scripts.logs,
                  scriptIdx: scripts.scriptIdx,
                  scriptName: scripts.scriptName,
                  scriptsErr: scripts.scriptsErr,
                  scriptsKey: scripts.scriptsKey,
                  lift: prompts.lift,
                  focus: nav.focus,
                  mainRef: nav.mainRef,
                  pickScript: keys.pickScript,
                })),
        }
  const { bang, plan } = comp,
    { pct, below, lineRef } = scroll
  const mainOn = focus !== 'ws'
  const line = (lineRef.current = mainOn ? C.accent : C.dim)
  const glow = bang ? C.shell : plan ? C.plan : C.accent // the composer's frame while typing
  const foot = footBorder(
    scroll.finding
      ? `${t('chat.findingMatch')} esc`
      : pct === undefined || view !== 'chats'
        ? ''
        : pct
          ? `${pct}%`
          : t('tui.scrollTop'),
    below && view === 'chats' ? `${t('tui.newBelow', { n: below })} · M-G` : '',
    mainW,
  )
  const crumb = chatsHead({ at: nav.at, bot: chat.bot, cur: nav.cur }) // the chats layout, a bot: no chat tabs
  const head = (mainOn ? '» ' : '') + (crumb?.head ?? ''),
    info = crumb ? crumb.info : shown.title
  const { popup, keysHint } = popupView({
    cols,
    menuItems,
    facScreen: (p) => {
      const sel = selAt(p, menuItems(p)),
        l = factoryLayout(
          {
            fac: factory.fac,
            fv: p.fv,
            boss: p.boss,
            all: p.unfold,
            cols,
            lines,
            now: Date.now(),
            sel: menuItems(p)[sel]?.id,
          },
          { connectedHosts, findProject, sessionsOf },
        )
      return { rows: l.rows.map((x) => paint(x, l.order[sel]?.id)), stopped: l.stopped }
    },
    facMetrics: () => metricsLines(metricsOf(factory.fac, factory.met, (h, id) => findProject(h, id)?.name ?? id)),
    lines,
    syntax,
    slashRows: slashMenu,
    modelTarget: loadout.modelTarget,
    slotLabel: loadout.slotLabel,
    ctx: nav.ctx,
    cur: nav.cur,
    docRef: nav.docRef,
    pop: nav.pop,
    setPop: nav.setPop,
    prView: wsOps.prView,
    press: keys.press,
    taskRows: running.taskRows,
    taskIdx: running.taskIdx,
    head: running.head,
    task: running.task,
    taskKey: running.taskKey,
    taskOut: running.taskOut,
    mainW,
    ended: running.ended,
    apReq: prompts.apReq,
    pendList: prompts.pendList,
    posts: board.posts,
    items: board.items,
    views: board.views,
    target: board.target,
    channels: board.channels,
    formFields: form.formFields,
    formPrompt: form.formPrompt,
    submitForm: form.submitForm,
    slashList: slash.slashList,
    mentionList: slash.mentionList,
    slashErr: comp.slashErr,
  })
  const { approval, status } = statusView({
    keysHint,
    slashList: slash.slashList,
    cols,
    apMore: prompts.apMore,
    apReq: prompts.apReq,
    apRow: prompts.apRow,
    asking: prompts.asking,
    qRef: prompts.qRef,
    questing: prompts.questing,
    next: prompts.next,
    waiting: prompts.waiting,
    also: nav.also,
    ctx: nav.ctx,
    cur: nav.cur,
    filter: nav.filter,
    focus: nav.focus,
    pop: nav.pop,
    setFilter: nav.setFilter,
    view: nav.view,
    pending: chat.pending,
    quest: chat.quest,
    thePlan: chat.thePlan,
    live: act.live,
    onFilter: keys.onFilter,
  })
  if (pane.at) return termView(pane.at, pane)
  return frameView({
    sideW,
    lines,
    tabbed: shown.tabbed,
    mainW,
    head,
    info,
    mainOn,
    line,
    body: shown.body,
    composer: shown.composer,
    typed: shown.typed,
    glow,
    foot,
    segs: shown.segs,
    slash: shown.slash,
    title: `${head}${info}`,
    approval,
    status,
    popup,
    // its notes link: an app link, never through a host
    upbox: updateBox(
      { update: selfUp.update },
      { selfUpdate: away.selfUpdate, copyOut, openLink: (u) => links.openLink(u, 'app') },
    ),
    at: nav.at,
    chats: crumb ? [] : nav.chats,
    cur: nav.cur,
    filter: nav.filter,
    focus: nav.focus,
    popRef: nav.popRef,
    tabTo: nav.tabTo,
    view: nav.view,
    wsCur: nav.wsCur,
    wsList: nav.wsList,
    list: scripts.list,
    files: changes.files,
    ACT: act.ACT,
    lift: prompts.lift,
    pickRow: keys.pickRow,
    frameRef: scroll.frameRef,
    onEdge: scroll.onEdge,
    toBottom: scroll.toBottom,
  })
}
