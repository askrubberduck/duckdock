import { useEffect } from 'react'

import { archiveRoot } from '../../client/archive/run.ts'
import { threadOf } from '../../client/board/board.ts'
import { answerNeed, dropHelper, newHelper } from '../../client/bots/helpers.ts'
import { journal } from '../../client/factory/decisions.ts'
import { OWN_CLEAR } from '../../client/factory/keys.ts'
import { putHosts, setOnHosts } from '../../client/factory/reads.ts'
import { kitSource } from '../../client/kits/look.ts'
import { notify, run } from '../../client/notices.ts'
import { readDock, tuiLang, writeStatusLine } from '../../client/prefs.ts'
import { labOn, prefsRead } from '../../client/scope.ts'
import { type MsgRow } from '../../client/search.ts'
import { connectedHosts, dockHub, fuzzy, key, state, type ChatPlace, wsLabel } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { type useMessageSearch } from '../../client/use-search.ts'
import { setLang, t } from '../../i18n/index.ts'
import type { HelperId, Project, ProjectId } from '../../protocol.ts'
import { type acts } from '../acts/acts.ts'
import { type chatActs } from '../acts/chat.ts'
import type { AppDeps } from '../app.tsx'
import { accountsItems } from '../items/accounts.ts'
import { acpCatalogItems } from '../items/acp.ts'
import { archiveItems } from '../items/archive.ts'
import { automationsItems } from '../items/automations.ts'
import { boardFeedW, boardItems, filterOf, goneOf, sessionsOf } from '../items/board.ts'
import { boxItems } from '../items/box.ts'
import { findingItems, todoItems, turnItems } from '../items/chat.ts'
import { checkItems } from '../items/checks.ts'
import { cloneItems } from '../items/clone.ts'
import { devicesItems } from '../items/devices.ts'
import { dirItems } from '../items/dirs.ts'
import { factorySettingsItems, modelPickItems } from '../items/factory-settings.ts'
import { type FactoryActions, factoryItems, factoryKeys, factoryLayout, type FactoryModel } from '../items/factory.ts'
import { groupsItems } from '../items/groups.ts'
import { helpersItems } from '../items/helpers.ts'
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
import { termsItems } from '../items/terms.ts'
import { ticketItems } from '../items/tickets.ts'
import { trustItems } from '../items/trust.ts'
import { usageItems } from '../items/usage.ts'
import { envItems } from '../items/vault.ts'
import { SEP, selAt, statusSegs } from '../keys.ts'
import { findProject, rowOf, wsId } from '../nav.ts'
import { saveLinks } from '../prefs-feed.ts'
import { statusInput } from '../screen/chat.tsx'
import { type useAddProject } from './use-add-project.ts'
import { type useArchiveHub } from './use-archive-hub.ts'
import { type useAutomations } from './use-automations.ts'
import { type useAway } from './use-away.ts'
import { type useBoard } from './use-board.ts'
import { type Box } from './use-box.ts'
import { type useChanges } from './use-changes.ts'
import { type useChat } from './use-chat.ts'
import { type useDevices } from './use-devices.ts'
import { type useFactorySettings } from './use-factory-settings.ts'
import { type useFactory } from './use-factory.ts'
import { type useForm } from './use-form.tsx'
import { type useHelpers } from './use-helpers.ts'
import { type useHostInfo } from './use-host-info.ts'
import { type useHostKeep } from './use-host-keep.ts'
import { type useKits } from './use-kits.ts'
import { type useLinks } from './use-links.ts'
import { type useLoadout } from './use-loadout.ts'
import { type useNav } from './use-nav.ts'
import { type useNewWs } from './use-new-ws.ts'
import { type usePermissions } from './use-permissions.ts'
import { type useSlash } from './use-slash.ts'
import { type useTerminals } from './use-terminals.ts'
import { type useTickets } from './use-tickets.ts'
import { type useTrust } from './use-trust.ts'
import { type useVault } from './use-vault.ts'
import { type useWsOps } from './use-ws-ops.ts'

type Menu = Extract<Pop, { k: 'menu' }>
export function useMenus(d: {
  addp: ReturnType<typeof useAddProject>
  archiveHub: ReturnType<typeof useArchiveHub>
  automations: ReturnType<typeof useAutomations>
  helpers: ReturnType<typeof useHelpers>
  board: ReturnType<typeof useBoard>
  box: Box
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
  act: ReturnType<typeof acts>
  terms: ReturnType<typeof useTerminals>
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
    act,
    terms,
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
  const facModel = (m: Menu): FactoryModel => ({
    ...{ fac: factory.fac, talk: factory.talk, hosts: connectedHosts(), sessionsOf },
    ...{ ui: m.fac ?? {}, cols, lines, now: Date.now(), sel: m.sel },
  })
  const facActs: FactoryActions = {
    setPop,
    call,
    run,
    ask: factory.ask,
    step: factory.step,
    create: factory.create,
    halt: factory.halt,
    tabTo: nav.tabTo,
    changesOf: (h, w) => (nav.pickWs(wsId(h, w)), nav.focusOn('changes')),
    openLink: (u, h) => links.openLink(u, 'git', h),
    openSettings: facSettings.openFacSettings,
    showTicket: tk.showTicket,
  }
  // n's rows: its source's (items/new-ws.ts); a ticket's are T's. Each pick opens the new-chat form there (start), the
  // workspace made as the chat starts. newChat: n's places.
  const newWsMenu = (m: Menu): Item[] => {
    const host = m.host!,
      p = findProject(host, m.project!)
    if (!p) return []
    if (m.kind === 'newChat') return newChatMenu(host, p, m.repos)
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
  // n in a git project or a folder with repositories: where the chat runs (items/new-chat.ts); a source opens its list, each pick the form there.
  const newChatMenu = (host: string, p: Project, on?: ProjectId[]): Item[] =>
    newChatItems(
      { host, p, on },
      {
        start: startIn(host, p.id),
        setRepos: (repos) => setPop((x) => (x?.k === 'menu' ? { ...x, repos } : x)),
        src: (src) => setPop({ k: 'menu', kind: 'newWs', host, project: p.id, q: '', idx: 0, src }),
      },
    )
  const given = (m: Menu) => m.rows ?? []
  // Each menu's rows, from its builder.
  const rowsOf: Record<Menu['kind'], (m: Menu) => Item[]> = {
    add: (m) =>
      m.mode === 'clone'
        ? cloneItems(
            { m, repos: addp.reposOf(m), projects: state.hosts.find((h) => h.name === m.host)?.projects ?? [] },
            { pick: addp.pick },
          )
        : m.mode === 'new'
          ? newProjectItems({ m, repos: addp.reposOf(m) }, { create: addp.create, editRoot: addp.editRoot, setPop })
          : dirItems({ m, dirs: addp.dirs }, { setPop, addProject: addp.addProject, newFolder: addp.newFolder }),
    board: (m) =>
      boardItems(
        {
          posts: board.posts,
          filter: filterOf(m),
          muted: board.muted,
          sessions: sessionsOf(m.host!),
          gone: goneOf(m.host!),
          w: boardFeedW(cols),
          ...(board.where && { where: board.where }),
        },
        { view: board.view },
      ),
    palette: (m) =>
      paletteItems(
        {
          q: m.q,
          ctx,
          also,
          evs: chat.evs,
          cur,
          now: Date.now(),
          live: act.live,
          factory: factory.needs,
          msgs: messageRows(palHits.found, {
            open: openMsg,
            all: () => setPop({ k: 'menu', kind: 'search', q: m.q, idx: 0, title: t('cmd.searchMessages'), up: m }),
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
      ),
    search: () => searchItems(allHits.found, { open: openMsg, now: Date.now() }),
    help: () => helpRows(),
    models: (m) =>
      modelItems(
        { back: m.back, cur, slots: loadout.slots },
        {
          call,
          run,
          modelTarget: loadout.modelTarget,
          slotLabel: loadout.slotLabel,
          setModel: loadout.setModel,
        },
      ),
    box: () =>
      cur
        ? boxItems({ source: cur.host.name, all: state.hosts, agent: cur.session.agent, ...box }, { set: box.set })
        : [],
    checks: () => checkItems({ prView: wsOps.prView }, { openLink: links.openLink }),
    host: (m) => hostRows(m.host!),
    acpCatalog: (m) => acpCatalogItems({ host: m.host! }, { run, setPop, install: away.install }),
    usage: () => usageItems({ cur, usage: host.usage, uKey: host.uKey, now: Date.now() }, { setPop, call, run }),
    todos: () => todoItems({ cur }),
    findings: () => findingItems({ evs: chat.evs }, { setFilePath: changes.setFilePath, focusOn: nav.focusOn }),
    turns: (m) =>
      turnItems(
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
      ),
    trust: (m) =>
      trustItems(
        {
          host: m.host!,
          project: m.project!,
          trustV: trust.trustV,
          past: trust.past,
          now: Date.now(),
          arts: loadout.artsLab,
          factory: loadout.factoryLab,
          boxes: labOn('boxes'),
        },
        { call, run, setPop, loadTrust: trust.loadTrust },
      ),
    tickets: (m) =>
      ticketItems(
        { host: m.host!, id: m.project! },
        { run, setPop, fromTicket: tk.fromTicket, showTicket: tk.showTicket },
      ),
    newWs: newWsMenu,
    newChat: newWsMenu,
    factory: (m) => factoryItems(facModel(m), facActs),
    facSettings: (m) =>
      factorySettingsItems(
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
          put: (patch) => facSettings.saveDock(patch).then(() => facSettings.load(m.host!)),
          setHosts: (hosts, factory) => setOnHosts(call, hosts, factory),
          clearOwn: (hosts) => putHosts(call, hosts, OWN_CLEAR),
        },
      ),
    modelPick: (m) => modelPickItems({ host: m.host!, project: m.project, q: m.q, pop: m }, { call, run, setPop }),
    labs: () => labsItems({ on: prefsRead().labs, copy: prefsRead().dockCopy }, { setPop }),
    statusline: () =>
      statusLineItems(
        {
          on: loadout.statusFields,
          sample: (f) =>
            cur
              ? statusSegs(
                  {
                    ...statusInput(
                      cur,
                      cur.session.model,
                      cur.session.effort ?? '',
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
      ),
    prefs: (m) =>
      prefsItems(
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
          labs: prefsRead().labs,
          copy: prefsRead().dockCopy,
        },
        {
          setPop,
          write: saveLinks,
          lang: () => setLang(tuiLang()),
          run,
          saveDock: facSettings.saveDock,
        },
      ),
    accounts: () =>
      accountsItems(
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
          saveDock: (patch) => facSettings.dock(patch).then(host.loadLimitDock),
          reloadLimits: host.loadLimitHost,
        },
      ),
    devices: () =>
      devicesItems(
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
          copyOut,
        },
      ),
    permissions: () =>
      permissionItems(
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
      ),
    subchats: () =>
      subchatItems(
        {
          hosts: state.hosts,
          rules: perms.rules,
          all: perms.all,
        },
        { write: perms.write, run, setPop },
      ),
    archive: () => {
      const app = readDock()
      return archiveItems(
        {
          s: app?.archive,
          hosts: state.hosts,
          status: archive.status().hosts,
          hub: dockHub(),
          onHub: archiveHub.onHub,
          root: archiveRoot(app?.archive),
          now: Date.now(),
          restoring: archiveHub.restoring,
          app,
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
    },
    env: () =>
      envItems(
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
      ),
    automations: (m) =>
      automationsItems(
        {
          autos: automations.list,
          source: kitSource() ?? '…',
          hosts: state.hosts,
          open: m.auto,
          runs: automations.runs,
          helper: automations.helper(helpers.list.rows),
          memory: automations.memory,
          wide: Math.min(cols, 72) - 8,
        },
        {
          start: automations.acts.run,
          turn: automations.acts.turn,
          put: automations.acts.put,
          remove: automations.acts.remove,
          openChat: (k) => (setPop(null), nav.tabTo(k)),
          clock: Date.now,
          run,
          setPop,
        },
      ),
    helpers: (m) => {
      // its row may come after the call that made it
      const open = (host: string, id: HelperId, anew?: true) =>
        call(host, 'helper.talk', { id, ...(anew && { anew }) }).then((s) => {
          setPop(null)
          nav.tabTo(key(host, s.id))
          nav.setWsPick(rowOf(host, s))
        })
      return helpersItems(
        {
          list: helpers.list,
          open: m.helper,
          row: helpers.row,
          notes: helpers.notes,
          deeds: helpers.deeds,
          wide: Math.min(cols, 72) - 8,
        },
        {
          talk: open,
          make: (host, o) => newHelper(call, host, loadout.slots ?? [], o).then((id) => open(host, id)),
          put: (host, helper, wakes) => call(host, 'helper.put', { helper, ...(wakes && { wakes: [...wakes] }) }),
          remove: (host, id) => dropHelper(call, host, id),
          decide: (r, yes) => {
            const ask = r.state!.ask!
            return ask.needs
              ? answerNeed(call, r, ask, yes)
              : call(r.host, 'helper.decide', {
                  id: r.x.id,
                  at: ask.at,
                  ...(yes && { helper: ask.helper, rules: true }),
                })
          },
          anew: (host, id) => open(host, id, true),
          set: (host, id, x) => call(host, 'helper.set', { id, ...x }),
          stop: (host, ids) => Promise.all(ids.map((session) => call(host, 'session.interrupt', { session }))),
          clock: Date.now,
          run,
          setPop,
        },
      )
    },
    kits: () =>
      kitsItems(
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
      ),
    groups: (m) =>
      groupsItems(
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
      ),
    queue: () => queueItems({ cur }, { act: actsChat.queueAct }),
    subSteps: (m) => (cur && m.call ? stepsItems(cur, m.call) : []),
    log: () => activity.map((a) => ({ left: a, right: '' })),
    statuses: given,
    decisions: given,
    subs: given,
    arts: given,
    kitEdit: given,
    kitSec: given,
    kitPick: given,
    usageLimit: given,
    devicesPick: given,
    terms: () => termsItems(terms.model, terms.acts),
    termsPick: given,
    snooze: given,
  }
  // Filtered by the menu's query; add, the board and the palette take it themselves.
  const menuItems = (m: Menu): Item[] => {
    const rows = rowsOf[m.kind](m)
    return m.kind === 'add' || m.kind === 'board' || m.kind === 'palette'
      ? rows
      : rows
          .filter((x) => x.head || x.sticky || fuzzy(m.q.toLowerCase(), `${x.left} ${x.right}`.toLowerCase()))
          .filter(underHead)
  }
  // The full list: the selection on its last row loads the next page.
  useEffect(() => {
    if (pop?.k !== 'menu' || pop.kind !== 'search' || !allHits.found.more) return
    const items = menuItems(pop)
    if (selAt(pop, items) >= items.length - 1) void allHits.more()
  })
  // /factory and /queue, whose rows move by themselves: the row shown selected is held by its id from the first render
  // it appears in (opened, filtered, loaded), so a key acts on it and not on the row that took its place.
  useEffect(() => {
    if (pop?.k !== 'menu' || (pop.kind !== 'factory' && pop.kind !== 'queue') || pop.sel !== undefined) return
    const items = menuItems(pop),
      id = (items.find((x) => x.cur) ?? items[pop.idx])?.id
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

  return {
    menuItems,
    facKeys: (m: Menu) => factoryKeys(facModel(m), facActs),
    facScreen: (m: Menu) => {
      const items = menuItems(m)
      return factoryLayout({ ...facModel(m), sel: items[selAt(m, items)]?.id })
    },
  }
}
