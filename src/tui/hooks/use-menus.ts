import { useEffect } from 'react'

import { archiveRoot } from '../../client/archive-run.ts'
import { threadOf } from '../../client/board.ts'
import { journal } from '../../client/decisions.ts'
import { OWN_CLEAR } from '../../client/factory-keys.ts'
import { putHosts, setOnHosts } from '../../client/factory-reads.ts'
import { kitSource } from '../../client/kit-look.ts'
import { notify, run } from '../../client/notices.ts'
import { readDock, tuiLang, writeStatusLine } from '../../client/prefs.ts'
import { labOn, prefsRead } from '../../client/scope.ts'
import { type MsgRow } from '../../client/search.ts'
import { dockHub, fuzzy, state, type ChatPlace, wsLabel } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { type useMessageSearch } from '../../client/use-search.ts'
import { setLang, t } from '../../i18n/index.ts'
import type { Project, ProjectId } from '../../protocol.ts'
import { type chatActs } from '../acts-chat.ts'
import { type acts } from '../acts.ts'
import type { AppDeps } from '../app.tsx'
import { accountsItems } from '../items/accounts.ts'
import { archiveItems } from '../items/archive.ts'
import { boardFeedW, boardItems, filterOf, sessionsOf } from '../items/board.ts'
import { findingItems, todoItems, turnItems } from '../items/chat.ts'
import { checkItems } from '../items/checks.ts'
import { cloneItems } from '../items/clone.ts'
import { devicesItems } from '../items/devices.ts'
import { dirItems } from '../items/dirs.ts'
import { factorySettingsItems, modelPickItems } from '../items/factory-settings.ts'
import { factoryItems } from '../items/factory.ts'
import { groupsItems } from '../items/groups.ts'
import { kitsItems } from '../items/kits.ts'
import { labsItems } from '../items/labs.ts'
import { modelItems } from '../items/models.ts'
import { newChatItems } from '../items/new-chat.ts'
import { newProjectItems } from '../items/new-project.ts'
import { newWsItems } from '../items/new-ws.ts'
import { decisionItems, paletteItems } from '../items/palette.ts'
import { permissionItems, subchatItems } from '../items/permissions.ts'
import { type Item, type Pop, underHead } from '../items/pop.ts'
import { prefsItems } from '../items/prefs.ts'
import { queueItems } from '../items/queue.ts'
import { messageRows, searchItems } from '../items/search.ts'
import { statusLineItems } from '../items/statusline.ts'
import { stepsItems } from '../items/subs.ts'
import { ticketItems } from '../items/tickets.ts'
import { trustItems } from '../items/trust.ts'
import { usageItems } from '../items/usage.ts'
import { envItems } from '../items/vault.ts'
import { SEP, selAt, statusSegs } from '../keys.ts'
import { connectedHosts, findProject, wsId } from '../nav.ts'
import { saveLinks } from '../prefs-feed.ts'
import { statusInput } from '../screen/chat.tsx'
import { type viewsLab } from '../views-lab.ts'
import { type useAddProject } from './use-add-project.ts'
import { type useArchiveHub } from './use-archive-hub.ts'
import { type useAway } from './use-away.ts'
import { type useBoard } from './use-board.ts'
import { type useChanges } from './use-changes.ts'
import { type useChat } from './use-chat.ts'
import { type useDevices } from './use-devices.ts'
import { type useFactorySettings } from './use-factory-settings.ts'
import { type useFactory } from './use-factory.ts'
import { type useForm } from './use-form.tsx'
import { type useHostInfo } from './use-host-info.ts'
import { type useHostKeep } from './use-host-keep.ts'
import { type useKits } from './use-kits.ts'
import { type useLinks } from './use-links.ts'
import { type useLoadout } from './use-loadout.ts'
import { type useNav } from './use-nav.ts'
import { type useNewWs } from './use-new-ws.ts'
import { type usePermissions } from './use-permissions.ts'
import { type useSlash } from './use-slash.ts'
import { type useTickets } from './use-tickets.ts'
import { type useTrust } from './use-trust.ts'
import { type useVault } from './use-vault.ts'
import { type useWsOps } from './use-ws-ops.ts'

export function useMenus(d: {
  addp: ReturnType<typeof useAddProject>
  archiveHub: ReturnType<typeof useArchiveHub>
  board: ReturnType<typeof useBoard>
  changes: ReturnType<typeof useChanges>
  chat: ReturnType<typeof useChat>
  devices: ReturnType<typeof useDevices>
  facSettings: ReturnType<typeof useFactorySettings>
  factory: ReturnType<typeof useFactory>
  form: ReturnType<typeof useForm>
  host: ReturnType<typeof useHostInfo>
  hostKeep: ReturnType<typeof useHostKeep>
  kits: ReturnType<typeof useKits>
  links: ReturnType<typeof useLinks>
  loadout: ReturnType<typeof useLoadout>
  nws: ReturnType<typeof useNewWs>
  perms: ReturnType<typeof usePermissions>
  slash: ReturnType<typeof useSlash>
  tk: ReturnType<typeof useTickets>
  trust: ReturnType<typeof useTrust>
  vault: ReturnType<typeof useVault>
  away: ReturnType<typeof useAway>
  wsOps: ReturnType<typeof useWsOps>
  nav: ReturnType<typeof useNav>
  allHits: ReturnType<typeof useMessageSearch>
  palHits: ReturnType<typeof useMessageSearch>
  openMsg: (x: MsgRow) => void
  actsChat: ReturnType<typeof chatActs>
  views: ReturnType<typeof viewsLab>
  act: ReturnType<typeof acts>
  archive: AppDeps['archive']
  call: Client['call']
  cols: number
  activity: AppDeps['activity']
  lines: number
  remotePanel: AppDeps['remotePanel']
  copyOut: AppDeps['copyOut']
}) {
  const {
    addp,
    archiveHub,
    board,
    changes,
    chat,
    devices,
    facSettings,
    factory,
    form,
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
    nav,
    allHits,
    palHits,
    openMsg,
    actsChat,
    views,
    act,
    archive,
    call,
    cols,
    activity,
    lines,
    remotePanel,
    copyOut,
  } = d
  const { cur, pop, setPop, ctx, also, pickChat } = nav
  const { hostRows, helpRows } = act
  // n's rows: its source's (items/new-ws.ts); a ticket's are T's. Each pick opens the new-chat form there (start), the
  // workspace made as the chat starts. newChat: n's places.
  const newWsMenu = (m: Extract<Pop, { k: 'menu' }>): Item[] => {
    const host = m.host!,
      p = findProject(host, m.project!)
    if (!p) return []
    if (m.kind === 'newChat') return newChatMenu(host, p)
    const start = startIn(host, p.id),
      fromTicket: typeof tk.fromTicket = (h, p, x, b) => tk.fromTicket(h, p, x, b, start)
    return newWsItems(
      {
        host,
        p,
        src: m.src ?? 'branch',
        branches: nws.branchesOf(host, p.id),
        tickets:
          m.src === 'ticket'
            ? ticketItems({ host, id: p.id }, { run, setPop, fromTicket, showTicket: tk.showTicket })
            : [],
      },
      {
        create: (v) =>
          start(
            { k: 'create', params: v },
            `${t('newChat.newWs')} ${v.branch ?? v.name ?? (v.pr ? `#${v.pr}` : '')}`.trim(),
          ),
        open: (w) => start({ k: 'workspace', id: w.id }, wsLabel(w)),
      },
    )
  }
  // The new-chat form at a place of the project's (n's places), sent through startChat.
  const startIn = (host: string, project: ProjectId) => (at: ChatPlace, label: string, prompt?: string) =>
    form.openForm('new', undefined, prompt, { host, project, at, label })
  // n in a git project: where the chat runs (items/new-chat.ts); a source opens its list, each pick the form there.
  const newChatMenu = (host: string, p: Project): Item[] =>
    newChatItems(
      { host, p },
      {
        start: startIn(host, p.id),
        src: (src) => setPop({ k: 'menu', kind: 'newWs', host, project: p.id, q: '', idx: 0, src }),
      },
    )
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
                                  {
                                    review: actsChat.review,
                                    setPop,
                                    call,
                                    run,
                                    pickChat,
                                    copyTo: actsChat.copyTo,
                                    planTo: actsChat.planTo,
                                  },
                                )
                              : m.kind === 'trust'
                                ? trustItems(
                                    {
                                      host: m.host!,
                                      project: m.project!,
                                      trustV: trust.trustV,
                                      now: Date.now(),
                                      arts: loadout.artsLab,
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
                                            all: m.unfold,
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
                                              view: facSettings.fs?.host === m.host ? facSettings.fs?.view : undefined,
                                              groups: facSettings.groups,
                                              own: facSettings.own,
                                              slots: loadout.slots,
                                            },
                                            {
                                              run,
                                              setPop,
                                              clock: Date.now,
                                              put: (patch) =>
                                                facSettings.saveDock(patch).then(() => facSettings.load(m.host!)),
                                              setHosts: (hosts, factory) => setOnHosts(call, hosts, factory),
                                              clearOwn: (hosts) => putHosts(call, hosts, OWN_CLEAR),
                                            },
                                          )
                                        : m.kind === 'modelPick'
                                          ? modelPickItems(
                                              { host: m.host!, project: m.project, q: m.q, pop: m },
                                              { call, run, setPop },
                                            )
                                          : m.kind === 'labs'
                                            ? labsItems(
                                                { on: prefsRead().labs, copy: !!prefsRead().dockCopy },
                                                { setPop },
                                              )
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
                                                      lang: prefsRead().lang,
                                                      openLinks: prefsRead().openLinks,
                                                      openGitLinks: prefsRead().openGitLinks,
                                                      host: {
                                                        browser: prefsRead().hostBrowser,
                                                        profile: prefsRead().browserProfile,
                                                      },
                                                      browsers: m.browsers ?? [],
                                                      envLang: process.env.DUCKDOCK_LANG,
                                                      dock: host.dock,
                                                      groupSteps: chat.groupSteps,
                                                      arts: labOn('artifacts'),
                                                    },
                                                    {
                                                      setPop,
                                                      write: saveLinks,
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
                                                        limits: {
                                                          dock: host.limitDock,
                                                          agents: host.dockAgents,
                                                          host: host.limitHosts,
                                                        },
                                                      },
                                                      {
                                                        call,
                                                        run,
                                                        setPop,
                                                        saveDock: (patch) =>
                                                          facSettings.dock(patch).then(host.loadLimitDock),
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
                                                          stale: devices.stale,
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
                                                                      folders: kits.folders,
                                                                      at: m,
                                                                    },
                                                                    {
                                                                      put: kits.groupPut,
                                                                      folders: kits.folderActs,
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
                                                                  : m.kind === 'subSteps'
                                                                    ? nav.cur && m.call
                                                                      ? stepsItems(nav.cur, m.call)
                                                                      : []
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
  // /factory and /queue, whose rows move by themselves: the row shown selected is held by its id from the first render
  // it appears in (opened, filtered, loaded), so a key acts on it and not on the row that took its place.
  useEffect(() => {
    if (pop?.k !== 'menu' || (pop.kind !== 'factory' && pop.kind !== 'queue') || pop.sel !== undefined) return
    const id = menuItems(pop)[pop.idx]?.id
    if (id) setPop((m) => (m === pop ? { ...m, sel: id } : m)) // a key in the same burst wins
  })

  // A menu with a current value (the models' ✓): its row selected while nothing is typed or picked.
  useEffect(() => {
    if (pop?.k !== 'menu' || pop.sel !== undefined || pop.q) return
    const id = menuItems(pop).find((x) => x.cur)?.id
    if (id) setPop((m) => (m === pop ? { ...m, sel: id } : m))
  })

  // The board: the newest post selected when it opens (or its filter or a post of the human's changes it). Opened at a
  // post (home): once read, a post that no row shows (a reply folded under its thread) opens its thread over the
  // board, and the newest post is selected.
  useEffect(() => {
    if (pop?.k !== 'menu' || pop.kind !== 'board') return
    const items = menuItems(pop)
    if (pop.sel !== undefined && pop.home) {
      if (!board.read) return
      const found = items.some((x) => x.id === pop.sel),
        p = !found && board.posts.find((x) => x.id === pop.sel),
        th = p && threadOf(board.posts, p.id)
      setPop((m) => (m === pop ? { ...m, home: undefined, ...(!found && { sel: items.at(-1)?.id }) } : m))
      if (th) board.view([th.post, ...th.replies])
      return
    }
    if (pop.sel !== undefined) return
    const id = items.at(-1)?.id
    if (id) setPop((m) => (m === pop ? { ...m, sel: id } : m))
  })

  return { menuItems }
}
