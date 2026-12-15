import { policyOf } from '../../client/factory-keys.ts'
import { type Capacity, FAC_ON, type FacOn } from '../../client/factory-reads.ts'
import { AGENT_NAME } from '../../client/look.ts'
import { configName, configOf, nextEffort, slotOf, type Slot } from '../../client/models.ts'
import { modelsOf } from '../../client/scope.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { AGENTS, type AgentConfig, type ProjectId, type SettingsView } from '../../protocol.ts'
import { C } from '../views.tsx'
import { heading, note, type Item, type Pop, type Run, type SetPop } from './pop.ts'

// view: settings.get of the host, the app layer dock.json's, undefined while it loads; groups:
// the capacity by host group (useCapacity), null while it loads; slots: the loadout, listed first in the builder pick.
export type FacSettingsModel = {
  host: string
  view?: SettingsView
  groups: Capacity | null
  own: string[] // the hosts with their own policy values (useOwnPolicy)
  slots: Slot[] | undefined
}
// put: a patch into the app layer, then the view again; setHosts: a group's on or slots to each of its hosts.
export type FacSettingsActions = {
  run: Run
  setPop: SetPop
  clock: () => number
  put: (patch: unknown) => Promise<unknown>
  setHosts: (hosts: string[], factory: { wip: number } | { on: boolean | null }) => Promise<unknown>
  clearOwn: (hosts: string[]) => Promise<unknown>
}
const ROUNDS = [1, 2, 3]
const SLOTS = [1, 2, 3, 4]
const ONS = Object.keys(FAC_ON) as FacOn[]
const ON_KEY: Record<FacOn, string> = { on: 'o', auto: 'a', off: 'f' }

// The factory settings, as the app's page: one policy for all projects (the app layer) in three blocks; the hosts set
// only their capacity, by host group. A row's hint shows over its choice.
export function factorySettingsItems(
  { host, view, groups, own, slots }: FacSettingsModel,
  { run, setPop, clock, put, setHosts, clearOwn }: FacSettingsActions,
): Item[] {
  if (!view) return [note(t('common.loading'))]
  const p = policyOf(view, true)
  const choose = (text: string, hint: string, opts: Record<string, () => unknown>) =>
    setPop({ k: 'choose', at: clock(), text, hint, opts })
  const onOff = (on: boolean) => t(on ? 'tui.on' : 'tui.off')
  return [
    { left: t('factorySettings.lead'), right: '', fg: C.dim, keep: true },
    heading(t('factorySettings.block.run')),
    {
      id: 'builder',
      left: t('factorySettings.row.builder'),
      right: configName(p.builder),
      run: () =>
        setPop((m) => ({
          k: 'menu',
          kind: 'modelPick',
          q: '',
          idx: 0,
          host,
          title: `${t('factorySettings.row.builder')} · ${t('factorySettings.hint.builder')}`,
          pick: { agents: AGENTS, cur: p.builder, slots, set: (c) => put(p.builderPatch(c)) },
          up: m ?? undefined,
        })),
    },
    {
      id: 'retries',
      left: t('factorySettings.row.retries'),
      right: String(p.retries),
      run: () =>
        choose(
          `${t('factorySettings.row.retries')}: ${t('factorySettings.hint.retries')}`,
          ROUNDS.join(' · '),
          Object.fromEntries(ROUNDS.map((n) => [String(n), () => run(put(p.retriesPatch(n)))])),
        ),
    },
    ...(own.length
      ? [
          {
            id: 'own',
            left: t('factorySettings.own', { hosts: own.join(', ') }),
            right: t('factorySettings.ownClear'),
            fg: C.dim,
            run: () => run(clearOwn(own)),
          },
        ]
      : []),
    heading(t('factorySettings.block.gate')),
    { left: t('factorySettings.row.check'), right: t('factorySettings.hint.check'), fg: C.dim, keep: true },
    {
      id: 'review',
      left: t('factorySettings.row.review'),
      right: onOff(p.review),
      keep: true,
      run: () => run(put(p.reviewPatch(!p.review))),
    },
    heading(t('factorySettings.block.capacity')),
    { left: t('factorySettings.slots.hint'), right: '', fg: C.dim, keep: true },
    ...(groups ?? []).map(({ g, hosts, wip, on, busy, total }): Item => ({
      id: `group/${g.id}`,
      left: `${g.name} · ${t('factorySettings.slots.hosts', { n: hosts.length })}`,
      right: [
        ...(on === 'off'
          ? []
          : [t('factorySettings.slots.busy', { busy, total: total ?? t('factorySettings.slots.noCap') })]),
        `${t('factorySettings.slots.enabled')}: ${on ? t(`factorySettings.on.${on}`) : '—'}`,
        `${t('factorySettings.slots.perHost')}: ${wip ?? '—'}`,
      ].join(' · '),
      fg: on === 'off' ? C.dim : undefined,
      run: hosts.length
        ? () =>
            choose(
              g.name,
              `${ONS.map((x) => `${ON_KEY[x]} ${t(`factorySettings.on.${x}`)}`).join(' · ')} · ${SLOTS.join(' ')} ${t('factorySettings.slots.perHost')}`,
              {
                ...Object.fromEntries(ONS.map((x) => [ON_KEY[x], () => run(setHosts(hosts, { on: FAC_ON[x] }))])),
                ...Object.fromEntries(SLOTS.map((n) => [String(n), () => run(setHosts(hosts, { wip: n }))])),
              },
            )
        : undefined,
    })),
    ...((out) => (out.length ? [note(t('factorySettings.slots.except', { hosts: out.join(', ') }))] : []))(
      (groups ?? []).flatMap((r) => r.out),
    ),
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
