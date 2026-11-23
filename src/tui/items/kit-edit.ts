import { KIT_AGENTS } from '../../agents.ts'
import {
  addTake,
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
  textPath,
} from '../../client/kit-edit.ts'
import { t } from '../../i18n/index.ts'
import type { AgentKind, KitShow, LibraryKit } from '../../protocol.ts'
import { C } from '../views.tsx'
import type { Item, Pop, Run, SetPop } from './pop.ts'

export type KitEditModel = { kit: LibraryKit; show: KitShow; d: KitDraft; lib: LibraryKit[] }
export type KitEditDeps = {
  hosts: () => string[] // the hosts a capture may come from (captureHosts)
  capturable: (host: string, agent: AgentKind) => Promise<Partial<Picks>>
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

// /kits › p: the kit's editor as a menu: its name, description and agents (enter: a prompt), a row a part (space or d:
// removed, back; enter or t: its text in $EDITOR), then add from a host, from another kit or written, kit.toml, and
// Save. Each change draws the menu again; esc leaves without saving.
export function openKitEdit(m: KitEditModel, x: KitEditDeps, up?: Pop, box = { d: m.d }) {
  box.d = m.d // the latest draft: a pick that loads meanwhile adds to it, not to the one it opened from
  x.setPop((p) => {
    const was =
      p?.k === 'menu' && p.kind === 'kitEdit' ? p : p?.up?.k === 'menu' && p.up.kind === 'kitEdit' ? p.up : null
    // back: where esc and a save lead, the popup the editor opened from
    const back = up ?? (was ? was.up : (p ?? undefined))
    const set = (f: (d: KitDraft) => KitDraft) => openKitEdit({ ...m, d: f(box.d) }, x, back, box)
    const save = (n: KitEditModel) => x.save(n).then(() => x.setPop(back ?? null))
    return {
      k: 'menu',
      kind: 'kitEdit',
      q: '',
      idx: was?.idx ?? 0,
      title: t('kits.editTitle', { name: m.kit.title ?? m.kit.name }),
      rows: kitEditItems(m, { ...x, save, set }),
      ...(back && { up: back }),
    }
  })
}

type Acts = KitEditDeps & { set: (f: (d: KitDraft) => KitDraft) => void }
export function kitEditItems({ kit, show, d, lib }: KitEditModel, a: Acts): Item[] {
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
        text: KIT_AGENTS.map((g, i) => `${i + 1} ${g}`).join('  '),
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
    row(`${t('kits.newName')}: ${d.title || kit.name}`, () =>
      prompt(t('kits.newName'), d.title, (x) => a.set((c) => ({ ...c, title: x }))),
    ),
    { left: t('kits.editFile', { file: `${kit.name}.ddkit` }), right: '', fg: C.dim, keep: true },
    row(`${t('kits.editDesc')}: ${d.desc || '—'}`, () =>
      prompt(t('kits.editDesc'), d.desc, (x) => a.set((c) => ({ ...c, desc: x }))),
    ),
    row(`${t('kits.newFor')}: ${d.agents.join(', ') || '—'}`, () =>
      prompt(t('kits.newFor'), d.agents.join(', '), (x) => {
        const agents = KIT_AGENTS.filter((g) => x.split(/[\s,]+/).includes(g))
        if (agents.length) a.set((c) => ({ ...c, agents }))
        else a.note(t('tui.kits.agentsBad', { agents: KIT_AGENTS.join(', ') }))
      }),
    ),
    ...parts,
    ...mcp,
    ...(show.tools.length
      ? [{ left: t('kits.toolsShown', { names: show.tools.join(', ') }), right: '', fg: C.dim, keep: true }]
      : []),
    row(t('kits.addHost'), fromHost, C.accent),
    row(t('kits.addKit'), fromKit, C.accent),
    row(t('kits.addWrite'), write, C.accent),
    row('kit.toml', () => text('kit.toml'), C.accent),
    row(t('kits.save'), () => void a.run(a.save({ kit, show, d, lib })), C.ok),
  ]
}

// A check per name, a check per group (all or none); the last row adds what is checked. esc: back, nothing added.
export function openKitPick(
  names: Partial<Picks>,
  sel: Picks,
  x: { setPop: SetPop; title: string; add: (p: Picks) => void },
) {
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
