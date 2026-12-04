import { saveAsk, type Take } from '../../client/dock-take.ts'
import {
  asConfig,
  configPatch,
  FACTORY_GROUPS,
  FACTORY_KEYS,
  moved,
  notApplied,
  autoCap,
  autoOf,
  autoPatch,
  type AutoCap,
  type AutoRule,
  poolOf,
  poolPatch,
  nextAutoFrom,
  withCap,
  rolePatch,
  rolesOf,
  rowOf,
  shown,
  shownIn,
  valueOf,
  valueText,
  valueWarn,
  writeKey,
  type FacGroup,
  type FacKey,
  type From,
} from '../../client/factory-keys.ts'
import { AGENT_NAME, fmtTime } from '../../client/look.ts'
import { configName, configOf, nextEffort, slotOf, type Slot } from '../../client/models.ts'
import { lacking } from '../../client/rules-edit.ts'
import { modelsOf } from '../../client/scope.ts'
import { dockWaits } from '../../client/store.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import {
  AGENTS,
  FACTORY_AUTO_FROM,
  type AgentConfig,
  type GateConfig,
  type Project,
  type ProjectId,
  type ProviderOut,
  type LineModel,
  type LineTask,
  isKind,
  type SettingsView,
  editableIn,
  mergeLock,
  resetStops,
} from '../../protocol.ts'
import { cut, width } from '../keys.ts'
import { C } from '../views.tsx'
import { gatePick, type ConfigPick, type Item, type Pop, type Run, type SetPop } from './pop.ts'

// view: settings.get of the host (and project), undefined while it loads; providers: factory.list's out ones; slots:
// the loadout, listed first in each agent pick. app: All hosts, the host column edits the app layer (dock.json) instead.
// repoKey: the project's repository (repoKey of its network origin); repo: the project column edits its layer (dock.json's
// repos, every host's) instead of the local one. dockNote: dock.json does not parse (error: All hosts shows nothing to
// edit, a project's column its local layer), or is missing (missing) or empty while connected hosts keep a copy (takes:
// each distinct one, offered back into it).
export type FacSettingsModel = {
  host: string
  project?: ProjectId
  app?: boolean
  repoKey?: string
  repo?: boolean
  view?: SettingsView
  hostView?: SettingsView // view before dock.json's layers: what the host applies (a push it missed is not in it)
  dockNote?: { error: string } | { copy: true } | { takes: Take[]; missing: boolean }
  providers: ProviderOut[]
  projects: Pick<Project, 'id' | 'name' | 'trustMode'>[]
  slots: Slot[] | undefined
}
export type FacSettingsActions = {
  call: Client['call']
  run: Run
  setPop: SetPop
  clock: () => number
  // reads the view again, of this project (undefined: the host only); repo: its column edits the repo layer
  load: (project?: ProjectId, app?: boolean, repo?: boolean) => Promise<unknown>
  dock: (patch: unknown, ifEmpty?: boolean) => Promise<unknown> // a merge patch into dock.json; ifEmpty: refused once it has settings
}
type Opt = [key: string, label: string, pick: () => unknown]
const LAYER: Record<From, string> = {
  default: C.faint,
  app: C.dim,
  host: C.link,
  repo: C.plan,
  file: C.warn,
  local: C.ok,
}

// The host's factory settings: a project row (enter picks one, or the host only), then each group's keys, one row a
// key (FACTORY_KEYS): its host value (* the default), its project value, the layer it comes from. Enter on a row: its
// choice (p the project value, h the host's, c clears the host's, r back to the host's); the pool's entries move by shift+↑↓. All hosts: the
// host column is the app layer's, without a project, on or the host's wip (not app keys: dockSettings). A project with a
// repository: a row picks its column's layer, the repository's (every host) or the local one (this host only).
export function factorySettingsItems(
  { host, project, app, repoKey, repo: repoOn, view, hostView, dockNote, providers, projects, slots }: FacSettingsModel,
  { call, run, setPop, clock, load, dock }: FacSettingsActions,
): Item[] {
  const pname = projects.find((p) => p.id === project)?.name ?? project
  const topName = app ? t('settings.allHosts') : host
  const projectRow: Item = {
    id: 'project',
    left: app
      ? `${t('factorySettings.layer')}: ${topName}`
      : `${t('factorySettings.project')}: ${pname ?? t('factorySettings.hostOnly')}`,
    right: '',
    run: () =>
      setPop({
        k: 'choose',
        at: clock(),
        text: t('factorySettings.project'),
        hint: [
          `0 ${t('factorySettings.hostOnly')}`,
          `a ${t('settings.allHosts')}`,
          ...projects.slice(0, 9).map((p, n) => `${n + 1} ${p.name}`),
        ].join(' · '),
        opts: {
          0: () => load(undefined),
          a: () => load(undefined, true),
          ...Object.fromEntries(projects.slice(0, 9).map((p, n) => [String(n + 1), () => load(p.id)])),
        },
      }),
  }
  if (!view) return [projectRow, { left: t('common.loading'), right: '', fg: C.dim }]
  const bad = !!dockNote && 'error' in dockNote,
    copy = !!dockNote && 'copy' in dockNote // a moved panel's copy: shown, not edited
  const repo = project && repoKey && repoOn && !bad ? repoKey : undefined // unparseable: the local column
  const reload = () => load(project, app, repoOn)
  // A save into dock.json while its takes are offered: asked first (saveAsk), y saves and back to this menu, else back.
  const q = dockNote && 'takes' in dockNote ? saveAsk(dockNote.missing, dockNote.takes) : undefined
  const toDock = (patch: unknown): Promise<unknown> => {
    if (!q) return dock(patch)
    setPop((m) => {
      let up = m
      while (up && !(up.k === 'menu' && up.kind === 'facSettings')) up = up.up ?? null
      return {
        k: 'choose',
        at: clock(),
        text: t(...q),
        hint: t('tui.dockSaveKeys'),
        opts: { y: () => dock(patch).then(reload) },
        up: up ?? undefined,
      }
    })
    return Promise.resolve()
  }
  // A write to the host's layer (All hosts: the app layer), or this project's local one (its repository's); then the
  // view again.
  const put = (patch: unknown, onHost: boolean) =>
    (onHost
      ? app
        ? toDock(patch)
        : call(host, 'settings.setHost', { patch })
      : repo
        ? toDock({ repos: { [repo]: patch } })
        : call(host, 'settings.setLocal', { project: project!, patch })
    ).then(reload)
  // a repo layer's own value the copy's effective one does not come from: held (the whole layer), else not applied here
  const unapplied = (own: unknown, f: From) =>
    notApplied(own, f) ? t(view.repoHeld ? 'factorySettings.held' : 'factorySettings.notApplied') : ''
  const layerName = (onHost: boolean) => (onHost ? topName : pname!)
  // A typed value: its prompt over this choice's menu; blank resets it in that layer.
  const prompt = (text: string, q: string, save: (v: string) => Promise<unknown>) =>
    setPop((m) => ({ k: 'rename', text, q, save, up: m?.up }))
  const choose = (text: string, opts: Opt[]) =>
    setPop({
      k: 'choose',
      at: clock(),
      text,
      hint: opts.map(([k, label]) => `${k} ${label}`).join(' · '),
      opts: Object.fromEntries(opts.map(([k, , f]) => [k, f])),
    })
  // An agent pick (modelPick, ConfigPick), the loadout's slots first.
  const pickModel = (title: string, p: Omit<ConfigPick, 'slots'>) =>
    setPop((m) => ({
      k: 'menu',
      kind: 'modelPick',
      q: '',
      idx: 0,
      host,
      project,
      title,
      pick: { ...p, slots },
      up: m?.up,
    }))
  const header = (g: FacGroup | LineTask | 'auto' | 'roles'): Item => ({
    id: `group/${g}`,
    left: `── ${t(`factorySettings.group.${g}`)} ──`,
    right: '',
    fg: C.dim,
    keep: true,
  })
  const label = (k: FacKey) => t(`factorySettings.key.${k.label}`, k.vars)
  const pad = Math.min(44, Math.max(...FACTORY_KEYS.map((k) => width(label(k)))))
  const col = (s: string) => cut(s, 12).padEnd(12)
  const from = (f: From) => t(`factorySettings.from.${f}`)

  const typesafe = view.host.typesafe?.model
  const clearTop = t(app ? 'factorySettings.clearApp' : 'factorySettings.clearHost')
  const keyRow = (k: FacKey): Item => {
    const r = rowOf(view, k)
    const val = (x: unknown) => valueText(k, x, typesafe)
    // the host only: a project's own layer is not read (hostd's from leaves it out)
    const f = r.from
    const top = app ? r.app : r.host,
      hs = shownIn(r, k, !!app)
    // its own; else the app's, so marked; else the default, *
    const mark = top !== undefined ? '' : !app && r.app !== undefined ? ` ${from('app')}` : '*'
    const hv = k.scope === 'project' ? '' : hs === undefined ? '·' : `${val(hs)}${mark}`
    const edited = repo ? 'repo' : 'local'
    const lock = project ? mergeLock(view, k.path, edited) : undefined
    const unsafe = projects.find((p) => p.id === project)?.trustMode === 'unsafe'
    const stops = !!project && !repo && !lock && resetStops(hostView ?? view, k.path, unsafe)
    const save = (x: unknown, onHost: boolean) =>
      writeKey(
        call,
        { host, project, k, layer: onHost ? (app ? 'app' : 'host') : edited, x, seen: stops },
        view,
        (patch) => put(patch, onHost),
        reload,
      )
    const own = repo ? r.repo : r.local
    const pv =
      !project || k.scope === 'host'
        ? ''
        : repo
          ? r.repo === undefined
            ? '·'
            : val(r.repo)
          : r.local !== undefined
            ? val(r.local)
            : r.file !== undefined
              ? `${val(r.file)}${r.struck ? '✕' : ''}`
              : r.repo !== undefined
                ? `${val(r.repo)} ${view.repoHeld ? t('factorySettings.held') : from('repo')}` // held: not applied here
                : '·'
    const name = label(k)
    const write = (onHost: boolean) => (c: AgentConfig | GateConfig | null) =>
      put(configPatch(k, !!app && onHost, c), onHost)
    const gate = (onHost: boolean) => {
      const cur = asConfig(under(onHost)) as GateConfig | null
      return pickModel(`${name} · ${layerName(onHost)}`, gatePick(cur, typesafe, write(onHost)))
    }
    // the project column's own value, else what it inherits (the repo layer's: the host's, the app's, the default)
    const under = (onHost: boolean) => (onHost ? hs : repo ? (r.repo ?? shownIn(r, k, false)) : r.eff)
    const set = (onHost: boolean) => () =>
      k.kind === 'gate'
        ? gate(onHost)
        : k.kind === 'bool'
          ? save(!under(onHost), onHost)
          : prompt(
              [name, layerName(onHost), !onHost && stops && t('factorySettings.resetStops')]
                .filter(Boolean)
                .join(' · '),
              shown(onHost ? top : own),
              (s) => {
                if (!s.trim() && (onHost ? top : own) === undefined) return Promise.resolve()
                const x = valueOf(k, s)
                return s.trim() && x === undefined
                  ? Promise.reject(new Error(t('factorySettings.bad', { key: name })))
                  : save(x ?? null, onHost)
              },
            )
    const opts: Opt[] = [
      ...(project && k.scope !== 'host' && !lock && editableIn(r, edited)
        ? [['p', t(repo ? 'factorySettings.tui.editRepo' : 'factorySettings.tui.editProject'), set(false)] as Opt]
        : []),
      ...(k.scope !== 'project'
        ? [['h', t(app ? 'factorySettings.tui.editApp' : 'factorySettings.tui.editHost'), set(true)] as Opt]
        : []),
      ...(k.scope !== 'project' && top !== undefined ? [['c', clearTop, () => save(null, true)] as Opt] : []),
      ...(project && !lock && own !== undefined
        ? [
            [
              'r',
              t(repo ? 'factorySettings.clearRepo' : stops ? 'factorySettings.resetStops' : 'factorySettings.resetTip'),
              () => save(null, false),
            ] as Opt,
          ]
        : []),
    ]
    const warn = (project ? [own, r.eff] : [hs]).map((x) => valueWarn(view, k, x)).find(Boolean)
    return {
      id: `key/${k.path}/${k.scope ?? ''}`,
      glyph: ['●', LAYER[f]],
      left: `${cut(name, pad).padEnd(pad)}  ${col(hv)}${project ? `  ${col(pv)}` : ''}`,
      right: [warn && t(...warn), from(f), repo && unapplied(r.repo, f)].filter(Boolean).join(' · '),
      fg: warn ? C.warn : r.struck && f !== 'file' ? C.dim : undefined,
      run: () =>
        choose(
          [
            `${name}: ${val(project ? r.eff : hs)}`,
            from(f),
            lock && editableIn(r, edited) && t(`factorySettings.${lock}`, { host, copy: host }),
          ]
            .filter(Boolean)
            .join(' · '),
          opts,
        ),
    }
  }

  // The line's own models of a task: one list in the edited layer (the project's replaces the host's whole); r drops
  // it. The repo layer's: its own, else the one under it.
  const poolRows = (k: LineTask): Item[] => {
    const pool = poolOf(view, k, app ? 'app' : !project ? 'host' : repo ? 'repo' : 'project')
    const list = repo
      ? pool.under
      : project
        ? pool.list
        : app
          ? (pool.app ?? pool.def)
          : (pool.host ?? pool.app ?? pool.def)
    const poolFrom = pool.from
    const putPool = (l: LineModel[] | null) => put(poolPatch(k, l), !project)
    return [
      header(k),
      // a host's out providers: not the app layer's
      ...(app || k === 'code' ? [] : providers).map((x): Item => ({
        id: `provider/${x.key}`,
        left: `${AGENT_NAME[x.agent]} ${x.label ?? x.account} · ${t('factorySettings.pool.out', { time: fmtTime(x.until) })}`,
        right: t('factory.providerResume'),
        fg: C.warn,
        keep: true,
        run: () => run(call(host, 'factory.providerResume', { key: x.key }).then(reload)),
      })),
      ...(list.length ? [] : [{ left: t('spawn.agentsAll'), right: '', fg: C.dim, keep: true }]),
      ...list.map((e, i): Item => ({
        id: `${k}/${i}`,
        glyph: ['●', LAYER[poolFrom]],
        left: `${i + 1}. ${configName(e)}`,
        right: [
          t(e.off ? 'factorySettings.pool.off' : 'factorySettings.pool.on'),
          poolFrom === 'default' && pool.row ? t('task.title') : from(poolFrom),
          repo && unapplied(pool.repo, poolFrom),
        ]
          .filter(Boolean)
          .join(' · '),
        fg: e.off ? C.dim : undefined,
        shift: (d) => run(putPool(moved(list, i, d))),
        run: () =>
          choose(`${i + 1}. ${configName(e)}`, [
            [
              'o',
              t(e.off ? 'factorySettings.pool.on' : 'factorySettings.pool.off'),
              () =>
                putPool(
                  list.map((x, j) => (j !== i ? x : e.off ? (({ off: _, ...on }) => on)(x) : { ...x, off: true })),
                ),
            ],
            [
              'm',
              t('factorySettings.pool.model'),
              () =>
                pickModel(`${i + 1}. ${configName(e)}`, {
                  agents: AGENTS,
                  cur: e,
                  set: (c) => putPool(list.map((x, j) => (j === i ? { ...c, ...(e.off && { off: true }) } : x))),
                }),
            ],
            ['d', t('factorySettings.pool.remove'), () => putPool(list.filter((_, j) => j !== i))],
            ...(repo && pool.repo ? [['r', t('factorySettings.clearRepo'), () => putPool(null)] as Opt] : []),
            ...(project && !repo && pool.local
              ? [['r', t('factorySettings.resetTip'), () => putPool(null)] as Opt]
              : []),
            ...(!project && (app ? pool.app : pool.host) ? [['r', clearTop, () => putPool(null)] as Opt] : []),
          ]),
      })),
      {
        id: `${k}/add`,
        left: `+ ${t(`factorySettings.pool.add.${k}`)}`,
        right: '',
        run: () =>
          pickModel(t(`factorySettings.pool.add.${k}`), {
            agents: AGENTS,
            cur: null,
            set: (c) => putPool([...list, c]),
          }),
      },
    ]
  }

  // The auto-pass rules: one list in the edited layer, as the pool's.
  const auto = autoOf(view)
  const rules = repo ? auto.under : project ? auto.list : app ? (auto.app ?? []) : (auto.host ?? auto.list)
  const putRules = (l: AutoRule[] | null) => put(autoPatch(l), !project)
  const ruleText = (r: AutoRule, i: number) =>
    [
      `${i + 1}. ${r.from}`,
      r.maxUsd !== undefined && `${t('factorySettings.auto.maxUsd')} ${r.maxUsd}`,
      r.maxTurns !== undefined && `${t('factorySettings.auto.maxTurns')} ${r.maxTurns}`,
    ]
      .filter(Boolean)
      .join(' · ')
  const capPrompt = (r: AutoRule, i: number, f: AutoCap) =>
    prompt(`${ruleText(r, i)} · ${t(`factorySettings.auto.${f}`)}`, r[f] === undefined ? '' : String(r[f]), (s) => {
      const n = autoCap(f, s)
      return n === undefined
        ? Promise.reject(new Error(t('factorySettings.bad', { key: `auto.${f}` })))
        : putRules(rules.map((x, j) => (j === i ? withCap(x, f, n) : x)))
    })
  const autoRows: Item[] = [
    header('auto'),
    ...(rules.length ? [] : [{ left: t('factorySettings.auto.none'), right: '', fg: C.dim, keep: true }]),
    ...rules.map((r, i): Item => ({
      id: `auto/${i}`,
      glyph: ['●', LAYER[auto.from]],
      left: ruleText(r, i),
      right: [from(auto.from), repo && unapplied(auto.repo, auto.from)].filter(Boolean).join(' · '),
      shift: (d) => run(putRules(moved(rules, i, d))),
      run: () =>
        choose(ruleText(r, i), [
          ...FACTORY_AUTO_FROM.filter((f) => f !== r.from).map((f, n): Opt => [
            String(n + 1),
            f,
            () => putRules(rules.map((x, j) => (j === i ? { ...x, from: f } : x))),
          ]),
          ['u', t('factorySettings.auto.maxUsd'), () => capPrompt(r, i, 'maxUsd')],
          ['t', t('factorySettings.auto.maxTurns'), () => capPrompt(r, i, 'maxTurns')],
          ['d', t('factorySettings.auto.remove'), () => putRules(rules.filter((_, j) => j !== i))],
          ...(repo && auto.repo ? [['r', t('factorySettings.clearRepo'), () => putRules(null)] as Opt] : []),
          ...(project && !repo && auto.local
            ? [['r', t('factorySettings.resetTip'), () => putRules(null)] as Opt]
            : []),
          ...(!project && (app ? auto.app : auto.host) ? [['r', clearTop, () => putRules(null)] as Opt] : []),
        ]),
    })),
    ...((add) =>
      add
        ? [
            {
              id: 'auto/add',
              left: `+ ${t('factorySettings.auto.add')}`,
              right: '',
              run: () => run(putRules([...rules, { from: add }])),
            },
          ]
        : [])(nextAutoFrom(rules)),
  ]

  // Roles: each name over the layers; a write goes to the edited layer (a project's merges over the host's).
  const putRole = (name: string, r: Parameters<typeof rolePatch>[1]) => put(rolePatch(name, r), !project)
  const roles = rolesOf(view).filter((r) => project || r.app || (!app && r.host))
  const roleRows: Item[] = [
    header('roles'),
    ...roles.map((r): Item => {
      const role = repo ? (r.repo ?? r.host ?? r.app) : project ? r.eff : app ? r.app : (r.host ?? r.app),
        own = repo ? r.repo : project ? r.local : app ? r.app : r.host,
        f = r.from
      return {
        id: `role/${r.name}`,
        glyph: ['●', LAYER[f]],
        left: `${r.name.padEnd(12)} ${col([role?.model, role?.effort, role?.fast && 'fast'].filter(Boolean).join(' '))}  ${cut((role?.brief ?? '').split('\n')[0]!, 50)}`,
        // a role the copy's held repo layer alone has: not applied here
        right: repo
          ? [from(f), unapplied(r.repo, f)].filter(Boolean).join(' · ')
          : project && view.repoHeld && r.repo && r.eff === undefined
            ? t('factorySettings.held')
            : from(f),
        run: () =>
          choose(r.name, [
            [
              'b',
              t('factorySettings.role.brief'),
              () =>
                prompt(`${r.name} · ${t('factorySettings.role.brief')}`, role?.brief ?? '', (s) =>
                  putRole(r.name, { brief: s.trim() }),
                ),
            ],
            [
              'm',
              t('factorySettings.role.model'),
              () =>
                pickModel(`${r.name} · ${t('factorySettings.role.model')}`, {
                  agents: ['claude'],
                  cur: role ?? null,
                  // whole: what the pick leaves unset is unset in this layer too
                  set: ({ agent: _, ...c }) => putRole(r.name, { model: null, effort: null, fast: null, ...c }),
                }),
            ],
            // the edited layer's own role alone
            ...(own ? [['d', t('factorySettings.role.remove'), () => putRole(r.name, null)] as Opt] : []),
          ]),
      }
    }),
    ...(roles.length ? [] : [{ left: `  ${t('factorySettings.role.none')}`, right: '', fg: C.dim, keep: true }]),
    {
      id: 'role/add',
      left: `+ ${t('factorySettings.role.add')}`,
      right: '',
      // name, then model, then brief: each its own prompt, the last one writes
      run: () =>
        setPop({
          k: 'rename',
          text: t('factorySettings.role.name'),
          q: '',
          save: async (name) => {
            const n = name.trim()
            pickModel(`${n} · ${t('factorySettings.role.model')}`, {
              agents: ['claude'],
              cur: null,
              set: async ({ agent: _, ...c }) =>
                prompt(`${n} · ${t('factorySettings.role.brief')}`, '', (brief) =>
                  putRole(n, { ...c, brief: brief.trim() }),
                ),
            })
          },
        }),
    },
  ]

  const layerRow: Item[] =
    project && repoKey && !app
      ? [
          {
            id: 'layer',
            left: `${t('settings.repo.layer')}: ${repo ? t('settings.repo.layerAll') : t('settings.repo.layerHere', { host })}`,
            right: '',
            keep: true,
            run: () => run(load(project, false, !repo)),
          },
          ...(repo && view.repoHeld
            ? [
                { left: t('settings.repo.held', { host }), right: '', fg: C.warn, keep: true },
                // the copy's opt-in (settings.useRepo); an unsafe one never gets the layer
                ...(projects.find((p) => p.id === project)?.trustMode === 'unsafe'
                  ? []
                  : [
                      {
                        id: 'useRepo',
                        left: `+ ${t('settings.repo.use', { host })}`,
                        right: '',
                        keep: true,
                        run: () => run(call(host, 'settings.useRepo', { project, on: true }).then(reload)),
                      },
                    ]),
              ]
            : []),
        ]
      : []
  // The copy's origin off the one approved: said, and confirmed with the origin shown (a remote removed: nothing to confirm).
  const shift = project && !app && view.originChanged ? { ...view.originChanged, project } : undefined,
    seen = shift?.now
  const movedRows: Item[] = shift
    ? [
        {
          left: t('settings.repo.originChanged', { was: shift.was, now: shift.now ?? '—' }),
          right: '',
          fg: C.warn,
          keep: true,
        },
        ...(seen
          ? [
              {
                id: 'approveOrigin',
                left: `+ ${t('settings.repo.originConfirm', { now: seen })}`,
                right: '',
                keep: true,
                run: () =>
                  run(
                    call(host, 'settings.approveOrigin', { project: shift.project, now: seen })
                      .catch((e: unknown) => {
                        if (isKind(e, 'stale')) void reload() // it moved again: shown as it is now
                        throw e
                      })
                      .then(reload),
                  ),
              },
            ]
          : []),
      ]
    : []
  // The layer shown is dock.json's (All hosts, the repository's): its trouble said; unparseable, nothing to edit.
  const dockRows: Item[] = !dockNote
    ? []
    : 'copy' in dockNote
      ? app || repo
        ? [{ left: t('settings.dockCopy'), right: '', fg: C.warn, keep: true }]
        : []
      : 'error' in dockNote
        ? app || (project && repoKey)
          ? [{ left: t('settings.dockBad', { error: dockNote.error }), right: '', fg: C.err, keep: true }]
          : []
        : app || repo
          ? [
              {
                left: [
                  t(dockNote.missing ? 'settings.dockNone' : 'settings.dockEmpty', {
                    host: dockNote.takes.flatMap((x) => x.hosts).join(', '),
                  }),
                  dockNote.takes.length > 1 && t('settings.dockDiffer'),
                ]
                  .filter(Boolean)
                  .join(' '),
                right: '',
                fg: C.warn,
                keep: true,
              },
              ...dockNote.takes.map((x) => ({
                id: `takeDock/${x.hosts.join(',')}`,
                left: `+ ${t('settings.dockTake', { host: x.hosts.join(', ') })}`,
                right: '',
                keep: true,
                run: () => run(dock(x.app, true).then(reload)),
              })),
            ]
          : []
  const waitsFor = (app || repo) && dockWaits()
  if (waitsFor) dockRows.push({ left: t('settings.dockWaits', { hub: waitsFor }), right: '', fg: C.warn, keep: true })
  const lackVars = lacking(hostView?.app?.env ?? view.app?.env, view.sharedMissing)
  if (app && bad) return [projectRow, ...dockRows]
  return [
    projectRow,
    ...dockRows,
    ...movedRows,
    ...layerRow,
    ...(view.warning ? [{ left: view.warning, right: '', fg: C.warn, keep: true }] : []),
    ...(lackVars.length
      ? [
          {
            left: t('settings.repo.secretMissing', {
              names: view.sharedMissing!.join(', '),
              vars: lackVars.join(', '),
              host,
            }),
            right: '',
            fg: C.warn,
            keep: true,
          },
        ]
      : []),
    {
      left: `  ${t('factorySettings.col.key').padEnd(pad)}  ${col(app ? topName : t('factorySettings.from.host'))}${project ? `  ${col(repo ? from('repo') : t('factorySettings.project'))}` : ''}`,
      right: t('factorySettings.col.from'),
      fg: C.dim,
      keep: true,
    },
    ...[
      ...FACTORY_GROUPS.flatMap((g) => [
        header(g),
        ...FACTORY_KEYS.filter((k) => k.group === g && !(app && (k.scope || k.path === 'on'))).map(keyRow),
      ]),
      ...poolRows('code'),
      ...poolRows('review'),
      ...autoRows,
      ...roleRows,
    ].map((x) => (copy && (app || repo) ? { ...x, run: undefined } : x)),
  ]
}

// The modelPick menu (ConfigPick), as the chat's model menu: head, then effort and fast of the current model (each
// written at once, the menu kept), the loadout's slots (★), then per agent its default, its listed models and the typed
// id as is. A pick writes it, then back to the factory settings it came from (unless set opened another popup: a new
// role's brief).
export function modelPickItems(
  { host, project, q, pop }: { host: string; project?: ProjectId; q: string; pop: Extract<Pop, { k: 'menu' }> },
  { call, run, setPop }: { call: Client['call']; run: Run; setPop: SetPop },
): Item[] {
  const p = pop.pick!
  const typed = q.trim()
  const done = (m: Pop | null): Pop | null => {
    if (m !== pop) return m
    for (let u = m.up; u; u = u.up) if (u.k === 'menu' && u.kind === 'facSettings') return u
    return null
  }
  const bare = !!p.head?.some((h) => h.checked),
    now = !bare && p.cur && p.agents.includes(p.cur.agent) ? p.cur : null
  const info =
    now && modelsOf(call, host, now.agent, project).find((m) => (now.model ? m.id === now.model : m.isDefault))
  // an effort or fast change: written, the menu kept on the new config
  const tweak = (c: AgentConfig) => {
    const x = configOf(slotOf(c))
    return run(p.set(x).then(() => setPop((m) => (m === pop ? { ...pop, pick: { ...p, cur: x } } : m))))
  }
  const row = (c: AgentConfig, left: string): Item => ({
    left,
    right: now && now.agent === c.agent && (now.model ?? '') === (c.model ?? '') ? '✓' : '',
    keep: true,
    run: () => run(p.set(c).then(() => setPop(done))),
  })
  return [
    ...(p.head ?? []).map((h): Item => ({
      left: h.label,
      right: h.checked ? '✓' : '',
      keep: true,
      run: () => run(h.pick().then(() => setPop(done))),
    })),
    ...(now && (info?.efforts.length || now.effort)
      ? [
          {
            left: `${t('models.effort')}: ${now.effort || t('common.default')}`,
            right: '↻',
            keep: true,
            run: () => tweak({ ...now, effort: nextEffort(info?.efforts ?? [], now.effort ?? '') }),
          },
        ]
      : []),
    ...(now && info?.fast
      ? [
          {
            left: `${t('models.fast')}: ${now.fast ? t('tui.on') : t('tui.off')}`,
            right: '↻',
            keep: true,
            run: () => tweak({ ...now, fast: !now.fast }),
          },
        ]
      : []),
    ...(p.slots ?? [])
      .filter((s) => p.agents.includes(s.agent))
      .map((s) =>
        row(
          configOf(s),
          `★ ${AGENT_NAME[s.agent]} · ${[s.model, s.effort, s.fast && 'fast'].filter(Boolean).join(' ')}`,
        ),
      ),
    ...p.agents.flatMap((a) => {
      const models = modelsOf(call, host, a, project)
      return [
        row({ agent: a }, `${AGENT_NAME[a]} · ${t('common.default')}`),
        ...models.map((m) => ({
          ...row(
            { agent: a, model: m.id, ...(m.defaultEffort && { effort: m.defaultEffort }) },
            `${AGENT_NAME[a]} · ${m.name}`,
          ),
          right: [now?.agent === a && now.model === m.id && '✓', m.name !== m.id && m.id].filter(Boolean).join(' '),
        })),
        ...(typed && !models.some((m) => m.id === typed)
          ? [row({ agent: a, model: typed }, `${AGENT_NAME[a]} · ${t('models.use', { id: typed })}`)]
          : []),
      ]
    }),
  ]
}
