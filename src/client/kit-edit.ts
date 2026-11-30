// A kit's edit as the app and the TUI make it (Settings › Kits' Edit and New kit, Prepare server's Kit): a draft of
// its tools, plugins, skills and parts, its parts as the editor lists them, and its save (kit.edit from the version
// shown; skills and parts from a host captured there first and relayed as its merge). Free of node and zod: the app
// bundles it.
import { AGENT_TRAITS, type AgentTraits, PLUGIN_AGENTS } from '../agents.ts'
import { t } from '../i18n/index.ts'
import type { AgentKind, KitShow, LibraryKit, Marketplace, Method, Params, Result } from '../protocol.ts'
import { download, uploaded } from './attach.ts'
import {
  installLine,
  type KitPlugin,
  SETUP_ITEMS,
  type SetupCmd,
  type SetupCmds,
  type SetupId,
  setupIn,
  setupKit,
  setupLine,
} from './setup-kit.ts'

// The hosts a capture may come from: connected, no hub's member (its hub is the source).
export const captureHosts = (hosts: { name: string; connected: boolean; member?: { name?: string } }[]) =>
  hosts.filter((h) => h.connected && !h.member?.name).map((h) => h.name)
export type PartGroup = 'skills' | 'agents' | 'commands' | 'mcp'
export type Picks = Record<PartGroup, string[]>
export const NO_PICKS: Picks = { skills: [], agents: [], commands: [], mcp: [] }
export const PICK_GROUPS: PartGroup[] = ['skills', 'agents', 'commands', 'mcp']

// A kit path's part: a skill is its dir, the rest their files.
export const partOf = (path: string) => (path.startsWith('skills/') ? path.split('/').slice(0, 2).join('/') : path)
export const partGroup = (p: string) =>
  p.startsWith('skills/')
    ? 'skills'
    : p.startsWith('agents/')
      ? 'agents'
      : p.startsWith('commands/')
        ? 'commands'
        : p === 'instructions.md'
          ? 'instructions'
          : p === 'install.sh'
            ? 'install'
            : 'toml'
export const partName = (p: string) => (p.includes('/') ? p.split('/')[1]!.replace(/\.md$/, '') : p)
// The file a part's text is: a skill's SKILL.md.
export const textPath = (p: string) => (p.startsWith('skills/') ? `${p}/SKILL.md` : p)
// A new part's file, by its kind and name.
export const pathFor = (kind: 'skills' | 'agents' | 'commands' | 'instructions', name: string) =>
  kind === 'skills' ? `skills/${name}/SKILL.md` : kind === 'instructions' ? 'instructions.md' : `${kind}/${name}.md`
export const PART_NAME = /^[A-Za-z0-9][\w.-]{0,63}$/ // as src/kit.ts PART
// Picked names as kit paths (a skill: its dir).
export const picksPaths = (p: Picks) => [
  ...p.skills.map((n) => `skills/${n}`),
  ...p.agents.map((n) => `agents/${n}.md`),
  ...p.commands.map((n) => `commands/${n}.md`),
]
// A kit's parts by group, as a pick offers them (another kit's, for take).
export function kitPicks(show: KitShow): Picks {
  const parts = [...new Set(show.files.map((f) => partOf(f.path)))]
  const of = (g: string) => parts.filter((p) => partGroup(p) === g).map(partName)
  return { skills: of('skills'), agents: of('agents'), commands: of('commands'), mcp: show.mcp }
}
export const enc = (s: string) => new TextEncoder().encode(s).toBase64()
export const dec = (b: string) => new TextDecoder().decode(Uint8Array.fromBase64(b))

export type KitTake = { kit: string; paths: string[]; mcp: string[] }
// A marketplace plugin's skills the kit copies as files (kit.capture's market), by the agent whose marketplaces show it.
type MarketPick = { agent: AgentKind; marketplace: string; source?: string; plugin: string; skills: string[] }
export type KitDraft = {
  title: string
  desc: string
  agents: AgentKind[]
  drop: string[] // parts
  dropMcp: string[]
  put: Record<string, string> // path -> text
  take: KitTake[]
  fromHost: { host: string; agent: AgentKind; picks: Picks } | null
  items: SetupId[] // its tools as setup items (setup-kit.ts)
  plugins: KitPlugin[] // kit.toml's [[plugins]]: by reference
  market: MarketPick[] // a marketplace's skills: files
  hostSkills: Partial<Record<AgentKind, string[]>> // the reading host's skills: files
  read: string // the host that reads the marketplaces and its skills
  cmds: SetupCmds // the lines the human wrote, by item (absent: duckdock's; setup '': none)
  was: { items: SetupId[]; install: string | null } // the tools as shown and install.sh's text
}
// install: the kit's install.sh text (null: none).
export const draftOf = (k: LibraryKit, show: KitShow, read: string, install: string | null = null): KitDraft => {
  const m = show.manifest.tools
  const items = setupIn(
    { pkg: m?.pkg?.map((x) => x.name), npm: m?.npm?.map((x) => x.name), bin: m?.bin?.map((x) => x.name) },
    install,
  )
  return {
    ...newDraft(read),
    title: k.title ?? '',
    desc: k.description ?? '',
    agents: k.agents,
    items,
    plugins: show.manifest.plugins ?? [],
    cmds: cmdsOf(show.manifest.commands, items, k.agents),
    was: { items, install },
  }
}
// The kit's [commands] read back: an install as written; a setup unless it is duckdock's for the kit's agents (an item
// with none written: none).
function cmdsOf(c: KitShow['manifest']['commands'], items: SetupId[], agents: AgentKind[]): SetupCmds {
  return Object.fromEntries(
    items.flatMap((i) => {
      const x = c?.[i],
        setup = x?.setup ?? ''
      const own = { ...(x?.install && { install: x.install }), ...(setup !== setupLine(i, agents) && { setup }) }
      return Object.keys(own).length ? [[i, own]] : []
    }),
  )
}
// A new kit's (Settings › New kit) or a setup kit's (Prepare server): items its tools picked first.
export const newDraft = (read: string, items: SetupId[] = []): KitDraft => ({
  title: '',
  desc: '',
  agents: ['claude', 'codex'],
  drop: [],
  dropMcp: [],
  put: {},
  take: [],
  fromHost: null,
  items,
  plugins: [],
  market: [],
  hostSkills: {},
  read,
  cmds: {},
  was: { items: [], install: null },
})
// A tool's Install and Setup lines in the editor: the human's, else duckdock's (setup: from the kit's agents).
export type CmdField = keyof SetupCmd
const defCmd = (d: KitDraft, i: SetupId, f: CmdField) => (f === 'install' ? installLine(i) : setupLine(i, d.agents))
export const cmdOf = (d: KitDraft, i: SetupId, f: CmdField) => d.cmds[i]?.[f] ?? defCmd(d, i, f)
export const cmdChanged = (d: KitDraft, i: SetupId, f: CmdField) =>
  d.cmds[i]?.[f] !== undefined && d.cmds[i][f].trim() !== defCmd(d, i, f).trim()
export const setCmd = (d: KitDraft, i: SetupId, f: CmdField, v: string): KitDraft => ({
  ...d,
  cmds: { ...d.cmds, [i]: { ...d.cmds[i], [f]: v } },
})
export function resetCmd(d: KitDraft, i: SetupId, f: CmdField): KitDraft {
  const { [f]: _, ...rest } = d.cmds[i] ?? {}
  return { ...d, cmds: { ...d.cmds, [i]: rest } }
}
// setupKit's commands: a changed install, each setup (setupKit keeps the items' it installs).
export const setupCmds = (d: KitDraft): SetupCmds =>
  Object.fromEntries(
    (Object.keys(SETUP_ITEMS) as SetupId[]).map((i) => [
      i,
      { ...(cmdChanged(d, i, 'install') && { install: cmdOf(d, i, 'install') }), setup: cmdOf(d, i, 'setup') },
    ]),
  )
const toggle = <T>(l: T[], x: T) => (l.includes(x) ? l.filter((y) => y !== x) : [...l, x])

export type DraftPart = {
  p: string
  group: ReturnType<typeof partGroup>
  name: string
  fresh: boolean
  gone: boolean
  edited: boolean
}
// The parts the editor lists: the kit's and those the draft adds. A part dropped and added again is a fresh one (the
// save drops it, then takes it whole).
export function draftParts(d: KitDraft, show: KitShow) {
  const have = [...new Set(show.files.map((f) => partOf(f.path)))]
  const added = [
    ...Object.keys(d.put).filter((p) => !show.files.some((f) => f.path === p)),
    ...d.take.flatMap((x) => x.paths),
    ...(d.fromHost ? picksPaths(d.fromHost.picks) : []),
  ].map(partOf)
  const parts: DraftPart[] = [...new Set([...have, ...added])]
    .filter((p) => p !== 'kit.toml')
    .map((p) => {
      const fresh = added.includes(p)
      return {
        p,
        group: partGroup(p),
        name: partName(p),
        fresh,
        gone: d.drop.includes(p) && !fresh,
        edited: !fresh && d.put[textPath(p)] !== undefined,
      }
    })
  const mcp = [...show.mcp, ...d.take.flatMap((x) => x.mcp), ...(d.fromHost?.picks.mcp ?? [])]
    .filter((n, i, a) => a.indexOf(n) === i)
    .map((n) => ({ n, fresh: !show.mcp.includes(n), gone: d.dropMcp.includes(n) }))
  return { have, parts, mcp }
}

// ✕ on a part: a fresh one leaves the draft; the kit's own goes (its edited text with it: the drop would not hold over
// a put), or comes back.
export function removePart(d: KitDraft, x: DraftPart): KitDraft {
  const { [textPath(x.p)]: _, ...rest } = d.put
  if (x.fresh) {
    const h = d.fromHost
    const notIt = (g: 'skills' | 'agents' | 'commands') => (n: string) => n !== x.name || x.group !== g
    return {
      ...d,
      put: rest,
      take: d.take.map((t) => ({ ...t, paths: t.paths.filter((y) => partOf(y) !== x.p) })),
      fromHost: h && {
        ...h,
        picks: {
          ...h.picks,
          skills: h.picks.skills.filter(notIt('skills')),
          agents: h.picks.agents.filter(notIt('agents')),
          commands: h.picks.commands.filter(notIt('commands')),
        },
      },
    }
  }
  return { ...d, put: x.gone ? d.put : rest, drop: toggle(d.drop, x.p) }
}
export const removeMcp = (d: KitDraft, m: { n: string; fresh: boolean }): KitDraft =>
  m.fresh
    ? {
        ...d,
        take: d.take.map((t) => ({ ...t, mcp: t.mcp.filter((y) => y !== m.n) })),
        fromHost: d.fromHost && {
          ...d.fromHost,
          picks: { ...d.fromHost.picks, mcp: d.fromHost.picks.mcp.filter((y) => y !== m.n) },
        },
      }
    : { ...d, dropMcp: toggle(d.dropMcp, m.n) }
// Parts picked from another kit join an earlier pick from it.
export function addTake(d: KitDraft, x: KitTake): KitDraft {
  const was = d.take.find((y) => y.kit === x.kit)
  const both = was
    ? { kit: x.kit, paths: [...new Set([...was.paths, ...x.paths])], mcp: [...new Set([...was.mcp, ...x.mcp])] }
    : x
  return { ...d, take: [...d.take.filter((y) => y.kit !== x.kit), both] }
}
export const toggleAgent = (d: KitDraft, a: AgentKind): KitDraft => ({ ...d, agents: toggle(d.agents, a) })

// The agents whose plugins a kit takes by reference (opencode: none, its skills go as files).
export const plugAgent = (a: AgentKind) => PLUGIN_AGENTS.includes(a)
const isPlugin = (a: AgentKind, mp: string, p: string) => (x: KitPlugin) =>
  x.agent === a && x.marketplace === mp && x.name === p
const isPick = (a: AgentKind, mp: string, p: string) => (x: MarketPick) =>
  x.agent === a && x.marketplace === mp && x.plugin === p
export const pluginOn = (d: KitDraft, a: AgentKind, mp: string, p: string) => d.plugins.some(isPlugin(a, mp, p))
// A plugin ticked or not: by reference, the marketplace's source with it (none: it comes with the agent).
export function togglePlugin(d: KitDraft, a: AgentKind, m: Pick<Marketplace, 'name' | 'source'>, p: string): KitDraft {
  if (pluginOn(d, a, m.name, p)) return { ...d, plugins: d.plugins.filter((x) => !isPlugin(a, m.name, p)(x)) }
  return {
    ...d,
    plugins: [...d.plugins, { agent: a, name: p, marketplace: m.name, ...(m.source && { source: m.source }) }],
  }
}
export const marketSkillOn = (d: KitDraft, a: AgentKind, mp: string, p: string, s: string) =>
  !!d.market.find(isPick(a, mp, p))?.skills.includes(s)
export function toggleMarketSkill(
  d: KitDraft,
  a: AgentKind,
  m: Pick<Marketplace, 'name' | 'source'>,
  p: string,
  s: string,
): KitDraft {
  const was = d.market.find(isPick(a, m.name, p))
  const skills = toggle(was?.skills ?? [], s)
  const rest = d.market.filter((x) => x !== was)
  return {
    ...d,
    market: skills.length
      ? [...rest, { agent: a, marketplace: m.name, ...(m.source && { source: m.source }), plugin: p, skills }]
      : rest,
  }
}
export const toggleHostSkill = (d: KitDraft, a: AgentKind, s: string): KitDraft => ({
  ...d,
  hostSkills: { ...d.hostSkills, [a]: toggle(d.hostSkills[a] ?? [], s) },
})
// The market skills copied as files: not those of a plugin the kit installs.
const looseMarket = (d: KitDraft) => d.market.filter((m) => !pluginOn(d, m.agent, m.marketplace, m.plugin))
// An agent's picks in Skills and plugins: its plugins, its skills as files.
export const agentPicks = (d: KitDraft, a: AgentKind) =>
  d.plugins.filter((x) => x.agent === a).length
  + looseMarket(d)
    .filter((m) => m.agent === a)
    .reduce((n, m) => n + m.skills.length, 0)
  + (d.hostSkills[a]?.length ?? 0)
// The plugins' CLI lines as a host runs them on apply (AGENT_TRAITS plugins): a marketplace added once from its source,
// then each install (agy's: of the plugin's folder, that the host finds in the marketplace's copy).
export function pluginLines(plugins: readonly KitPlugin[]) {
  const seen = new Set<string>()
  return plugins.flatMap((p) => {
    const cli: AgentTraits['plugins'] = AGENT_TRAITS[p.agent].plugins
    if (!cli) return []
    const add = cli.add && p.source && !seen.has(`${p.agent}\0${p.marketplace}`)
    if (add) seen.add(`${p.agent}\0${p.marketplace}`)
    return [
      ...(add ? [[...cli.add!, p.source!].join(' ')] : []),
      [...cli.install, cli.dir ? t('ke.pluginDir') : `${p.name}@${p.marketplace}`].join(' '),
    ]
  })
}

// What a save captures, by host and agent: the parts from a host, the reading host's skills, the market skills.
type Capture = { host: string; agent: AgentKind; picks: Picks; market: Omit<MarketPick, 'agent'>[] }
function capturesOf(d: KitDraft): Capture[] {
  const out: Capture[] = []
  const at = (host: string, agent: AgentKind) =>
    out.find((c) => c.host === host && c.agent === agent)
    ?? (out.push({ host, agent, picks: { skills: [], agents: [], commands: [], mcp: [] }, market: [] }), out.at(-1)!)
  const h = d.fromHost
  if (h && Object.values(h.picks).some((l) => l.length)) at(h.host, h.agent).picks = { ...h.picks }
  for (const [a, l] of Object.entries(d.hostSkills) as [AgentKind, string[]][])
    if (l.length) {
      const c = at(d.read, a)
      c.picks = { ...c.picks, skills: [...new Set([...c.picks.skills, ...l])] }
    }
  for (const { agent, ...m } of looseMarket(d)) at(d.read, agent).market.push(m)
  return out
}

type Call = <M extends Method>(host: string, method: M, params: Params<M>) => Promise<Result<M>>
type Head = { title?: string; description?: string; agents?: AgentKind[] }
// A capture on its host, relayed to the kits' source src: its token there. head: a new kit's title and agents.
async function relay(call: Call, src: string, name: string, c: Capture, head: Head = {}) {
  const b = await call(c.host, 'kit.capture', {
    agent: c.agent,
    name,
    ...head,
    skills: c.picks.skills,
    subagents: c.picks.agents,
    commands: c.picks.commands,
    mcp: c.picks.mcp,
    ...(c.market.length && { market: c.market }),
  })
  const parts = await download(call, c.host, b.token)
  const data = new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer()).toBase64()
  return (await uploaded(call, src, { files: [{ name: 'kit', data }] })).files![0]!.token
}

type Tool = { name: string }
// The kit's [tools] with the draft's items: an entry of no setup item stays, one whose items are all picked stays, the
// rest go; the picks no entry covers come as setupKit makes them.
// An item with its own install leaves [tools].
function toolsWith(was: KitShow['manifest']['tools'], items: SetupId[], name: string, commands: SetupCmds) {
  const picked = new Set(items),
    covered = new Set<SetupId>()
  const keep = <E extends Tool>(k: 'pkg' | 'npm' | 'bin', l: E[] = []) =>
    l.filter((e) => {
      const ids = setupIn({ [k]: [e.name] })
      if (ids.some((i) => !picked.has(i) || commands[i]?.install)) return false
      ids.forEach((i) => covered.add(i))
      return true
    })
  const pkg = keep('pkg', was?.pkg),
    npm = keep('npm', was?.npm),
    bin = keep('bin', was?.bin)
  const sk = setupKit({ items, lib: true, commands }, name)
  const add = <E extends Tool>(k: 'pkg' | 'npm', l: E[], more: E[] = []) => [
    ...l,
    ...more.filter((e) => !setupIn({ [k]: [e.name] }).every((i) => covered.has(i))),
  ]
  const p = add('pkg', pkg, sk.manifest.tools?.pkg),
    n = add('npm', npm, sk.manifest.tools?.npm)
  const tools = { ...(p.length && { pkg: p }), ...(n.length && { npm: n }), ...(bin.length && { bin }) }
  return { tools, install: sk.install, commands: sk.manifest.commands ?? {} }
}
// install.sh written by hand (not setupKit's): a save keeps it, so a tool that needs it cannot be picked.
export const ownInstall = (d: KitDraft) => !!d.was.install && !d.was.install.startsWith('# duckdock setup kit')
const sameSet = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((x) => b.includes(x))
const sameCmds = (a: KitShow['manifest']['commands'] = {}, b: KitShow['manifest']['commands'] = {}) =>
  sameSet(Object.keys(a), Object.keys(b))
  && Object.entries(a).every(([i, x]) => x.install === b[i]?.install && x.setup === b[i]?.setup)

// The draft saved: one kit.edit from show's version on the kits' source src, each capture's merge in it. k: the kit as
// shown. caps: what to capture (a new kit's first went into its put).
export async function saveDraft(
  call: Call,
  src: string,
  k: Pick<LibraryKit, 'name' | 'title' | 'description' | 'agents'>,
  show: Pick<KitShow, 'version' | 'manifest'>,
  d: KitDraft,
  caps = capturesOf(d),
) {
  const merges: string[] = []
  for (const c of caps) merges.push(await relay(call, src, k.name, c))
  const title = d.title.trim(),
    desc = d.desc.trim()
  // tools or their commands changed: [tools] and [commands] again, and install.sh too where setupKit wrote it (a
  // hand-written one stays, and so do the commands)
  const own = !ownInstall(d)
  const next = toolsWith(show.manifest.tools, d.items, k.name, own ? setupCmds(d) : {})
  const cmds = own && !sameCmds(next.commands, show.manifest.commands)
  const tools = (!sameSet(d.items, d.was.items) || cmds) && next
  const sh = tools && own && tools.install !== d.was.install ? tools.install : undefined
  const put = { ...d.put, ...(sh && { 'install.sh': sh }) }
  const drop = [...d.drop, ...(tools && own && d.was.install && !tools.install ? ['install.sh'] : [])]
  const plugins = JSON.stringify(d.plugins) !== JSON.stringify(show.manifest.plugins ?? [])
  const edit: Params<'kit.edit'> = {
    name: k.name,
    base: show.version,
    ...(title !== (k.title ?? '') && { title: title || null }),
    ...(desc !== (k.description ?? '') && { description: desc || null }),
    ...(d.agents.join() !== k.agents.join() && { agents: d.agents }),
    ...(drop.length && { drop }),
    ...(d.dropMcp.length && { dropMcp: d.dropMcp }),
    ...(d.take.length && { take: d.take }),
    ...(merges.length && { merge: merges }),
    ...(tools && { tools: tools.tools }),
    ...(cmds && { commands: next.commands }),
    ...(plugins && { plugins: d.plugins }),
    ...(Object.keys(put).length && {
      put: Object.entries(put).map(([path, v]) => ({ path, data: enc(v), x: path === 'install.sh' })),
    }),
  }
  if (Object.keys(edit).length === 2) return null // nothing changed
  return call(src, 'kit.edit', edit)
}

// A new kit: its first capture (none: an empty one on the reading host) put from pack, then the rest of the draft.
export async function saveNew(call: Call, src: string, name: string, d: KitDraft) {
  const [first = { host: d.read, agent: d.agents[0] ?? 'claude', picks: NO_PICKS, market: [] }, ...caps] = capturesOf(d)
  const title = d.title.trim(),
    desc = d.desc.trim()
  const head = { ...(title !== name && { title }), ...(desc && { description: desc }), agents: d.agents }
  const token = await relay(call, src, name, first, head)
  const k = await call(src, 'kit.put', { token, from: 'pack' })
  const show = { version: k.version, manifest: {} }
  return (await saveDraft(call, src, k, show, { ...d, title: k.title ?? '', desc: k.description ?? '' }, caps)) ?? k
}
