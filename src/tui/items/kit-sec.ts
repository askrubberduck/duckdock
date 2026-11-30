// The kit editor's Tools and Skills and plugins as menus (items/kit-edit.ts opens them): the app's sections
// (kit-editor.tsx) as rows. Their draft and rules are src/client/kit-edit.ts.
import { KIT_AGENTS } from '../../agents.ts'
import {
  agentPicks,
  cmdOf,
  type KitDraft,
  ownInstall,
  marketSkillOn,
  plugAgent,
  pluginOn,
  toggleHostSkill,
  toggleMarketSkill,
  togglePlugin,
} from '../../client/kit-edit.ts'
import {
  dropped,
  inScript,
  SETUP_GROUPS,
  SETUP_ITEMS,
  type SetupId,
  setupKit,
  setupLines,
} from '../../client/setup-kit.ts'
import { t } from '../../i18n/index.ts'
import { DUCK_MARKET, duckFirst, duckSkillsFirst, recPlugin, recSkill } from '../../marketplaces.ts'
import type { AgentKind, Marketplace, MarketPlugin } from '../../protocol.ts'
import { C } from '../views.tsx'
import type { Item } from './pop.ts'

const box = (on: boolean) => (on ? '[x]' : '[ ]')
const REC = new Set<string>(SETUP_GROUPS.rec)
const head = (left: string, right: string, fold?: () => void): Item => ({
  left,
  right,
  fg: C.dim,
  keep: true,
  ...(fold && { run: fold }),
})

export type SecActs = {
  set: (f: (d: KitDraft) => KitDraft) => void
  fold: (key: string) => void // a group shut or open
}

// Tools: the groups of Prepare server but Required, a row an item; space ticks, enter folds a group or opens a tool's
// commands (cmds; none with a hand-written install.sh).
export function kitToolsItems(
  m: { d: KitDraft; open: Set<string>; name: string },
  a: SecActs & { cmds: (i: SetupId) => void },
): Item[] {
  const kit = setupKit({ items: m.d.items, lib: true }, m.name || 'kit'),
    on = new Set(kit.items),
    picked = new Set(m.d.items),
    own = ownInstall(m.d)
  const note = own ? [head(`  ${t('ke.ownInstall')}`, '')] : []
  return [
    ...note,
    ...(Object.entries(SETUP_GROUPS) as [keyof typeof SETUP_GROUPS, readonly (SetupId | 'hostd')[]][])
      .filter(([g]) => g !== 'req')
      .flatMap(([g, all]): Item[] => {
        const ids = all.filter((i): i is SetupId => i !== 'hostd')
        const shut = m.open.has(`t:${g}`)
        const rows = ids.map((i): Item => {
          const na = dropped(i, picked),
            by = kit.why[i],
            off = own && inScript(i) && !picked.has(i)
          const flip = () =>
            !na
            && !by
            && !off
            && a.set((d) => ({ ...d, items: picked.has(i) ? d.items.filter((x) => x !== i) : [...d.items, i] }))
          return {
            left: `    ${box(on.has(i) && !na)} ${i}`,
            right: [
              ...(REC.has(i) ? [t('ke.rec')] : []),
              ...(by ? [t('prep.kit.for', { list: by.join(', ') })] : []),
              ...(on.has(i) && setupLines(cmdOf(m.d, i, 'setup')).length ? [t('ke.t.badge')] : []),
              t(`prep.how.${SETUP_ITEMS[i].how}`),
              ...(na || own ? [] : [`${t('ke.t.opts')} ›`]),
            ].join('  '),
            fg: na || by || off ? C.faint : C.text,
            keep: true,
            run: na || own ? flip : () => a.cmds(i),
            keys: { space: flip },
          }
        })
        return [
          head(
            `${shut ? '▸' : '▾'} ${t(`prep.grp.${g}`)}`,
            t('prep.kit.count', { n: ids.filter((i) => on.has(i)).length, m: ids.length }),
            () => a.fold(`t:${g}`),
          ),
          ...(shut ? [] : rows),
        ]
      }),
  ]
}

export type PlugModel = {
  d: KitDraft
  ag: AgentKind
  open: Set<string>
  markets: Marketplace[] | null // the reading host's, for ag; null: not read yet
  err: string
  skills: string[] | null // the reading host's own (kit.capturable)
  dir: string
}
export type PlugActs = SecActs & {
  agent: (d: -1 | 1) => void // ←→: the next agent of the kit
  host: () => void // h: the next host to read on (none: Prepare server's)
  read: (m: Marketplace) => void // a marketplace not read yet, read
  addMarket: () => void // Add marketplace…: a prompt for its source
}

// Skills and plugins: the agents (←→), askrubberduck first, then connected and not connected marketplaces, a plugin
// by reference (space) with its skills under it (enter), single skills as files, and the host's own skills.
export function kitPlugItems(m: PlugModel, a: PlugActs): Item[] {
  const { d, ag } = m
  const keys = { left: () => a.agent(-1), right: () => a.agent(1), h: a.host }
  const row = (x: Item): Item => ({ ...x, keep: true, keys: { ...keys, ...x.keys } })
  const plug = plugAgent(ag)
  const skRow = (s: string, on: boolean, inPl: boolean, flip: () => void, pad: string) =>
    row({
      left: `${pad}${box(on || inPl)} ${s}`,
      right: [...(recSkill(s) ? [t('ke.rec')] : []), ...(inPl ? [t('ke.inPlugin')] : on ? [t('ke.file')] : [])].join(
        '  ',
      ),
      fg: inPl ? C.faint : C.text,
      ...(!inPl && { run: flip, keys: { space: flip } }),
    })
  const mSkills = (mp: Marketplace, pl: MarketPlugin, inPl: boolean, pad: string) =>
    pl.skills.map((s) =>
      skRow(
        s,
        marketSkillOn(d, ag, mp.name, pl.name, s),
        inPl,
        () => a.set((x) => toggleMarketSkill(x, ag, mp, pl.name, s)),
        pad,
      ),
    )
  const plRows = (mp: Marketplace, pl: MarketPlugin): Item[] => {
    const k = `${ag}/${mp.name}/${pl.name}`,
      on = pluginOn(d, ag, mp.name, pl.name),
      shown = m.open.has(k)
    const flip = () => a.set((x) => togglePlugin(x, ag, mp, pl.name))
    return [
      row({
        left: `    ${box(on)} ${pl.name}`,
        right: [
          ...(recPlugin(ag, pl.name) ? [t('ke.rec')] : []),
          ...(on ? [t('ke.byRef')] : []),
          ...(pl.skills.length ? [`${t('ke.skillsN', { n: pl.skills.length })} ${shown ? '▾' : '›'}`] : []),
        ].join('  '),
        run: () => a.fold(k),
        keys: { space: flip },
      }),
      ...(shown ? mSkills(mp, pl, on, '        ') : []),
    ]
  }
  const group = (mp: Marketplace): Item[] => {
    const k = `${ag}/${mp.name}`,
      shown = m.open.has(k),
      pls = mp.plugins ?? []
    return [
      row({
        left: `${shown ? '▾' : '▸'} ${mp.name}`,
        right: `${mp.source ?? t('ke.mp.withAgent', { agent: ag })}  ${t('prep.kit.count', { n: pls.filter((x) => pluginOn(d, ag, mp.name, x.name)).length, m: pls.length })}`,
        run: () => (!shown && mp.plugins === null && !mp.error && a.read(mp), a.fold(k)),
      }),
      ...(!shown
        ? []
        : mp.error
          ? [row({ left: `    ${mp.error}`, right: '', fg: C.err })]
          : pls.length
            ? pls.flatMap((pl) => (plug ? plRows(mp, pl) : mSkills(mp, pl, false, '    ')))
            : [row({ left: `    ${t('ke.mp.readLater')}`, right: '', fg: C.dim })]),
      ...(shown && !mp.connected && plug ? [row({ left: `    ${t('ke.mp.offNote')}`, right: '', fg: C.dim })] : []),
    ]
  }
  const lbl = (s: string) => row({ left: s, right: '', fg: C.dim })
  const list = duckFirst(m.markets ?? [])
  const duck = list.filter((x) => x.name === DUCK_MARKET),
    rest = list.filter((x) => x.name !== DUCK_MARKET)
  const hk = `${ag}/host`,
    hostShown = m.open.has(hk),
    skills = duckSkillsFirst(m.skills ?? [])
  const fromHost = [
    lbl(t('kits.addHostTitle')),
    row({
      left: `${hostShown ? '▾' : '▸'} ${t('ke.onHost', { host: d.read })}`,
      right: `${m.dir}  ${t('prep.kit.count', { n: d.hostSkills[ag]?.length ?? 0, m: skills.length })}`,
      run: () => a.fold(hk),
    }),
    ...(hostShown
      ? skills.map((s) =>
          skRow(s, !!d.hostSkills[ag]?.includes(s), false, () => a.set((x) => toggleHostSkill(x, ag, s)), '    '),
        )
      : []),
  ]
  return [
    row({
      left: KIT_AGENTS.filter((g) => d.agents.includes(g))
        .map((g) => {
          const n = agentPicks(d, g)
          return g === ag ? `[${g}${n ? ` · ${n}` : ''}]` : `${g}${n ? ` · ${n}` : ''}`
        })
        .join('  '),
      right: t('ke.readOnFixed', { host: d.read }),
      fg: C.accent,
    }),
    lbl(t('ke.legend')),
    ...(m.err ? [row({ left: m.err, right: '', fg: C.err })] : []),
    ...(ag === 'antigravity' ? [lbl(t('ke.agyNote'))] : ag === 'opencode' ? [lbl(t('ke.ocNote'))] : []),
    ...duck.flatMap(group),
    ...(ag === 'antigravity'
      ? [lbl(t('ke.agyFrom', { host: d.read })), ...rest.filter((x) => x.connected).flatMap(group)]
      : []),
    ...(plug && ag !== 'antigravity'
      ? [
          lbl(t('ke.conn', { host: d.read })),
          ...rest.filter((x) => x.connected).flatMap(group),
          lbl(t('ke.off')),
          ...rest.filter((x) => !x.connected).flatMap(group),
          row({ left: `+ ${t('ke.mp.add')}…`, right: '', fg: C.accent, run: a.addMarket }),
        ]
      : []),
    ...(ag !== 'antigravity' ? fromHost : []),
  ]
}
