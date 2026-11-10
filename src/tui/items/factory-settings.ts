import {
  builderAgent,
  builderModel,
  decisionLabel,
  decisionOf,
  decisionPatch,
  effortOff,
  entryOn,
  modelPatch,
  FACTORY_GROUPS,
  FACTORY_KEYS,
  hostShown,
  moved,
  patchAt,
  poolOf,
  poolPatch,
  rolePatch,
  rolesOf,
  rowOf,
  shown,
  valueOf,
  type FacGroup,
  type FacKey,
  type From,
} from '../../client/factory-keys.ts'
import { fmtTime } from '../../client/look.ts'
import { decisionModels, effortsOf, nextEffort, type Slot } from '../../client/models.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import {
  AGENTS,
  type AgentKind,
  type Project,
  type ProjectId,
  type ProviderOut,
  type ReviewerEntry,
  reviewerText,
  type SettingsView,
} from '../../protocol.ts'
import { cut, width } from '../keys.ts'
import { listing } from '../listing.ts'
import { C } from '../views.tsx'
import type { Item, Pop, Run, SetPop } from './pop.ts'

// view: settings.get of the host (and project), undefined while it loads; providers: factory.list's out ones; slots:
// the loadout, its claude models the decision keys' picks.
export type FacSettingsModel = {
  host: string
  project?: ProjectId
  view?: SettingsView
  providers: ProviderOut[]
  projects: Pick<Project, 'id' | 'name'>[]
  slots: Slot[] | undefined
}
export type FacSettingsActions = {
  call: Client['call']
  run: Run
  setPop: SetPop
  clock: () => number
  load: (project?: ProjectId) => Promise<unknown> // reads the view again, of this project (undefined: the host only)
}
type Opt = [key: string, label: string, pick: () => unknown]
const LAYER: Record<From, string> = { default: C.faint, host: C.link, file: C.warn, local: C.ok }

// A decision model's choice (decisionModels' options): o off, t typesafe, digits the rest; pick takes the value.
export function decisionChoice(opts: { value: string; label: string }[], pick: (v: string) => unknown) {
  const keyOf = (v: string, n: number) => (v === '' ? 'o' : v === 'typesafe' ? 't' : String(n - 1))
  return {
    hint: opts.map((o, n) => `${keyOf(o.value, n)} ${o.label}`).join(' · '),
    opts: Object.fromEntries(opts.map((o, n) => [keyOf(o.value, n), () => pick(o.value)])),
  }
}

// The host's factory settings: a project row (enter picks one, or the host only), then each group's keys, one row a
// key (FACTORY_KEYS): its host value (* the default), its project value, the layer it comes from. Enter on a row: its
// choice (p the project value, h the host's, r back to the host's); the pool's entries move by shift+↑↓.
export function factorySettingsItems(
  { host, project, view, providers, projects, slots }: FacSettingsModel,
  { call, run, setPop, clock, load }: FacSettingsActions,
): Item[] {
  const pname = projects.find((p) => p.id === project)?.name ?? project
  const projectRow: Item = {
    id: 'project',
    left: `${t('factorySettings.project')}: ${pname ?? t('factorySettings.hostOnly')}`,
    right: '',
    run: () =>
      setPop({
        k: 'choose',
        at: clock(),
        text: t('factorySettings.project'),
        hint: [`0 ${t('factorySettings.hostOnly')}`, ...projects.slice(0, 9).map((p, n) => `${n + 1} ${p.name}`)].join(
          ' · ',
        ),
        opts: {
          0: () => load(undefined),
          ...Object.fromEntries(projects.slice(0, 9).map((p, n) => [String(n + 1), () => load(p.id)])),
        },
      }),
  }
  if (!view) return [projectRow, { left: t('common.loading'), right: '', fg: C.dim }]
  const reload = () => load(project)
  // A write to the host's layer, or this project's local one; then the view again.
  const put = (patch: unknown, onHost: boolean) =>
    (onHost
      ? call(host, 'settings.setHost', { patch })
      : call(host, 'settings.setLocal', { project: project!, patch })
    ).then(reload)
  const layerName = (onHost: boolean) => (onHost ? host : pname!)
  // The next of the model's listed efforts after cur to write ('' unsets it). A listing not loaded yet writes nothing
  // (listing asks for it); a model it does not list takes a typed effort.
  const cycleEffort = (agent: AgentKind, model: string, cur: string, title: string, write: (e: string) => unknown) => {
    const models = listing(call, host, agent, project)
    if (!models.length) return
    const efforts = effortsOf(models, model)
    return efforts ? write(nextEffort(efforts, cur)) : prompt(title, cur, async (s) => write(s.trim()))
  }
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
  // A model from the host's list (modelPick); set writes it ('' the agent's default).
  const pickModel = (title: string, agents: AgentKind[], set: (agent: AgentKind, model: string) => Promise<unknown>) =>
    setPop((m) => ({
      k: 'menu',
      kind: 'modelPick',
      q: '',
      idx: 0,
      host,
      project,
      title,
      pick: { agents, set },
      up: m?.up,
    }))
  const header = (g: FacGroup | 'pool' | 'roles'): Item => ({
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
  const keyRow = (k: FacKey): Item => {
    const r = rowOf(view, k)
    const val = (x: unknown) => (k.kind === 'decision' ? decisionLabel(x, typesafe) : shown(x))
    // the host only: a project's own layer is not read, the host's value or the default applies
    const f: From = project ? r.from : r.host === undefined ? 'default' : 'host'
    const hs = hostShown(r, k)
    const hv = k.scope === 'project' ? '' : hs === undefined ? '·' : `${val(hs)}${r.host === undefined ? '*' : ''}`
    const pv =
      !project || k.scope === 'host'
        ? ''
        : r.local !== undefined
          ? val(r.local)
          : r.file !== undefined
            ? `${val(r.file)}${r.struck ? '✕' : ''}`
            : '·'
    const name = label(k)
    // the shown column's effort its builder model lacks: its chat would be refused
    const off = k.path === 'effort' ? effortOff(view, !project, (a) => listing(call, host, a, project)) : ''
    const set = (onHost: boolean) => () =>
      k.kind === 'decision'
        ? setPop({
            k: 'choose',
            at: clock(),
            text: `${name} · ${layerName(onHost)}`,
            ...decisionChoice(decisionModels(slots ?? [], decisionOf(onHost ? r.host : r.local), typesafe), (m) =>
              put(decisionPatch(k, onHost, m), onHost),
            ),
          })
        : k.path === 'effort'
          ? cycleEffort(
              builderAgent(view, onHost),
              builderModel(view, onHost),
              shown(onHost ? r.host : r.local),
              `${name} · ${layerName(onHost)}`,
              (e) => put(patchAt(k.path, e || null), onHost),
            )
          : k.path === 'model'
            ? pickModel(`${name} · ${layerName(onHost)}`, [builderAgent(view, onHost)], (a, m) =>
                put(modelPatch(view, onHost, m, listing(call, host, a, project)), onHost),
              )
            : k.kind === 'bool'
              ? put(patchAt(k.path, !(onHost ? hostShown(r, k) : r.eff)), onHost)
              : prompt(`${name} · ${layerName(onHost)}`, shown(onHost ? r.host : r.local), (s) => {
                  const x = valueOf(k, s)
                  return s.trim() && x === undefined
                    ? Promise.reject(new Error(t('factorySettings.bad', { key: name })))
                    : put(patchAt(k.path, x ?? null), onHost)
                })
    const opts: Opt[] = [
      ...(project && k.scope !== 'host' && f !== 'file'
        ? [['p', t('factorySettings.tui.editProject'), set(false)] as Opt]
        : []),
      ...(k.scope !== 'project' ? [['h', t('factorySettings.tui.editHost'), set(true)] as Opt] : []),
      ...(project && r.local !== undefined
        ? [
            ['r', t('factorySettings.resetTip'), () => put(patchAt(k.path, null), false)] as [
              string,
              string,
              () => unknown,
            ],
          ]
        : []),
    ]
    return {
      id: `key/${k.path}/${k.scope ?? ''}`,
      glyph: ['●', LAYER[f]],
      left: `${cut(name, pad).padEnd(pad)}  ${col(hv)}${project ? `  ${col(pv)}` : ''}`,
      right: off ? `${t('factorySettings.effortOff', { effort: off })} · ${from(f)}` : from(f),
      fg: off ? C.warn : r.struck && f !== 'file' ? C.dim : undefined,
      run: () => choose(`${name}: ${val(project ? r.eff : hostShown(r, k))} · ${from(f)}`, opts),
    }
  }

  // The pool: one list in the edited layer (the project's replaces the host's whole); r drops the project's.
  const pool = poolOf(view)
  const list = project ? pool.list : (pool.host ?? pool.list)
  const poolFrom: From = project ? pool.from : pool.host ? 'host' : 'default'
  const putPool = (l: ReviewerEntry[] | null) => put(poolPatch(l), !project)
  const poolRows: Item[] = [
    header('pool'),
    ...providers.map((x): Item => ({
      id: `provider/${x.key}`,
      left: `${x.agent} ${x.label ?? x.account} · ${t('factorySettings.pool.out', { time: fmtTime(x.until) })}`,
      right: t('factory.providerResume'),
      fg: C.warn,
      keep: true,
      run: () => run(call(host, 'factory.providerResume', { key: x.key }).then(reload)),
    })),
    ...list.map((e, i): Item => ({
      id: `pool/${i}`,
      glyph: ['●', LAYER[poolFrom]],
      left: `${i + 1}. ${reviewerText(e)}`,
      right: `${t(e.off ? 'factorySettings.pool.off' : 'factorySettings.pool.on')} · ${from(poolFrom)}`,
      fg: e.off ? C.dim : undefined,
      shift: (d) => run(putPool(moved(list, i, d))),
      run: () =>
        choose(`${i + 1}. ${reviewerText(e)}`, [
          [
            'o',
            t(e.off ? 'factorySettings.pool.on' : 'factorySettings.pool.off'),
            () =>
              putPool(list.map((x, j) => (j !== i ? x : e.off ? (({ off: _, ...on }) => on)(x) : { ...x, off: true }))),
          ],
          [
            'm',
            t('factorySettings.pool.model'),
            () =>
              pickModel(`${i + 1}. ${e.agent}`, [e.agent], (a, m) =>
                putPool(list.map((x, j) => (j === i ? entryOn(e, m, listing(call, host, a, project)) : x))),
              ),
          ],
          [
            'e',
            t('factorySettings.pool.effort'),
            () =>
              cycleEffort(e.agent, e.model ?? '', e.effort ?? '', `${i + 1}. ${reviewerText(e)}`, (x) => {
                const { effort: _e, ...rest } = e
                return putPool(list.map((y, j) => (j === i ? { ...rest, ...(x && { effort: x }) } : y)))
              }),
          ],
          ['d', t('factorySettings.pool.remove'), () => putPool(list.filter((_, j) => j !== i))],
          ...(project && pool.local ? [['r', t('factorySettings.resetTip'), () => putPool(null)] as Opt] : []),
        ]),
    })),
    {
      id: 'pool/add',
      left: `+ ${t('factorySettings.pool.add')}`,
      right: '',
      run: () =>
        pickModel(t('factorySettings.pool.add'), [...AGENTS], (agent, model) =>
          putPool([...list, { agent, ...(model && { model }) }]),
        ),
    },
  ]

  // Roles: each name over the layers; a write goes to the edited layer (a project's merges over the host's).
  const putRole = (name: string, r: Parameters<typeof rolePatch>[1]) => put(rolePatch(name, r), !project)
  const roles = rolesOf(view).filter((r) => project || r.host)
  const roleRows: Item[] = [
    header('roles'),
    ...roles.map((r): Item => {
      const role = project ? r.eff : r.host,
        f: From = project ? r.from : 'host'
      return {
        id: `role/${r.name}`,
        glyph: ['●', LAYER[f]],
        left: `${r.name.padEnd(12)} ${col(role?.model ?? '')}  ${cut((role?.brief ?? '').split('\n')[0]!, 50)}`,
        right: from(f),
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
                pickModel(`${r.name} · ${t('factorySettings.role.model')}`, ['claude'], (_, m) =>
                  putRole(r.name, { model: m || undefined }),
                ),
            ],
            ['d', t('factorySettings.role.remove'), () => putRole(r.name, null)],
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
            pickModel(`${n} · ${t('factorySettings.role.model')}`, ['claude'], async (_, model) =>
              prompt(`${n} · ${t('factorySettings.role.brief')}`, '', (brief) =>
                putRole(n, { brief: brief.trim(), ...(model && { model }) }),
              ),
            )
          },
        }),
    },
  ]

  return [
    projectRow,
    ...(view.warning ? [{ left: view.warning, right: '', fg: C.warn, keep: true }] : []),
    {
      left: `  ${t('factorySettings.col.key').padEnd(pad)}  ${col(t('factorySettings.from.host'))}${project ? `  ${col(t('factorySettings.project'))}` : ''}`,
      right: t('factorySettings.col.from'),
      fg: C.dim,
      keep: true,
    },
    ...FACTORY_GROUPS.flatMap((g) => [header(g), ...FACTORY_KEYS.filter((k) => k.group === g).map(keyRow)]),
    ...poolRows,
    ...roleRows,
  ]
}

// The modelPick menu: per agent its default, its listed models, and the typed id as is; a pick writes it, then back to
// the factory settings it came from (unless set opened another popup: a new role's brief).
export function modelPickItems(
  { host, project, q, pop }: { host: string; project?: ProjectId; q: string; pop: Extract<Pop, { k: 'menu' }> },
  { call, run, setPop }: { call: Client['call']; run: Run; setPop: SetPop },
): Item[] {
  const { agents, set } = pop.pick!
  const typed = q.trim()
  const done = (m: Pop | null): Pop | null => {
    if (m !== pop) return m
    for (let p = m.up; p; p = p.up) if (p.k === 'menu' && p.kind === 'facSettings') return p
    return null
  }
  const row = (agent: AgentKind, model: string, left: string): Item => ({
    left,
    right: '',
    keep: true,
    run: () => run(set(agent, model).then(() => setPop(done))),
  })
  return agents.flatMap((a) => {
    const models = listing(call, host, a, project)
    return [
      row(a, '', `${a} · ${t('common.default')}`),
      ...models.map((m) => ({ ...row(a, m.id, `${a} · ${m.name}`), right: m.name !== m.id ? m.id : '' })),
      ...(typed && !models.some((m) => m.id === typed)
        ? [row(a, typed, `${a} · ${t('models.use', { id: typed })}`)]
        : []),
    ]
  })
}
