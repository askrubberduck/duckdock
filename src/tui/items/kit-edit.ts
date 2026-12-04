import { AGENT_TRAITS, KIT_AGENTS } from '../../agents.ts'
import {
  addTake,
  agentPicks,
  type CmdField,
  cmdChanged,
  cmdOf,
  draftParts,
  type KitDraft,
  kitPicks,
  NO_PICKS,
  type PartGroup,
  PART_NAME,
  pathFor,
  type Picks,
  PICK_GROUPS,
  picksPaths,
  removeMcp,
  removePart,
  resetCmd,
  setCmd,
  textPath,
} from '../../client/kit-edit.ts'
import { AGENT_NAME } from '../../client/look.ts'
import { type SetupId, setupKit } from '../../client/setup-kit.ts'
import { t } from '../../i18n/index.ts'
import { marketOfSource } from '../../marketplaces.ts'
import type { AgentKind, KitShow, LibraryKit, Marketplace } from '../../protocol.ts'
import { C } from '../views.tsx'
import { kitPlugItems, kitToolsItems } from './kit-sec.ts'
import type { Item, Pop, Run, SetPop } from './pop.ts'

type KitEditModel = { kit: LibraryKit; show: KitShow; d: KitDraft; lib: LibraryKit[] }
export type KitEditDeps = {
  hosts: () => string[] // the hosts a capture may come from (captureHosts)
  capturable: (host: string, agent: AgentKind) => Promise<Partial<Picks> & { dir?: string }>
  markets: (host: string, agent: AgentKind) => Promise<Marketplace[]> // kit.marketplaces
  // kit.marketplace; name undefined: the one added from source, by its marketplace.json's name
  market: (host: string, agent: AgentKind, name: string | undefined, source?: string) => Promise<Marketplace>
  show: (name: string) => Promise<KitShow> // another library kit's
  file: (path: string) => Promise<string> // the kit's file's text
  editor: (text: string, path: string) => Promise<string | null> // $EDITOR on it here; null: unchanged
  save: (m: KitEditModel) => Promise<unknown>
  note: (text: string) => void
  clock: () => number
  run: Run
  setPop: SetPop
}
const GROUP = {
  skills: 'kits.newSkills',
  agents: 'kits.newAgents',
  commands: 'kits.newCommands',
  mcp: 'kits.partMcp',
} as const satisfies Record<PartGroup, string>
type Sec = 'tools' | 'plug' | 'parts'
const SECS: Sec[] = ['tools', 'plug', 'parts']
const SEC_NAME = { tools: 'ke.sec.tools', plug: 'ke.sec.plug', parts: 'kits.parts' } as const
// The editor's own state beside the draft: the agent shown, the groups shut or open, what the reading host told.
type Box = {
  d: KitDraft
  ag: AgentKind
  open: Set<string>
  markets: Record<string, Marketplace[] | string> // host\0agent: its marketplaces, or why they could not be read
  skills: Record<string, { dir: string; skills: string[] }> // host\0agent: its own skills
}

// /kits › p: the kit's editor as a menu: its name, description and agents (enter: a prompt), its sections Tools, Skills
// and plugins, and Contents (each a menu of its own, esc back here), kit.toml, and Save. Each change draws the menus
// again; esc leaves without saving.
export function openKitEdit(m: KitEditModel, x: KitEditDeps, up?: Pop) {
  const box: Box = { d: m.d, ag: m.d.agents[0] ?? 'claude', open: new Set(), markets: {}, skills: {} }
  const name = m.kit.title ?? m.kit.name
  const title = t('kits.editTitle', { name })
  const secTitle = (s: Sec) => `${name} › ${t(SEC_NAME[s])}`
  const secOf = (p: Pop | undefined) =>
    p?.k === 'menu' && p.kind === 'kitSec' ? SECS.find((s) => secTitle(s) === p.title) : undefined
  const ours = (p: Pop | undefined) => (p?.k === 'menu' && p.kind === 'kitEdit' && p.title === title) || !!secOf(p)
  let back = up
  const cur = (): KitEditModel => ({ ...m, d: box.d })
  const main = (was?: Pop): Pop => ({
    k: 'menu',
    kind: 'kitEdit',
    q: '',
    idx: was?.k === 'menu' ? was.idx : 0,
    title,
    rows: kitEditItems(cur(), { ...x, save, set, sec: openSec }),
    ...(back && { up: back }),
  })
  const sec = (s: Sec, was: Pop | undefined, under: Pop): Pop => ({
    k: 'menu',
    kind: 'kitSec',
    q: '',
    idx: was?.k === 'menu' ? was.idx : 0,
    title: secTitle(s),
    rows: secRows(s),
    up: under,
  })
  // our nearest popup drawn again (a prompt or a pick over it closes: its change is in)
  const fresh = (p: Pop): Pop => {
    const s = secOf(p)
    return s ? sec(s, p, main(p.up)) : main(p)
  }
  const redraw = () =>
    x.setPop((p) => {
      let q = p ?? undefined
      while (q && !ours(q)) q = q.up
      return q ? fresh(q) : p
    })
  const soft = () => x.setPop((p) => (p && ours(p) ? fresh(p) : p)) // a read that lands: a prompt open stays
  function set(f: (d: KitDraft) => KitDraft) {
    box.d = f(box.d)
    redraw()
  }
  function save(n: KitEditModel) {
    return x.save(n).then(() => x.setPop(back ?? null))
  }
  function openSec(s: Sec) {
    x.setPop((p) => (p && ours(p) ? sec(s, undefined, main(p)) : p))
  }
  const fold = (k: string) => {
    box.open = new Set(box.open.has(k) ? [...box.open].filter((y) => y !== k) : [...box.open, k])
    redraw()
  }
  // A tool's Install and Setup (enter on its row): i its install in a prompt, s its setup in $EDITOR, r both back to
  // duckdock's. A change draws Tools again.
  const cmds = (i: SetupId) =>
    x.setPop((p) => {
      const d = box.d
      const line = (f: CmdField) =>
        `${t(f === 'install' ? 'ke.t.inst' : 'ke.t.setup')}${cmdChanged(d, i, f) ? `  ${t('ke.t.changed')}` : ''}\n  ${cmdOf(d, i, f).replaceAll('\n', '\n  ') || t('ke.t.setupPh')}`
      return {
        k: 'choose',
        at: x.clock(),
        title: i,
        text: [line('install'), line('setup'), '', t('ke.t.askNote')].join('\n'),
        hint: t('tui.kits.cmdKeys'),
        up: p ?? undefined,
        opts: {
          i: () =>
            x.setPop((q) => ({
              k: 'rename',
              text: t('ke.t.inst'),
              q: cmdOf(box.d, i, 'install'),
              up: q ?? undefined,
              save: async (v) => set((c) => setCmd(c, i, 'install', v)),
            })),
          s: () =>
            void x.run(
              x
                .editor(cmdOf(box.d, i, 'setup'), `${i}-setup.sh`)
                .then((v) => v !== null && set((c) => setCmd(c, i, 'setup', v))),
            ),
          r: () => set((c) => resetCmd(resetCmd(c, i, 'install'), i, 'setup')),
        },
      }
    })
  const key = () => `${box.d.read}\0${box.ag}`
  const secRows = (s: Sec): Item[] => {
    if (s === 'tools') return kitToolsItems({ d: box.d, open: box.open, name: m.kit.name }, { set, fold, cmds })
    if (s === 'parts') return kitPartsItems(cur(), { ...x, set })
    const k = key(),
      ag = box.ag
    if (!(k in box.markets)) {
      box.markets[k] = []
      void x.markets(box.d.read, ag).then(
        (l) => ((box.markets[k] = l), soft()),
        (e: unknown) => ((box.markets[k] = e instanceof Error ? e.message : String(e)), soft()),
      )
    }
    if (!(k in box.skills) && AGENT_TRAITS[ag].capture) {
      box.skills[k] = { dir: '', skills: [] }
      void x.capturable(box.d.read, ag).then(
        (w) => ((box.skills[k] = { dir: w.dir ?? '', skills: w.skills ?? [] }), soft()),
        () => {},
      )
    }
    const ms = box.markets[k]
    const put = (mp: Marketplace) => {
      const l = Array.isArray(box.markets[k]) ? box.markets[k] : []
      box.markets[k] = l.some((y) => y.name === mp.name) ? l.map((y) => (y.name === mp.name ? mp : y)) : [...l, mp]
      soft()
    }
    const agents = KIT_AGENTS.filter((g) => box.d.agents.includes(g))
    const hosts = x.hosts()
    return kitPlugItems(
      {
        d: box.d,
        ag,
        open: box.open,
        markets: Array.isArray(ms) ? ms : null,
        err: typeof ms === 'string' ? ms : '',
        skills: box.skills[k]?.skills ?? null,
        dir: box.skills[k]?.dir ?? '',
      },
      {
        set,
        fold,
        agent: (dir) => {
          const i = agents.indexOf(box.ag)
          box.ag = agents[(i + dir + agents.length) % agents.length] ?? box.ag
          redraw()
        },
        host: () => {
          const to = hosts[(hosts.indexOf(box.d.read) + 1) % hosts.length]
          if (to && to !== box.d.read) set((d) => ({ ...d, read: to, market: [], hostSkills: {} }))
        },
        read: (mp) =>
          void x
            .market(box.d.read, ag, mp.name, mp.source ?? undefined)
            .then(put, (e: unknown) => put({ ...mp, plugins: [], error: e instanceof Error ? e.message : String(e) })),
        addMarket: () =>
          x.setPop((p) => ({
            k: 'rename',
            text: `${t('ke.mp.add')} (${t('ke.mp.addPh')}): `,
            q: '',
            up: p ?? undefined,
            save: async (v) => {
              const src = marketOfSource(v)
              if (!src) return x.note(t('ke.mp.addHint'))
              const mp = await x.market(box.d.read, ag, undefined, src)
              box.open = new Set([...box.open, `${ag}/${mp.name}`])
              put(mp)
            },
          })),
      },
    )
  }
  x.setPop((p) => {
    back = up ?? p ?? undefined
    return main()
  })
}

type Acts = KitEditDeps & { set: (f: (d: KitDraft) => KitDraft) => void; sec: (s: Sec) => void }
export function kitEditItems({ kit, show, d, lib }: KitEditModel, a: Acts): Item[] {
  const prompt = (text: string, q: string, save: (v: string) => void) =>
    a.setPop((p) => ({ k: 'rename', text, q, up: p ?? undefined, save: async (v) => save(v) }))
  const text = (path: string) =>
    void a.run(
      (d.put[path] !== undefined ? Promise.resolve(d.put[path]!) : a.file(path))
        .then((was) => a.editor(was, path))
        .then((v) => v !== null && a.set((c) => ({ ...c, put: { ...c.put, [path]: v } }))),
    )
  const row = (left: string, run: () => unknown, fg = C.text): Item => ({ left, right: '', run, keep: true, fg })
  const v = draftParts(d, show)
  const n = {
    tools: setupKit({ items: d.items, lib: true }, kit.name).items.length,
    plug: KIT_AGENTS.reduce((s, g) => s + agentPicks(d, g), 0),
    parts: v.parts.filter((x) => !x.gone && x.group !== 'toml').length + v.mcp.filter((x) => !x.gone).length,
  }
  return [
    row(`${t('kits.newName')}: ${d.title || kit.name}`, () =>
      prompt(t('kits.newName'), d.title, (x) => a.set((c) => ({ ...c, title: x }))),
    ),
    { left: t('kits.editFile', { file: `${kit.name}.ddkit` }), right: '', fg: C.dim, keep: true },
    row(`${t('kits.editDesc')}: ${d.desc || '—'}`, () =>
      prompt(t('kits.editDesc'), d.desc, (x) => a.set((c) => ({ ...c, desc: x }))),
    ),
    row(
      `${t('kits.newFor')}: ${KIT_AGENTS.map((g) => `[${d.agents.includes(g) ? 'x' : ' '}] ${AGENT_NAME[g]}`).join('  ')}`,
      () =>
        prompt(t('kits.newFor'), d.agents.map((g) => AGENT_NAME[g]).join(', '), (x) => {
          // ids or names, any case: each name holds its id as a word ("Claude Code" has "claude")
          const words = x.toLowerCase().split(/[\s,]+/)
          const agents = KIT_AGENTS.filter((g) => words.includes(g))
          if (agents.length) a.set((c) => ({ ...c, agents }))
          else a.note(t('tui.kits.agentsBad', { agents: KIT_AGENTS.map((g) => AGENT_NAME[g]).join(', ') }))
        }),
    ),
    ...SECS.map((s): Item => ({ left: t(SEC_NAME[s]), right: `${n[s]}  ›`, run: () => a.sec(s), keep: true })),
    row('kit.toml', () => text('kit.toml'), C.accent),
    row(t('kits.save'), () => void a.run(a.save({ kit, show, d, lib })), C.ok),
  ]
}

// Contents: a row a part (space or d: removed, back; enter or t: its text in $EDITOR), its MCP servers, then add from a
// host, from another kit or written.
export function kitPartsItems({ kit, show, d, lib }: KitEditModel, a: Omit<Acts, 'sec'>): Item[] {
  const prompt = (text: string, q: string, save: (v: string) => void) =>
    a.setPop((p) => ({ k: 'rename', text, q, up: p ?? undefined, save: async (v) => save(v) }))
  const text = (path: string) =>
    void a.run(
      (d.put[path] !== undefined ? Promise.resolve(d.put[path]!) : a.file(path))
        .then((was) => a.editor(was, path))
        .then((v) => v !== null && a.set((c) => ({ ...c, put: { ...c.put, [path]: v } }))),
    )
  const v = draftParts(d, show)
  const row = (left: string, run: () => unknown, fg = C.text): Item => ({ left, right: '', run, keep: true, fg })
  const canText = (x: (typeof v.parts)[number]) =>
    !x.gone && (v.have.includes(x.p) || d.put[textPath(x.p)] !== undefined)
  const parts = v.parts
    .filter((x) => x.group !== 'toml')
    .map((x): Item => ({
      left: `${x.group === 'toml' ? x.p : t(`kits.part.${x.group}`)} · ${x.name}`,
      right: x.fresh ? t('kits.partNew') : x.gone ? t('kits.partGone') : x.edited ? t('kits.partEdited') : '',
      fg: x.gone ? C.faint : x.fresh ? C.ok : C.text,
      keep: true,
      run: () => canText(x) && text(textPath(x.p)),
      keys: {
        space: () => a.set((c) => removePart(c, x)),
        d: () => a.set((c) => removePart(c, x)),
        t: () => canText(x) && text(textPath(x.p)),
      },
    }))
  const mcp = v.mcp.map((s): Item => ({
    left: `${t('kits.partMcp')} · ${s.n}`,
    right: s.fresh ? t('kits.partNew') : s.gone ? t('kits.partGone') : '',
    fg: s.gone ? C.faint : s.fresh ? C.ok : C.text,
    keep: true,
    keys: { space: () => a.set((c) => removeMcp(c, s)), d: () => a.set((c) => removeMcp(c, s)) },
  }))
  const fromHost = () => {
    const hosts = a.hosts()
    if (!hosts.length) return a.note(t('kits.noCaptureHost'))
    const agents = (host: string) =>
      a.setPop((p) => ({
        k: 'choose',
        at: a.clock(),
        text: KIT_AGENTS.map((g, i) => `${i + 1} ${AGENT_NAME[g]}`).join('  '),
        up: p ?? undefined,
        opts: Object.fromEntries(
          KIT_AGENTS.map((g, i) => [
            String(i + 1),
            () =>
              void a.run(
                a.capturable(host, g).then((names) =>
                  openKitPick(
                    names,
                    d.fromHost?.host === host && d.fromHost.agent === g ? d.fromHost.picks : NO_PICKS,
                    {
                      ...a,
                      title: t('kits.addHostTitle'),
                      add: (picks) => a.set((c) => ({ ...c, fromHost: { host, agent: g, picks } })),
                    },
                  ),
                ),
              ),
          ]),
        ),
      }))
    if (hosts.length === 1) return agents(hosts[0]!)
    a.setPop((p) => ({
      k: 'menu',
      kind: 'kitPick',
      q: '',
      idx: 0,
      title: t('kits.newHost'),
      up: p ?? undefined,
      rows: hosts.map((h) => ({ left: h, right: '', run: () => agents(h) })),
    }))
  }
  const others = lib.filter((k) => k.name !== kit.name && !k.missing)
  const fromKit = () =>
    others.length
      ? a.setPop((p) => ({
          k: 'menu',
          kind: 'kitPick',
          q: '',
          idx: 0,
          title: t('kits.pickKit'),
          up: p ?? undefined,
          rows: others.map((k) => ({
            left: k.title ?? k.name,
            right: k.title ? k.name : '',
            run: () =>
              void a.run(
                a.show(k.name).then((s) =>
                  openKitPick(kitPicks(s), NO_PICKS, {
                    ...a,
                    title: t('kits.addKitTitle'),
                    add: (picks) => a.set((c) => addTake(c, { kit: k.name, paths: picksPaths(picks), mcp: picks.mcp })),
                  }),
                ),
              ),
          })),
        }))
      : a.note(t('kits.noOther'))
  // "skills/name", "agents/name", "commands/name" or "instructions": its file in $EDITOR, from a template.
  const write = () =>
    prompt(t('tui.kits.writePrompt'), '', (line) => {
      const [kind, name = ''] = line.trim().split('/')
      const k = (['skills', 'agents', 'commands', 'instructions'] as const).find((x) => x === kind)
      if (!k || (k !== 'instructions' && !PART_NAME.test(name))) return a.note(t('tui.kits.writePrompt'))
      const path = pathFor(k, name)
      void a.run(
        a
          .editor(d.put[path] ?? (k === 'skills' ? `---\nname: ${name}\ndescription: \n---\n` : ''), path)
          .then((v) => v?.trim() && a.set((c) => ({ ...c, put: { ...c.put, [path]: v } }))),
      )
    })
  return [
    ...parts,
    ...mcp,
    row(t('kits.addHost'), fromHost, C.accent),
    row(t('kits.addKit'), fromKit, C.accent),
    row(t('kits.addWrite'), write, C.accent),
  ]
}

// A check per name, a check per group (all or none); the last row adds what is checked. esc: back, nothing added.
function openKitPick(names: Partial<Picks>, sel: Picks, x: { setPop: SetPop; title: string; add: (p: Picks) => void }) {
  const again = (s: Picks) =>
    x.setPop((p) => {
      const rows = kitPickItems(names, s, { again, add: x.add })
      return p?.k === 'menu' && p.kind === 'kitPick' && p.title === x.title
        ? { ...p, rows }
        : { k: 'menu', kind: 'kitPick', q: '', idx: 0, title: x.title, rows, ...(p && { up: p }) }
    })
  again(sel)
}

export function kitPickItems(
  names: Partial<Picks>,
  sel: Picks,
  a: { again: (p: Picks) => void; add: (p: Picks) => void },
): Item[] {
  const box = (on: boolean) => (on ? '[x]' : '[ ]')
  const groups = PICK_GROUPS.filter((g) => names[g]?.length)
  if (!groups.length) return [{ left: t('kits.nothingThere'), right: '', fg: C.dim, keep: true }]
  const n = groups.reduce((s, g) => s + sel[g].length, 0)
  return [
    ...groups.flatMap((g): Item[] => {
      const all = names[g]!,
        on = sel[g]
      const flip = () => a.again({ ...sel, [g]: on.length === all.length ? [] : all })
      return [
        {
          left: `${box(on.length === all.length)} ${t(GROUP[g])} · ${on.length}/${all.length}`,
          right: '',
          keep: true,
          run: flip,
          keys: { space: flip },
        },
        ...all.map((name): Item => {
          const it = () => a.again({ ...sel, [g]: on.includes(name) ? on.filter((y) => y !== name) : [...on, name] })
          return { left: `    ${box(on.includes(name))} ${name}`, right: '', keep: true, run: it, keys: { space: it } }
        }),
      ]
    }),
    { left: `${t('kits.add')} (${n})`, right: '', fg: C.ok, run: () => a.add(sel) },
  ]
}
