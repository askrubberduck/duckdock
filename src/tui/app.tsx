import { SyntaxStyle } from '@opentui/core'
import { useRenderer, useTerminalDimensions } from '@opentui/react'
import pierreDark from '@pierre/theme/themes/pierre-dark.json'
import { useSyncExternalStore, useMemo, useEffect } from 'react'

import { archiveRoot, type ArchiveRunner } from '../client/archive-run.ts'
import { useArtifacts } from '../client/artifacts.ts'
import { sentRefs } from '../client/complete.ts'
import { journal } from '../client/decisions.ts'
import { removeHost, unlistHost } from '../client/hub.ts'
import { kitSource } from '../client/kit-look.ts'
import { useLastOpen, type LastStore } from '../client/last.ts'
import {
  dockCopied,
  readDock,
  readHostBrowser,
  readLabs,
  readLang,
  readOpenGitLinks,
  readOpenLinks,
  readTips,
  tuiLang,
  writeLinks,
  writeStatusLine,
} from '../client/prefs.ts'
import { useHostReads, useListReads, usePorts, useScriptPorts } from '../client/scope.ts'
import { openHit, type MsgRow } from '../client/search.ts'
import {
  subscribe,
  getVersion,
  fuzzy,
  wsLabel,
  state,
  dockHub,
  notify,
  notifyAct,
  key,
  type ChatPlace,
} from '../client/store.ts'
import { type Client } from '../client/types.ts'
import { useListsPoll } from '../client/use-lists-poll.ts'
import { useMessageSearch } from '../client/use-search.ts'
import { setLang, t } from '../i18n/index.ts'
import type { Project, ProjectId } from '../protocol.ts'
import { type panel } from '../serve/panel.ts'
import { type Tickets } from '../tickets.ts'
import { chatActs } from './acts-chat.ts'
import { navActs } from './acts-nav.ts'
import { wsActs } from './acts-ws.ts'
import { acts } from './acts.ts'
import { useAddProject } from './hooks/use-add-project.ts'
import { useArchiveHub } from './hooks/use-archive-hub.ts'
import { useArtView } from './hooks/use-art-view.ts'
import { useAway } from './hooks/use-away.ts'
import { useBoard } from './hooks/use-board.ts'
import { useChanges } from './hooks/use-changes.ts'
import { useChat } from './hooks/use-chat.ts'
import { useComposer } from './hooks/use-composer.ts'
import { useDevices } from './hooks/use-devices.ts'
import { useFactorySettings } from './hooks/use-factory-settings.ts'
import { useFactory } from './hooks/use-factory.ts'
import { useForm } from './hooks/use-form.tsx'
import { useHostInfo } from './hooks/use-host-info.ts'
import { useHostKeep } from './hooks/use-host-keep.ts'
import { useKeys } from './hooks/use-keys.ts'
import { useKits } from './hooks/use-kits.ts'
import { useLastChat } from './hooks/use-last-chat.ts'
import { useLinks } from './hooks/use-links.ts'
import { useLoadout } from './hooks/use-loadout.ts'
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
import { useTermPane } from './hooks/use-term-pane.ts'
import { useTickets } from './hooks/use-tickets.ts'
import { useTitle } from './hooks/use-title.ts'
import { useTrust } from './hooks/use-trust.ts'
import { useVault } from './hooks/use-vault.ts'
import { useWsOps } from './hooks/use-ws-ops.ts'
import { accountsItems } from './items/accounts.ts'
import { archiveItems } from './items/archive.ts'
import { boardFeedW, boardItems, filterOf, sessionsOf } from './items/board.ts'
import { todoItems, findingItems, turnItems } from './items/chat.ts'
import { checkItems } from './items/checks.ts'
import { cloneItems } from './items/clone.ts'
import { devicesItems } from './items/devices.ts'
import { dirItems } from './items/dirs.ts'
import { metricsLines, metricsOf } from './items/factory-metrics.ts'
import { factorySettingsItems, modelPickItems } from './items/factory-settings.ts'
import { factoryItems, factoryLayout, paint, screenOf } from './items/factory.ts'
import { groupsItems } from './items/groups.ts'
import { kitsItems } from './items/kits.ts'
import { labsItems } from './items/labs.ts'
import { modelItems } from './items/models.ts'
import { newChatItems } from './items/new-chat.ts'
import { newProjectItems } from './items/new-project.ts'
import { newWsItems } from './items/new-ws.ts'
import { decisionItems, paletteItems } from './items/palette.ts'
import { permissionItems, subchatItems } from './items/permissions.ts'
import { type Pop, type Item, underHead } from './items/pop.ts'
import { prefsItems } from './items/prefs.ts'
import { queueItems } from './items/queue.ts'
import { searchItems, messageRows } from './items/search.ts'
import { statusLineItems } from './items/statusline.ts'
import { ticketItems } from './items/tickets.ts'
import { trustItems } from './items/trust.ts'
import { usageItems } from './items/usage.ts'
import { envItems } from './items/vault.ts'
import { sideCols, footBorder, selAt, SEP, statusSegs } from './keys.ts'
import { wsId, run, connectedHosts, findProject } from './nav.ts'
import { pasteActs } from './paste.ts'
import { popKeys } from './pop-keys.ts'
import { chatsHead, composerView, statusInput, transcriptView } from './screen/chat.tsx'
import { frameView } from './screen/frame.tsx'
import { wsView, changesView, scriptsView } from './screen/lists.tsx'
import { popupView } from './screen/popups.tsx'
import { slashRows } from './screen/slash.tsx'
import { statusView } from './screen/status.tsx'
import { termView } from './screen/term.tsx'
import { updateBox } from './screen/update.tsx'
import { type synced } from './synced.ts'
import { viewsLab } from './views-lab.ts'
import { C } from './views.tsx'

// Code colors: the desktop's Shiki theme (pierre-dark), the first tokenColors rule naming the scope.
const shiki = (scope: string) => {
  const fg = pierreDark.tokenColors.find((r) => ([] as string[]).concat(r.scope ?? []).includes(scope))?.settings
    .foreground
  if (!fg) throw new Error(`pierre-dark: no color for ${scope}`)
  return fg
}
const CODE = {
  keyword: shiki('keyword'),
  string: shiki('string'),
  comment: shiki('comment'),
  number: shiki('constant.numeric'),
  constant: shiki('constant'),
  function: shiki('entity.name.function'),
  type: shiki('entity.name.type'),
  operator: shiki('keyword.operator'),
}

// What App reads from its boot (main.tsx; app-harness.tsx in tests): the client, the trackers, the shared seen marks and
// drafts, the last-open store, the /log activity and its logger, the /devices panel, the clipboard, /archive's runner.
type AppDeps = {
  client: Client
  tickets: Tickets
  shared: ReturnType<typeof synced>
  lastStore: LastStore
  activity: string[]
  logActivity: (line: string) => void
  remotePanel: ReturnType<typeof panel>
  copyOut: (s: string) => void
  archive: Pick<ArchiveRunner, 'now' | 'status' | 'restore'>
}

// The TUI: App composes the hooks (src/tui/hooks/), each one concern's state, effects and actions, in the order their
// effects run; the menus' rows come from the builders (src/tui/items/), the screen from src/tui/screen/.
export function App({ deps }: { deps: AppDeps }) {
  const { client, tickets, shared, lastStore, activity, logActivity, remotePanel, copyOut, archive } = deps,
    savedDrafts = shared.drafts
  useSyncExternalStore(subscribe, getVersion)
  useHostReads() // the menus' builders peek the hosts' answers
  useListReads() // and the PR and ticket listings
  const r = useRenderer()
  const { width: cols, height: lines } = useTerminalDimensions()
  const call: Client['call'] = (host, m, p) => client.call(host, m, p)
  const nav = useNav()
  // The message search of the palette (its best hits) and of the full list (ctrl+f, /search): their queries.
  const qOf = (kind: string) => (nav.pop?.k === 'menu' && nav.pop.kind === kind ? nav.pop.q : '')
  const palHits = useMessageSearch(call, 'best', qOf('palette')),
    allHits = useMessageSearch(call, 'recent', qOf('search'))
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
  useScriptPorts(notifyAct, (url, host) => links.openLink(url, 'host', host)) // a script began to listen
  usePorts(nav.cur?.host.name, nav.cur?.session.workspace.id) // the open chat's host's: the palette's items render with them
  useLastChat({
    at: nav.at,
    chats: nav.chats,
    cur: nav.cur,
    lastChat: nav.lastChat,
    pickWs: nav.pickWs,
    wsCur: nav.wsCur,
  })
  const views = viewsLab({ call, cur: nav.cur, setPop: nav.setPop, openLink: links.openLink })
  // Diff highlighting: OpenTUI's bundled tree-sitter grammars (js/ts/tsx/markdown/zig); other files get +/- colors and plain C.text.
  const syntax = useMemo(
    () =>
      SyntaxStyle.fromStyles(
        {
          default: { fg: C.text },
          keyword: { fg: CODE.keyword },
          string: { fg: CODE.string },
          comment: { fg: CODE.comment, italic: true },
          number: { fg: CODE.number },
          boolean: { fg: CODE.number },
          constant: { fg: CODE.constant },
          function: { fg: CODE.function },
          type: { fg: CODE.type },
          operator: { fg: CODE.operator },
          // Markdown: a scope falls back only to its first segment ("markup"), so the dotted ones are spelled out.
          ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`markup.heading.${n}`, { fg: C.bright, bold: true }])),
          'markup.heading': { bold: true }, // a table's header row
          'markup.strong': { bold: true },
          'markup.italic': { italic: true },
          'markup.raw': { fg: C.ok },
          'markup.raw.block': { fg: C.ok },
          'markup.link': { fg: C.link, underline: true },
          'markup.link.url': { fg: C.link, underline: true },
          'markup.link.label': { fg: C.link, underline: true }, // a ticket key (md.ts ticketMd), a [label](url)
          'markup.list': { fg: C.dim },
          'markup.quote': { fg: C.dim, italic: true },
        },
        r.nativeScene,
      ),
    [r],
  )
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
  const covered = away.away || !!pane.at // the chat is not on screen
  const selfUp = useSelfUpdate({ selfUpdate: away.selfUpdate, away: away.away })
  const seen = useSeen({ cur: nav.cur, focus: nav.focus, pop: nav.pop, view: nav.view, away: covered })
  const title = useTitle({ r, away: away.away, covered, cur: nav.cur, pop: nav.pop, view: nav.view })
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
  const running = useRunning({ call, at: nav.at, cur: nav.cur, pop: nav.pop, setPop: nav.setPop, evs: chat.evs })
  const prompts = usePrompts({
    call,
    pending: chat.pending,
    quest: chat.quest,
    thePlan: chat.thePlan,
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
  useListsPoll(client, (o) => tickets.list(o), !away.away)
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
  const trust = useTrust({ call, at: nav.at, pop: nav.pop, view: nav.view })
  usePopsGone({
    cur: nav.cur,
    pop: nav.pop,
    setPop: nav.setPop,
    approveAt: prompts.approveAt,
    pendList: prompts.pendList,
  })
  const loadout = useLoadout({
    logActivity,
    call,
    bell: title.bell,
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
    viewsOn: views.viewsOn,
    asking: prompts.asking,
    questing: prompts.questing,
  })
  const { at, cur, pop, setPop, pickChat, setWsPick, ctx, also, view, focus } = nav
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
    offLab: slash.offLab,
    at: nav.at,
    focusRef: nav.focusRef,
    pickWs: nav.pickWs,
    setPop: nav.setPop,
    setWsPick: nav.setWsPick,
    view: nav.view,
    gitBusy: changes.gitBusy,
    setDiffTick: changes.setDiffTick,
    setGitBusy: changes.setGitBusy,
    setWsStatus: changes.setWsStatus,
    st: changes.st,
    late: { act: () => act.ACT },
  })
  const factory = useFactory({ call, client, tickets, pop: nav.pop, viewSaid: views.viewSaid, viewsOn: views.viewsOn })
  const facSettings = useFactorySettings({ call, client, pop: nav.pop, setPop: nav.setPop })
  const devices = useDevices({
    remotePanel,
    open: nav.pop?.k === 'menu' && (nav.pop.kind === 'devices' || nav.pop.kind === 'wherePick'),
  })
  const archiveHub = useArchiveHub({
    call,
    hub: dockHub(),
    open: nav.pop?.k === 'menu' && nav.pop.kind === 'archive' && readDock()?.archive?.to === 'hub',
    restoreOps: {
      restore: archive.restore,
      workspaces: (h) => client.call(h, 'workspace.list', {}),
      rekey: shared.rekey,
      removeHost: (h) => removeHost(client, h, () => (process.env.DUCKDOCK_MOCK ? Promise.resolve() : unlistHost(h))),
    },
  })
  const kits = useKits({
    call,
    client,
    open: nav.pop?.k === 'menu' && (nav.pop.kind === 'kits' || nav.pop.kind === 'groups'),
    suspended: away.suspended,
  })
  const vault = useVault({
    call,
    client,
    open: nav.pop?.k === 'menu' && (nav.pop.kind === 'env' || nav.pop.kind === 'groups'),
    hosts: state.hosts.filter((h) => h.connected).map((h) => h.name),
  })
  const perms = usePermissions({
    call,
    hosts: state.hosts,
    open: nav.pop?.k === 'menu' && (nav.pop.kind === 'permissions' || nav.pop.kind === 'subchats'),
    dock: facSettings.dock,
  })
  const hostKeep = useHostKeep({
    call,
    hosts: state.hosts.filter((h) => h.connected).map((h) => h.name),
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
    focusOn: nav.focusOn,
    pop: nav.pop,
    setWsPick: nav.setWsPick,
    openForm: form.openForm,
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
    atts: comp.atts,
    drafts: comp.drafts,
  })
  const actsChat = chatActs({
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
    wsViews: views.wsViews,
    approveAt: prompts.approveAt,
    next: prompts.next,
    compose: comp.compose,
    drafts: comp.drafts,
    inputRef: comp.inputRef,
    onText: comp.onText,
    setDraft: comp.setDraft,
    setAsideTo: comp.setAsideTo,
  })
  const actsWs = wsActs({
    call,
    openArts: artView.openArts,
    commentArt: artView.commentArt,
    client,
    tickets,
    alsoOf: nav.alsoOf,
    at: nav.at,
    cur: nav.cur,
    focusRef: nav.focusRef,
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
    setKeep: host.setKeep,
    keep: host.keep,
    group: host.group,
    setGroup: host.setGroup,
    blocked: host.blocked,
    setBlocked: host.setBlocked,
    sys: host.sys,
    mcp: host.mcp,
    mcpOpen: host.mcpOpen,
    setMcpOpen: host.setMcpOpen,
    procs: host.procs,
    setProcs: host.setProcs,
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
  const { hostRows, helpRows } = act
  // n's rows: its source's (items/new-ws.ts); a ticket's are T's. A new chat's (chat): each pick opens the new-chat
  // form there (start), the workspace made as the chat starts. newChat: n's Where in the chats layout.
  const newWsMenu = (m: Extract<Pop, { k: 'menu' }>): Item[] => {
    const host = m.host!,
      p = findProject(host, m.project!)
    if (!p) return []
    if (m.kind === 'newChat') return newChatMenu(host, p, m.chat)
    const start = startIn(host, p.id),
      fromTicket: typeof tk.fromTicket = m.chat ? (h, p, x, b) => tk.fromTicket(h, p, x, b, start) : tk.fromTicket
    return newWsItems(
      {
        host,
        p,
        src: m.src ?? 'new',
        q: m.q,
        branches: nws.branchesOf(host, p.id),
        tickets:
          m.src === 'ticket'
            ? ticketItems({ host, id: p.id }, { run, setPop, fromTicket, showTicket: tk.showTicket })
            : [],
      },
      m.chat
        ? {
            create: (v) =>
              start(
                { k: 'create', params: v },
                `${t('newChat.newWs')} ${v.branch ?? v.name ?? (v.pr ? `#${v.pr}` : '')}`.trim(),
              ),
            open: (w) => start({ k: 'workspace', id: w.id }, wsLabel(w)),
          }
        : { create: (v) => nws.create(host, p, v), open: (w) => nws.open(host, w) },
    )
  }
  // The new-chat form at a place of the project's (the chats layout's n), sent through startChat.
  const startIn = (host: string, project: ProjectId) => (at: ChatPlace, label: string, prompt?: string) =>
    form.openForm('new', undefined, prompt, { host, project, at, label })
  // n in a git project of the chats layout: where the chat runs (items/new-chat.ts); its Workspace… lists theirs (list).
  const newChatMenu = (host: string, p: Project, list?: boolean): Item[] => {
    const go = { host, project: p.id, q: '', idx: 0 }
    return newChatItems(
      { host, p, ...(list && { list }) },
      {
        start: startIn(host, p.id),
        pickWs: () => setPop({ k: 'menu', kind: 'newChat', ...go, chat: true, title: t('newChat.ws') }),
        newWs: () => setPop({ k: 'menu', kind: 'newWs', ...go, src: 'new', chat: true }),
      },
    )
  }
  // A menu's rows, from its builder, filtered by its query.
  const menuItems = (m: Extract<Pop, { k: 'menu' }>): Item[] =>
    m.kind === 'add'
      ? m.mode === 'clone'
        ? cloneItems(
            { m, repos: addp.reposOf(m), projects: state.hosts.find((h) => h.name === m.host)?.projects ?? [] },
            { pick: addp.pick },
          )
        : m.mode === 'new'
          ? newProjectItems({ m, repos: addp.reposOf(m) }, { create: addp.create, editRoot: addp.editRoot, setPop })
          : dirItems({ m, dirs: addp.dirs }, { setPop, addProject: addp.addProject, newFolder: addp.newFolder })
      : m.kind === 'board'
        ? boardItems(
            {
              posts: board.posts,
              filter: filterOf(m),
              muted: board.muted,
              sessions: sessionsOf(m.host!),
              w: boardFeedW(cols),
              ...(board.where && { where: board.where }),
            },
            { view: board.view },
          )
        : m.kind === 'palette'
          ? paletteItems(
              {
                q: m.q,
                ctx,
                also,
                evs: chat.evs,
                cur,
                now: Date.now(),
                live: act.live,
                msgs: messageRows(palHits.found, {
                  open: openMsg,
                  all: () =>
                    setPop({ k: 'menu', kind: 'search', q: m.q, idx: 0, title: t('cmd.searchMessages'), up: m }),
                  now: Date.now(),
                }),
              },
              {
                ACT: act.ACT,
                setFilter: nav.setFilter,
                tabTo: nav.tabTo,
                pickWs: nav.pickWs,
                focusOn: nav.focusOn,
                dump: actsChat.dump,
                viewsOf: views.viewsOf,
                openP: views.openP,
                rebuildP: views.rebuildP,
                unlisted: slash.unlisted,
                desc: slash.desc,
                slashRun: wsOps.slashRun,
                openLink: (u) => links.openLink(u, 'host'),
                mcp: (x) =>
                  void (x.state === 'auth'
                    ? away.mcpLogin(cur!.host.name, cur!.session, x.name)
                    : run(call(cur!.host.name, 'session.mcpRestart', { session: cur!.session.id, server: x.name }))),
                decisions: () =>
                  void run(
                    journal(call, connectedHosts()).then((rows) =>
                      setPop({
                        k: 'menu',
                        kind: 'decisions',
                        q: '',
                        idx: 0,
                        title: t('cmd.decisions'),
                        rows: decisionItems(rows, (h, id) => findProject(h, id)?.name ?? id),
                      }),
                    ),
                  ),
              },
            )
          : (m.kind === 'search'
              ? searchItems(allHits.found, { open: openMsg, now: Date.now() })
              : m.kind === 'help'
                ? helpRows()
                : m.kind === 'models'
                  ? modelItems(
                      { back: m.back, cur, slots: loadout.slots },
                      {
                        call,
                        run,
                        modelTarget: loadout.modelTarget,
                        slotLabel: loadout.slotLabel,
                        setModel: loadout.setModel,
                        setOptionInForm: loadout.setOptionInForm,
                      },
                    )
                  : m.kind === 'checks'
                    ? checkItems({ prView: wsOps.prView }, { openLink: links.openLink })
                    : m.kind === 'host'
                      ? hostRows(m.host!)
                      : m.kind === 'usage'
                        ? usageItems(
                            { cur, usage: host.usage, uKey: host.uKey, now: Date.now() },
                            { setPop, call, run },
                          )
                        : m.kind === 'todos'
                          ? todoItems({ cur })
                          : m.kind === 'findings'
                            ? findingItems(
                                { evs: chat.evs },
                                { setFilePath: changes.setFilePath, focusOn: nav.focusOn },
                              )
                            : m.kind === 'turns'
                              ? turnItems(
                                  { how: m.how!, cur, evs: chat.evs, now: Date.now() },
                                  { review: actsChat.review, setPop, call, run, pickChat, copyTo: actsChat.copyTo },
                                )
                              : m.kind === 'trust'
                                ? trustItems(
                                    {
                                      host: m.host!,
                                      project: m.project!,
                                      trustV: trust.trustV,
                                      now: Date.now(),
                                      arts: loadout.artsLab,
                                      tasks: readLabs().some((x) => x === 'tasks' || x === 'factory'),
                                    },
                                    { call, run, setPop, loadTrust: trust.loadTrust },
                                  )
                                : m.kind === 'tickets'
                                  ? ticketItems(
                                      { host: m.host!, id: m.project! },
                                      { run, setPop, fromTicket: tk.fromTicket, showTicket: tk.showTicket },
                                    )
                                  : m.kind === 'newWs' || m.kind === 'newChat'
                                    ? newWsMenu(m)
                                    : m.kind === 'factory'
                                      ? factoryItems(
                                          {
                                            fac: factory.fac,
                                            fv: m.fv,
                                            cols,
                                            lines,
                                            now: Date.now(),
                                            sel: m.sel,
                                          },
                                          {
                                            setPop,
                                            call,
                                            run,
                                            tabTo: nav.tabTo,
                                            changesOf: (h, w) => (nav.pickWs(wsId(h, w)), nav.focusOn('changes')),
                                            connectedHosts,
                                            findProject,
                                            sessionsOf,
                                            showTicket: tk.showTicket,
                                            viewsOf: views.viewsOf,
                                            openView: views.openView,
                                            viewsPop: views.viewsPop,
                                            rebuildView: views.rebuildView,
                                          },
                                        )
                                      : m.kind === 'facSettings'
                                        ? factorySettingsItems(
                                            {
                                              host: m.host!,
                                              providers: [],
                                              slots: loadout.slots,
                                              ...(facSettings.fs?.host === m.host && facSettings.fs),
                                              projects: facSettings.projectsOf(m.host!),
                                            },
                                            {
                                              call,
                                              run,
                                              setPop,
                                              clock: Date.now,
                                              load: (p, app, repo) => facSettings.load(m.host!, p, app, repo),
                                              dock: facSettings.dock,
                                            },
                                          )
                                        : m.kind === 'modelPick'
                                          ? modelPickItems(
                                              { host: m.host!, project: m.project, q: m.q, pop: m },
                                              { call, run, setPop },
                                            )
                                          : m.kind === 'labs'
                                            ? labsItems({ on: readLabs(), copy: dockCopied() }, { setPop })
                                            : m.kind === 'statusline'
                                              ? statusLineItems(
                                                  {
                                                    on: loadout.statusFields,
                                                    sample: (f) =>
                                                      nav.cur
                                                        ? statusSegs(
                                                            {
                                                              ...statusInput(
                                                                nav.cur,
                                                                nav.cur.session.model,
                                                                nav.cur.session.effort ?? '',
                                                                host.usage[host.uKey!]?.windows ?? [],
                                                              ),
                                                              fields: [f],
                                                            },
                                                            Infinity,
                                                          )
                                                            .map((x) => x.text)
                                                            .join(SEP)
                                                        : '',
                                                  },
                                                  {
                                                    set: (f) => (writeStatusLine(f), loadout.setStatusFields(f)),
                                                  },
                                                )
                                              : m.kind === 'prefs'
                                                ? prefsItems(
                                                    {
                                                      lang: readLang(),
                                                      tips: readTips(),
                                                      openLinks: readOpenLinks(),
                                                      openGitLinks: readOpenGitLinks(),
                                                      host: readHostBrowser(),
                                                      browsers: m.browsers ?? [],
                                                      envLang: process.env.DUCKDOCK_LANG,
                                                      dock: host.dock,
                                                      groupSteps: chat.groupSteps,
                                                      arts: readLabs().includes('artifacts'),
                                                    },
                                                    {
                                                      setPop,
                                                      write: writeLinks,
                                                      lang: () => setLang(tuiLang()),
                                                      run,
                                                      saveDock: facSettings.saveDock,
                                                    },
                                                  )
                                                : m.kind === 'accounts'
                                                  ? accountsItems(
                                                      {
                                                        usage: host.usage,
                                                        hosts: state.hosts,
                                                        now: Date.now(),
                                                        limits: { dock: host.limitDock, host: host.limitHosts },
                                                      },
                                                      {
                                                        call,
                                                        run,
                                                        setPop,
                                                        saveDock: (limitMode) =>
                                                          facSettings.dock({ limitMode }).then(host.loadLimitDock),
                                                        reloadLimits: host.loadLimitHost,
                                                      },
                                                    )
                                                  : m.kind === 'devices'
                                                    ? devicesItems(
                                                        {
                                                          devList: devices.devList,
                                                          access: devices.access,
                                                          moving: devices.moving,
                                                          remotePanel,
                                                          now: Date.now(),
                                                        },
                                                        {
                                                          clock: Date.now,
                                                          setPop,
                                                          setAccess: devices.setAccess,
                                                          setMoving: devices.setMoving,
                                                          refreshDevices: devices.refreshDevices,
                                                          connectedHosts,
                                                          openLink: (u) => links.openLink(u, 'app'),
                                                          copyOut,
                                                        },
                                                      )
                                                    : m.kind === 'permissions'
                                                      ? permissionItems(
                                                          {
                                                            hosts: state.hosts,
                                                            rules: perms.rules,
                                                            all: perms.all,
                                                          },
                                                          {
                                                            save: perms.save,
                                                            review: perms.review,
                                                            codexServer: perms.codexServer,
                                                            agentRounds: perms.agentRounds,
                                                            say: notify,
                                                            clock: Date.now,
                                                            run,
                                                            setPop,
                                                          },
                                                        )
                                                      : m.kind === 'subchats'
                                                        ? subchatItems(
                                                            {
                                                              hosts: state.hosts,
                                                              rules: perms.rules,
                                                              all: perms.all,
                                                              tasks: readLabs().some(
                                                                (x) => x === 'tasks' || x === 'factory',
                                                              ),
                                                            },
                                                            { write: perms.write, run, setPop },
                                                          )
                                                        : m.kind === 'archive'
                                                          ? archiveItems(
                                                              {
                                                                s: readDock()?.archive,
                                                                hosts: state.hosts,
                                                                status: archive.status().hosts,
                                                                hub: dockHub(),
                                                                onHub: archiveHub.onHub,
                                                                root: archiveRoot(readDock()?.archive),
                                                                now: Date.now(),
                                                                restoring: archiveHub.restoring,
                                                                app: readDock(),
                                                                own: hostKeep.own,
                                                              },
                                                              {
                                                                now: archive.now,
                                                                hubNow: archiveHub.hubNow,
                                                                dock: facSettings.dock,
                                                                restore: archiveHub.restore,
                                                                setHost: hostKeep.setHost,
                                                                clock: Date.now,
                                                                run,
                                                                setPop,
                                                              },
                                                            )
                                                          : m.kind === 'env'
                                                            ? envItems(
                                                                {
                                                                  source: kitSource() ?? '…',
                                                                  v: vault.v,
                                                                  err: vault.err,
                                                                  st: vault.st,
                                                                  hosts: state.hosts,
                                                                  groups: vault.groups,
                                                                  group: vault.group,
                                                                  copy: vault.copy,
                                                                  views: vault.views,
                                                                  secrets: vault.secrets,
                                                                  lab: readLabs().includes('vault'),
                                                                },
                                                                {
                                                                  setEnv: vault.setEnv,
                                                                  setOwnSecret: vault.setOwnSecret,
                                                                  write: vault.write,
                                                                  addFile: vault.addFile,
                                                                  assign: vault.assign,
                                                                  remove: vault.remove,
                                                                  take: vault.take,
                                                                  keep: vault.keep,
                                                                  clock: Date.now,
                                                                  run,
                                                                  setPop,
                                                                },
                                                              )
                                                            : m.kind === 'kits'
                                                              ? kitsItems(
                                                                  {
                                                                    source: kitSource() ?? '…',
                                                                    lib: kits.lib,
                                                                    moves: kits.moves,
                                                                    have: kits.have,
                                                                    hosts: state.hosts,
                                                                    groups: kits.groups,
                                                                    group: kits.group,
                                                                  },
                                                                  {
                                                                    assign: kits.assign,
                                                                    setDir: kits.setDir,
                                                                    remove: kits.remove,
                                                                    resolve: kits.resolve,
                                                                    importFile: kits.importFile,
                                                                    exportFile: kits.exportFile,
                                                                    capture: kits.capture,
                                                                    agent: () => form.openKitForm(kitSource()),
                                                                    editShell: kits.editShell,
                                                                    edit: (k) =>
                                                                      kits.edit(k, {
                                                                        note: (x) => notify(x),
                                                                        clock: Date.now,
                                                                        run,
                                                                        setPop,
                                                                      }),
                                                                    note: (text) => notify(text),
                                                                    review: kits.review,
                                                                    approve: kits.approve,
                                                                    rerun: kits.rerun,
                                                                    log: kits.log,
                                                                    term: kits.term,
                                                                    answer: kits.answer,
                                                                    fresh: kits.fresh,
                                                                    stop: kits.stop,
                                                                    clock: Date.now,
                                                                    run,
                                                                    setPop,
                                                                  },
                                                                )
                                                              : m.kind === 'groups'
                                                                ? groupsItems(
                                                                    {
                                                                      groups: kits.groups,
                                                                      group: kits.group,
                                                                      kits: kits.lib?.kits ?? [],
                                                                      entries: vault.v?.entries ?? [],
                                                                    },
                                                                    {
                                                                      put: kits.groupPut,
                                                                      remove: kits.groupDelete,
                                                                      clock: Date.now,
                                                                      run,
                                                                      setPop,
                                                                    },
                                                                  )
                                                                : m.kind === 'queue'
                                                                  ? queueItems(
                                                                      { cur: nav.cur },
                                                                      { act: actsChat.queueAct },
                                                                    )
                                                                  : m.kind === 'statuses'
                                                                      || m.kind === 'views'
                                                                      || m.kind === 'decisions'
                                                                      || m.kind === 'subs'
                                                                      || m.kind === 'arts'
                                                                      || m.kind === 'kitEdit'
                                                                      || m.kind === 'kitSec'
                                                                      || m.kind === 'kitPick'
                                                                      || m.kind === 'usageLimit'
                                                                      || m.kind === 'wherePick'
                                                                    ? (m.rows ?? [])
                                                                    : activity.map((a): Item => ({
                                                                        left: a,
                                                                        right: '',
                                                                      }))
            )
              .filter((x) => x.head || x.sticky || fuzzy(m.q.toLowerCase(), `${x.left} ${x.right}`.toLowerCase()))
              .filter(underHead)
  // The full list: the selection on its last row loads the next page.
  useEffect(() => {
    if (pop?.k !== 'menu' || pop.kind !== 'search' || !allHits.found.more) return
    if (selAt(pop, menuItems(pop)) >= menuItems(pop).length - 1) void allHits.more()
  })
  // /factory: the row shown selected is held by its id from the first render it appears in (opened, filtered, loaded).
  useEffect(() => {
    if (pop?.k !== 'menu' || pop.kind !== 'factory' || pop.sel !== undefined) return
    const id = menuItems(pop)[pop.idx]?.id
    if (id) setPop((m) => (m === pop ? { ...m, sel: id } : m)) // a key in the same burst wins
  })

  // A menu with a current value (the models' ✓): its row selected while nothing is typed or picked.
  useEffect(() => {
    if (pop?.k !== 'menu' || pop.sel !== undefined || pop.q) return
    const id = menuItems(pop).find((x) => x.cur)?.id
    if (id) setPop((m) => (m === pop ? { ...m, sel: id } : m))
  })

  // The board: the newest post selected when it opens (or its filter or a post of the human's changes it).
  useEffect(() => {
    if (pop?.k !== 'menu' || pop.kind !== 'board' || pop.sel !== undefined) return
    const id = menuItems(pop).at(-1)?.id
    if (id) setPop((m) => (m === pop ? { ...m, sel: id } : m))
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
    pickChat: nav.pickChat,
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
    attsRef: comp.attsRef,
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
            pending: chat.pending,
            quest: chat.quest,
            thePlan: chat.thePlan,
            openRun: running.openRun,
            runLines: running.runLines,
            atts: comp.atts,
            bang: comp.bang,
            drafts: comp.drafts,
            inRows: comp.inRows,
            inputRef: comp.inputRef,
            onText: comp.onText,
            plan: comp.plan,
            quotes: comp.quotes,
            quoteSel: quoteSel.sel,
            slashErr: comp.slashErr,
            submit: comp.submit,
            sending: comp.sending,
            pendingSends: comp.pendingSends,
            asideTo: comp.asideTo,
            lostHere: actsChat.lostHere,
            openQueue: actsChat.openQueue,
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
            pending: chat.pending,
            quest: chat.quest,
            started: chat.started,
            toggleStep: chat.toggleStep,
            unsent: chat.unsent,
            pendingSends: comp.pendingSends,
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
                gitBusy: changes.gitBusy,
                st: changes.st,
                statusKey: changes.statusKey,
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
    below && view === 'chats' ? t('tui.newBelow', { n: below }) : '',
    mainW,
  )
  const crumb = chatsHead({ at: nav.at, cur: nav.cur }) // the chats layout: no chat tabs
  const head = (mainOn ? '» ' : '') + (crumb?.head ?? ''),
    info = crumb ? crumb.info : shown.title
  const { popup, keysHint } = popupView({
    cols,
    menuItems,
    facScreen: (p) => {
      const sel = selAt(p, menuItems(p)),
        l = factoryLayout(
          { fac: factory.fac, fv: p.fv, cols, lines, now: Date.now(), sel: menuItems(p)[sel]?.id },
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
