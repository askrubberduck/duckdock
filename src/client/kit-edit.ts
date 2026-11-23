// A library kit's edit as the app and the TUI make it: a draft of what to drop, take, put and set, its parts as the
// editor lists them, and its save (one kit.edit from the version shown; parts from a host captured there first and
// relayed as its merge). Free of node and zod: the app bundles it.
import type { AgentKind, KitShow, LibraryKit, Method, Params, Result } from '../protocol.ts'
import { download, uploaded } from './attach.ts'

// The hosts a capture may come from: connected, no hub's member (its hub is the source).
export const captureHosts = (hosts: { name: string; connected: boolean; member?: { name?: string } }[]) =>
  hosts.filter((h) => h.connected && !h.member?.name).map((h) => h.name)
export type PartGroup = 'skills' | 'agents' | 'commands' | 'mcp'
export type Picks = Record<PartGroup, string[]>
export const NO_PICKS: Picks = { skills: [], agents: [], commands: [], mcp: [] }
export const PICK_GROUPS: PartGroup[] = ['skills', 'agents', 'commands', 'mcp']
// The parts a kit lists, in order: install.sh and its kit.toml show, but change in a shell or as text.
export const PART_GROUPS = ['skills', 'agents', 'commands', 'instructions', 'install'] as const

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
export type KitDraft = {
  title: string
  desc: string
  agents: AgentKind[]
  drop: string[] // parts
  dropMcp: string[]
  put: Record<string, string> // path -> text
  take: KitTake[]
  fromHost: { host: string; agent: AgentKind; picks: Picks } | null
}
export const draftOf = (k: LibraryKit): KitDraft => ({
  title: k.title ?? '',
  desc: k.description ?? '',
  agents: k.agents,
  drop: [],
  dropMcp: [],
  put: {},
  take: [],
  fromHost: null,
})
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

type Call = <M extends Method>(host: string, method: M, params: Params<M>) => Promise<Result<M>>
// The draft saved: one kit.edit from show's version on the kits' source src.
export async function saveDraft(call: Call, src: string, k: LibraryKit, show: KitShow, d: KitDraft) {
  let merge: string | undefined
  const h = d.fromHost
  if (h && Object.values(h.picks).some((l) => l.length)) {
    const b = await call(h.host, 'kit.capture', {
      agent: h.agent,
      name: k.name,
      skills: h.picks.skills,
      subagents: h.picks.agents,
      commands: h.picks.commands,
      mcp: h.picks.mcp,
    })
    const parts = await download(call, h.host, b.token)
    const data = new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer()).toBase64()
    merge = (await uploaded(call, src, { files: [{ name: 'kit', data }] })).files![0]!.token
  }
  const title = d.title.trim(),
    desc = d.desc.trim()
  return call(src, 'kit.edit', {
    name: k.name,
    base: show.version,
    ...(title !== (k.title ?? '') && { title: title || null }),
    ...(desc !== (k.description ?? '') && { description: desc || null }),
    ...(d.agents.join() !== k.agents.join() && { agents: d.agents }),
    ...(d.drop.length && { drop: d.drop }),
    ...(d.dropMcp.length && { dropMcp: d.dropMcp }),
    ...(d.take.length && { take: d.take }),
    ...(merge && { merge }),
    ...(Object.keys(d.put).length && {
      put: Object.entries(d.put).map(([path, v]) => ({ path, data: enc(v), x: path === 'install.sh' })),
    }),
  })
}
