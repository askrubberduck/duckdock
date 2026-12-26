// Kits as hostd's (kit-library.ts on each host, kits.ts per host): a library of .ddkit bytes checked by readKit, each
// host's kits by name. The mock places no file: a kit's files are its parts per agent, a seeded conflict on server-1.
import { AGENT_TRAITS, KIT_AGENTS } from '../../agents.ts'
import * as rules from '../../hostd/library-marks.ts'
import type { Marks } from '../../hostd/library-marks.ts'
import { asGroupId, asMachineId } from '../../ids.ts'
import { SECRET_NAME, folderPatch, vaultFile } from '../../kit-schema.ts'
import {
  editKit,
  encodeKit,
  execView,
  type Kit,
  kitOf,
  kitParts,
  kitTools,
  readKit,
  renamed,
  scanKit,
  scriptSteps,
  showKit,
} from '../../kit.ts'
import { knownMarkets, marketAgent } from '../../marketplaces.ts'
import {
  agentOn,
  AGENTS,
  type AgentKind,
  ASK_MS,
  type Automation,
  type AutomationId,
  AUTOMATIONS_FORMAT,
  HostError,
  type HostKit,
  firstGroups,
  KIT_LOG,
  type GroupId,
  groupOf,
  type HostGroups,
  type KitTool,
  type LibraryKit,
  logTail,
  offGroup,
  switched,
  onGroup,
  type Marketplace,
  type MarketPlugin,
  type Params,
  putAutomation,
  putGroup,
  reservedSecret,
  VAULT_FILE,
  type VaultEntry,
  groupsHold,
  groupsNeed,
  withoutFolders,
} from '../../protocol.ts'
import { parse } from '../../settings-schema.ts'
import { itemsNeed, kitPlugins, setupItem, setupPlan } from '../setup-kit.ts'
import { seedAutomations } from './automations.ts'
import type { Ctx, Deps, Handlers } from './index.ts'
import { mockLimits } from './seed.ts'

const text = (s: string) => ({ data: new TextEncoder().encode(s), x: false })
// tools: a [tools] table's lines
const seedKit = (
  name: string,
  description: string,
  parts: string[],
  title?: string,
  tools?: string,
  agents?: readonly string[],
) =>
  encodeKit(
    new Map([
      [
        'kit.toml',
        text(
          `name = "${name}"\n${title ? `title = ${JSON.stringify(title)}\n` : ''}description = "${description}"\n${agents ? `agents = ${JSON.stringify(agents)}\n` : ''}${tools ? `[tools]\n${tools}\n` : ''}`,
        ),
      ],
      ...parts.map(
        (p) => [p, text(p.endsWith('SKILL.md') ? `---\nname: ${p.split('/')[1]}\n---\n` : `# ${p}\n`)] as const,
      ),
    ]),
  )

// The marketplaces a host reads (hostd/marketplaces.ts): their plugins by source ([name, what, skills]), the ones each
// host's agent has connected (null source: it comes with the agent), and the plugins installed there.
const SUPER = [
  'brainstorming',
  'writing-plans',
  'executing-plans',
  'test-driven-development',
  'systematic-debugging',
  'verification-before-completion',
]
const CATALOG: Record<string, [string, string, string[]][]> = {
  'askrubberduck/skills': [
    [
      'askrubberduck',
      'The duck-* delivery skills and the commit trailer',
      ['duck-run', 'duck-review', 'duck-plan', 'duck-proof', 'duck-shape', 'duck-why', 'duck-land', 'commit-authoring'],
    ],
  ],
  'anthropics/claude-plugins-official': [
    ['superpowers', 'Brainstorm, plan, test first, debug', SUPER],
    ['skill-creator', 'Make, test and tune skills', ['skill-creator']],
    ['frontend-design', 'Design for new UI', ['frontend-design']],
    ['code-simplifier', 'An agent that simplifies changed code', []],
    ['pr-review-toolkit', 'Review agents for a pull request', []],
    ['typescript-lsp', 'TypeScript language server', []],
    ['linear', 'Linear MCP server', []],
  ],
  'anthropics/skills': [['document-skills', 'PDF, Word, Excel and PowerPoint files', ['pdf', 'docx', 'xlsx', 'pptx']]],
  'JuliusBrussee/caveman': [
    ['caveman', 'Terse replies, fewer tokens', ['caveman', 'caveman-commit', 'caveman-review']],
  ],
  'Yeachan-Heo/oh-my-claudecode': [['oh-my-claudecode', 'Agents, teams and loops', ['autopilot', 'ralph', 'team']]],
  'DietrichGebert/ponytail': [['ponytail', 'Less code, fewer layers', ['ponytail', 'ponytail-review']]],
  'cathrynlavery/diagram-design': [['diagram-design', 'Diagrams as HTML, SVG and PNG', ['diagram-design']]],
  'haydenschmitty/floorplan': [['floorplan', 'An interactive map of the codebase', ['floorplan']]],
  'openai-curated': [
    ['github', 'Issues, pull requests and checks', []],
    ['superpowers', 'Brainstorm, plan, test first, debug', SUPER],
    ['codex-security', 'Security review of a change', []],
  ],
  'openai-bundled': [
    ['browser', 'A browser for the agent', []],
    ['visualize', 'Charts and diagrams', []],
  ],
}
const CONNECTED: Partial<Record<AgentKind, [name: string, source: string | null][]>> = {
  claude: [
    ['askrubberduck', 'askrubberduck/skills'],
    ['claude-plugins-official', 'anthropics/claude-plugins-official'],
    ['caveman', 'JuliusBrussee/caveman'],
    ['ponytail', 'DietrichGebert/ponytail'],
    ['floorplan', 'haydenschmitty/floorplan'],
  ],
  codex: [
    ['openai-curated', null],
    ['openai-bundled', null],
    ['ponytail', 'DietrichGebert/ponytail'],
  ],
}
const INSTALLED = new Set(['superpowers@claude-plugins-official', 'github@openai-curated'])
const pluginsOf = (name: string, source: string | null): MarketPlugin[] | null =>
  CATALOG[source ?? name]?.map(([p, description, skills]) => ({
    name: p,
    description,
    skills,
    installed: INSTALLED.has(`${p}@${name}`),
  })) ?? null
// A marketplace by name for an agent: connected (read), known (source; unread), or read from the source given. No
// name: hostd's, its marketplace.json's (here: a known one's of that source).
const marketOf = (agent: AgentKind, n: string | undefined, source?: string): Marketplace => {
  const a = marketAgent(agent)
  const name = n ?? AGENTS.flatMap((x) => AGENT_TRAITS[x].markets ?? []).find((m) => m.source === source)?.name
  if (!name) throw new Error(`could not read the marketplace ${source}`)
  const c = CONNECTED[a]?.find(([n]) => n === name)
  if (c) return { name, source: c[1], connected: true, plugins: pluginsOf(name, c[1]) }
  const src = source ?? knownMarkets(a).find((m) => m.name === name)?.source
  const plugins = src ? pluginsOf(name, src) : null
  if (!src || !plugins) throw new Error(`could not read the marketplace ${source ?? name}`)
  return { name, source: src, connected: false, plugins }
}

export function createKits(cx: Deps, mods: () => Ctx, demo: boolean) {
  type Lib = {
    bytes: Map<string, Uint8Array>
    ready: Map<string, Uint8Array>
    groups: Map<string, GroupId[]>
    hg?: HostGroups // as groups.json
    autos?: Automation[] // as automations.json
    approved: Map<string, Set<string>>
    marks: Marks
  }
  const libs = new Map<string, Lib>()
  const libOf = (host: string) => {
    const was = libs.get(host)
    if (was) return was
    const id = asMachineId(crypto.randomUUID()),
      lib: Lib = {
        bytes: new Map(),
        ready: new Map(),
        groups: new Map(),
        ...(demo && host === 'local' && { autos: seedAutomations(id) }),
        approved: new Map(),
        marks: { id },
      }
    libs.set(host, lib)
    return lib
  }
  // As hostd's groups.json: made with its main on the first read.
  const groupsOf = (l: Lib) => {
    if (l.hg) return l.hg
    return (l.hg = firstGroups(asGroupId(crypto.randomUUID())))
  }
  // A host's group as its source sees it (HostSettings.group).
  const groupAt = (src: string, host: string) => groupOf(groupsOf(libOf(src)), mods().hostOf(host)?.group)
  // As hostd's promote: the folder's version is the ready one once it runs nothing or its exec is approved.
  const promote = (l: Lib, name: string) => {
    const b = l.bytes.get(name)
    if (!b) return
    const k = readKit(b)
    if (!k.exec || l.approved.get(name)?.has(k.exec)) l.ready.set(name, b)
  }
  // As hostd's kit.assign: [] none.
  const assign = (l: Lib, name: string, groups: GroupId[]) => {
    if (groups.length) l.groups.set(name, groups)
    else l.groups.delete(name)
  }
  const local = libOf('local')
  local.bytes.set('vk-base', seedKit('vk-base', 'Skills and agents', ['skills/review/SKILL.md', 'agents/reviewer.md']))
  local.bytes.set('notes', seedKit('notes', 'Note skills', ['skills/notes/SKILL.md', 'instructions.md']))
  local.groups.set('vk-base', [groupsOf(local).main])
  // [tools] that hit setup items by a manager's name (the wizard's "from" badges), approved as kit.approve keeps it
  const devTools = seedKit(
    'dev-tools',
    'Search tools',
    ['skills/search/SKILL.md'],
    undefined,
    [
      'pkg = [{ name = "fd-find", cmd = "fdfind" }, { name = "jq" }]',
      'npm = [{ name = "@colbymchenry/codegraph", cmd = "codegraph" }]',
      `bin = [{ name = "rg", url = "https://example.com/rg.tar.gz", sha256 = { linux-x64 = "${'0'.repeat(64)}" } }]`,
    ].join('\n'),
  )
  local.bytes.set('dev-tools', devTools)
  local.approved.set('dev-tools', new Set([readKit(devTools).exec]))
  const snaps = new Map<
    string,
    { move: ReturnType<typeof rules.exported>; lib: Lib; vault: Map<string, { e: VaultEntry; value: string }> }
  >() // library.export's, by their token
  const vaults = new Map<string, Map<string, { e: VaultEntry; value: string }>>() // a source's entries
  const vaultOf = (host: string) => vaults.get(host) ?? (vaults.set(host, new Map()), vaults.get(host)!)
  const files = new Map<string, Map<string, { disk: string; ours?: string; mode?: number }>>() // a host's vault files
  const filesOf = (host: string) => files.get(host) ?? (files.set(host, new Map()), files.get(host)!)
  const keeps = new Map<string, string>() // host\0file:path -> the sha256 the human kept
  const hash = (b: string | Uint8Array) => new Bun.CryptoHasher('sha256').update(b).digest('hex')
  const placed = new Map<string, Map<string, HostKit>>()
  const placedOf = (host: string) => placed.get(host) ?? (placed.set(host, new Map()), placed.get(host)!)
  // As hostd's kit-run: each tool not there queued, then one at a time running from its start and ok with its time,
  // then install.sh running and ok; a kits event at each change. As hostd's queue, a run asked while one runs (a
  // kit.rerun, a new placement) starts after it; a run of a kit dropped or placed again since stops.
  const runs = new Map<string, Promise<void>>() // host\0kit -> its last run
  const scripted = new Map<string, string[]>() // host\0kit: its placed version's install.sh's steps
  const logs = new Map<string, string>() // host\0kit: its runs' output (kit.log)
  // As hostd's pty run: the item codegraph's setup asks where to install, and waits for kit.answer (past ASK_MS it
  // fails, scaled as its other timers). asking: host\0kit -> the ask's at and what the answer resumes.
  const setupAsks = new Set<string>() // host\0kit: its placed version sets codegraph up
  const asking = new Map<string, { at: number; go: () => void }>()
  const tick = (of = 1) => new Promise((r) => setTimeout(r, 800 / mockLimits.speed / of))
  // again: install.sh runs again, ran ok or not (a new placement, kit.rerun with script)
  const runTools = (host: string, k: HostKit, again: boolean) => {
    const key = `${host}\0${k.name}`
    const live = () => placedOf(host).get(k.name) === k
    const say = (s: string) => void logs.set(key, `${logs.get(key) ?? ''}${s}\n`.slice(-KIT_LOG))
    const run = async () => {
      if (!live()) return
      // as hostd's: the items' setups run again
      if (again && setupAsks.has(key)) for (const x of k.tools) if (x.name === 'codegraph') x.state = 'missing'
      const script = scripted.has(key) && (again || k.script?.state !== 'ok')
      const h = mods().hostOf(host)
      // as hostd's: a plugin waits for its agent's CLI on the host
      const wait = k.tools.filter((x) => x.state !== 'ok' && (x.kind !== 'plugin' || agentOn(h, x.agent!)))
      for (const x of wait) ((x.state = 'queued'), delete x.at, delete x.ms, delete x.why)
      changed(host, false)
      for (const x of wait) {
        await tick()
        if (!live()) return
        say(`$ install ${x.name}`)
        x.state = 'running'
        x.at = Date.now()
        changed(host, false)
        await tick()
        if (!live()) return
        if (x.kind === 'item' && x.name === 'codegraph' && setupAsks.has(key)) {
          const text = 'codegraph 1.4.2 · targets: claude, codex\n? Install location (global/local) ›'
          x.ask = { text, at: Date.now() }
          x.state = 'asks'
          changed(host, false)
          const w = { at: x.ask.at, go: () => {} }
          const answered = await new Promise<boolean>((r) => {
            w.go = () => r(true)
            asking.set(key, w)
            setTimeout(() => r(false), ASK_MS / mockLimits.speed)
          })
          if (asking.get(key) === w) asking.delete(key)
          delete x.ask
          if (!live()) return
          if (!answered) {
            x.state = 'failed'
            x.why = `no answer in ${ASK_MS / 60_000} min; killed`
            x.ms = Date.now() - x.at
            say(x.why)
            changed(host, false)
            continue
          }
          x.state = 'running'
          changed(host, false)
          await tick()
          if (!live()) return
        }
        x.state = 'ok'
        x.ms = Date.now() - x.at
        changed(host, false)
      }
      if (!script) return
      const at = Date.now()
      say('$ sh install.sh')
      k.script = { state: 'running', code: null, at }
      changed(host, false)
      const steps = scripted.get(key) ?? []
      for (const [i, step] of steps.entries()) {
        await tick(steps.length)
        if (!live()) return
        say(`duckdock: ${step}`)
        k.script = { state: 'running', code: null, at, step, n: i + 1, of: steps.length }
        changed(host, false)
      }
      if (!steps.length) await tick()
      if (!live()) return
      say('install.sh exited 0')
      k.script = { state: 'ok', code: 0, at: Date.now(), ms: Date.now() - at }
      changed(host, false)
    }
    runs.set(key, (runs.get(key) ?? Promise.resolve()).then(run))
  }

  const view = (l: Lib, name: string): LibraryKit => {
    const b = l.bytes.get(name),
      groups = l.groups.get(name),
      r = l.ready.get(name)
    let k: Kit | null = null
    try {
      k = b ? readKit(b) : null
    } catch {}
    const tools = r && kitTools(readKit(r).manifest) // as hostd's: the ready version's, as its install.sh
    return {
      name,
      ...(k?.manifest.title && { title: k.manifest.title }),
      ...(k?.manifest.description && { description: k.manifest.description }),
      version: k?.version ?? '',
      exec: k?.exec ?? '',
      agents: k?.manifest.agents ?? KIT_AGENTS,
      secrets: k?.manifest.secrets ?? [],
      parts: kitParts(k),
      ...(tools && { tools }),
      ...(r && readKit(r).files.has('install.sh') && { install: true as const }),
      groups: groups ?? [],
      ...(!k && { missing: true as const }),
      ...(r && { ready: { version: readKit(r).version, exec: readKit(r).exec } }),
      ...(k?.exec && !l.approved.get(name)?.has(k.exec) && { approve: true as const }),
    }
  }
  const contents = (host: string): rules.Held => {
    const { hg, autos, bytes, ready } = libOf(host), // a look makes no groups
      needs = autos?.length
        ? AUTOMATIONS_FORMAT
        : (itemsNeed([...bytes.values(), ...ready.values()].map((b) => readKit(b).manifest)) ?? (hg && groupsNeed(hg)))
    return {
      holds: (!!hg && groupsHold(hg)) || !!autos?.length || bytes.size > 0 || ready.size > 0 || vaultOf(host).size > 0,
      needs,
    }
  }
  // As hostd's: a library waiting for its copy takes no change.
  const notPending = (host: string) => {
    rules.notPending(libOf(host).marks)
  }
  const take = (host: string, token: string) =>
    Buffer.from(cx.call(host, 'blob.read', { token, offset: 0 }).data, 'base64')
  const put = (host: string, b: string | Uint8Array) =>
    cx.call(host, 'blob.write', { offset: 0, data: Buffer.from(b).toString('base64') }).token
  const kitBytes = (l: ReturnType<typeof libOf>, name: string) => {
    const b = l.bytes.get(name)
    if (!b) throw new Error(`no kit ${name}`)
    return b
  }
  const changed = (host: string, library: boolean) => {
    cx.emit({ type: 'kits', host, library })
    if (library) mods().syncFolders(host)
  }
  const fromHub = (host: string) => mods().fromHub(host)
  const autosOf = (host: string) => libOf(host).autos ?? []
  const mustAuto = (host: string, id: AutomationId) => {
    notPending(host)
    const a = autosOf(host).find((x) => x.id === id)
    if (!a) throw new HostError('absent', `no automation ${id}`)
    return a
  }
  const setAutos = (host: string, autos: Automation[]) => {
    notPending(host)
    libOf(host).autos = autos
    changed(host, true)
    return {}
  }

  const place = (host: string, p: Params<'vault.put'>) => {
    const f = filesOf(host),
      was = f.get(p.path)
    if (was && was.disk !== (p.over ?? was.ours))
      throw new Error(`${p.path} is this host's own, or changed since it was shown`)
    const sha = hash(Buffer.from(p.data, 'base64'))
    f.set(p.path, { disk: sha, ours: sha, mode: p.mode })
  }

  const api = {
    'kit.list': (host) => {
      const l = libOf(host)
      const names = [...new Set([...l.bytes.keys(), ...l.groups.keys()])].toSorted()
      names.forEach((n) => promote(l, n))
      const kits = names.map((n) => view(l, n))
      return {
        dir: mods().hostOf(host)?.kits?.dir ?? '/home/mock/.duckdock/kits', // its files move with it: nothing on disk here
        kits: kits.filter((k) => !k.missing || l.groups.has(k.name)), // as hostd's
        ...rules.stateOf(l.marks, contents(host)),
      }
    },
    'kit.get': (host, p) => {
      const l = libOf(host),
        cur = p.current || p.export
      const b = (cur ? l.bytes : l.ready).get(p.name)
      if (!b) throw new Error(cur ? `no kit ${p.name}` : `${p.name} has no approved version yet`)
      if (p.export && scanKit(readKit(b).files).length) throw new Error(`what looks like a key is in ${p.name}`)
      return { token: put(host, b), size: b.length, sha256: hash(b) }
    },
    'kit.put': (host, p) => {
      notPending(host)
      // as hostd's: from pack a key refuses it, from import it warns; as renames; dry writes nothing, keeps the blob
      let b = take(host, p.token)
      if (p.dry) put(host, b) // the mock's read removed it
      let k = readKit(b)
      if (p.as && p.as !== k.manifest.name) ((k = kitOf(renamed(k.files, p.as))), (b = Buffer.from(encodeKit(k.files))))
      const found = scanKit(k.files)
      if (found.length && p.from !== 'import')
        throw new Error(`what looks like a key is in the kit: ${found.join(', ')}`)
      const l = libOf(host),
        name = k.manifest.name
      const was = l.bytes.has(name) ? view(l, name) : null
      if (p.dry)
        return {
          ...view({ ...l, bytes: new Map([...l.bytes, [name, b]]) }, name),
          ...(found.length && { warnings: found }),
          ...(was && { replaces: was }),
        }
      l.bytes.set(name, b)
      if (p.groups !== undefined) assign(l, name, p.groups)
      promote(l, name)
      changed(host, true)
      return { ...view(l, name), ...(found.length && { warnings: found }) }
    },
    'kit.show': (host, p) => {
      return showKit(readKit(kitBytes(libOf(host), p.name)))
    },
    'kit.file': (host, p) => {
      const b = libOf(host).bytes.get(p.name)
      const f = b && readKit(b).files.get(p.path)
      if (!f) throw new Error(`no ${p.path} in kit ${p.name}`)
      return { data: Buffer.from(f.data).toString('base64') }
    },
    // as hostd's: from the version shown (base), a key refuses it
    'kit.edit': (host, p) => {
      notPending(host)
      const l = libOf(host),
        b = kitBytes(l, p.name)
      const k = readKit(b)
      if (k.version !== p.base) throw new HostError('stale', `${p.name} changed since it was shown; look again`)
      const lib = (n: string) => (l.bytes.has(n) ? readKit(l.bytes.get(n)!) : null)
      const kit = editKit(
        k,
        p,
        lib,
        (p.merge ?? []).map((t) => readKit(take(host, t))),
      )
      const found = scanKit(kit.files)
      if (found.length) throw new Error(`what looks like a key is in the kit: ${found.join(', ')}`)
      l.bytes.set(p.name, Buffer.from(encodeKit(kit.files)))
      promote(l, p.name)
      changed(host, true)
      return view(l, p.name)
    },
    'kit.agent_list': () => {
      throw new Error('no agents in mock mode')
    },
    'kit.agent_read': () => {
      throw new Error('no agents in mock mode')
    },
    'automation.agent_draft': () => {
      throw new Error('no agents in mock mode')
    },
    'kit.agent_save': () => {
      throw new Error('no agents in mock mode')
    },
    'kit.capturable': () => ({
      dir: '/home/me/.claude',
      skills: ['review'],
      agents: ['reviewer'],
      commands: [],
      mcp: [],
    }),
    'kit.marketplaces': (_, p) => {
      const a = marketAgent(p.agent)
      const on = (CONNECTED[a] ?? []).map(([n]) => marketOf(p.agent, n))
      const off = knownMarkets(a)
        .filter((m) => !on.some((x) => x.name === m.name))
        .map((m) => ({ name: m.name, source: m.source, connected: false, plugins: null }))
      return { marketplaces: [...on, ...off] }
    },
    'kit.marketplace': (_, p) => marketOf(p.agent, p.name, p.source),
    'kit.capture': (host, p) => {
      // as hostd's: a market skill is one of its plugin's, read where kit.marketplaces reads it
      const market = (p.market ?? []).flatMap((m) => {
        const pl = marketOf(p.agent, m.marketplace, m.source).plugins?.find((x) => x.name === m.plugin)
        const bad = m.skills.find((s) => !pl?.skills.includes(s))
        if (bad) throw new Error(`${m.plugin}@${m.marketplace} has no skill ${bad}`)
        return m.skills.map((s) => `skills/${s}/SKILL.md`)
      })
      const b = seedKit(
        p.name,
        p.description ?? '',
        [
          ...p.skills.map((s) => `skills/${s}/SKILL.md`),
          ...market,
          ...p.subagents.map((a) => `agents/${a}.md`),
          ...p.commands.map((c) => `commands/${c}.md`),
        ],
        p.title,
        undefined,
        p.agents,
      )
      return { token: put(host, b), size: b.length, sha256: hash(b) }
    },
    'kit.assign': (host, p) => {
      notPending(host)
      const l = libOf(host)
      if (!l.bytes.has(p.name) && p.groups.length) throw new Error(`no kit ${p.name}`)
      assign(l, p.name, p.groups)
      changed(host, true)
      return {}
    },
    // As hostd's kit-library.ts groups.
    'group.list': (host) => {
      rules.notWiped(libOf(host).marks)
      return groupsOf(libOf(host))
    },
    'group.put': (host, p) => {
      notPending(host)
      const l = libOf(host),
        g = groupsOf(l)
      if (p.id && !Object.hasOwn(g.groups, p.id)) throw new Error(`no group ${p.id}`)
      if (p.folders) parse(folderPatch, p.folders, 'folders') // hostd's params parse
      const id = p.id ?? asGroupId(crypto.randomUUID())
      l.hg = putGroup(g, id, p)
      changed(host, true)
      return { id }
    },
    'group.delete': (host, p) => {
      notPending(host)
      const l = libOf(host),
        g = groupsOf(l)
      if (p.id === g.main) throw new HostError('refused', 'the main group stays: a host with no group is in it')
      if (!Object.hasOwn(g.groups, p.id)) throw new Error(`no group ${p.id}`)
      delete g.groups[p.id]
      // as hostd's: a kit on no group left goes off kits.json's list
      for (const [n, gs] of l.groups)
        if (gs.includes(p.id))
          assign(
            l,
            n,
            gs.filter((x) => x !== p.id),
          )
      for (const x of vaultOf(host).values()) x.e.groups = x.e.groups.filter((y) => y !== p.id)
      l.autos = offGroup(l.autos ?? [], p.id)
      changed(host, true)
      return {}
    },
    'automation.list': (host) => {
      rules.notWiped(libOf(host).marks)
      return { automations: autosOf(host) }
    },
    'automation.put': (host, p) => setAutos(host, putAutomation(autosOf(host), p.automation)),
    'automation.toggle': (host, p) =>
      setAutos(host, putAutomation(autosOf(host), switched(mustAuto(host, p.id), p.on))),
    'automation.delete': (host, p) => {
      mustAuto(host, p.id)
      return setAutos(
        host,
        autosOf(host).filter((a) => a.id !== p.id),
      )
    },
    'kit.pending': (host, p) => {
      const l = libOf(host),
        now = rules.marked(l.marks, p, contents(host))
      if (now === l.marks) return {}
      // as hostd's: null starts the library again empty, its vault too; its groups stay, with no folders
      if (p.from === null) {
        libs.set(host, {
          bytes: new Map(),
          ready: new Map(),
          groups: new Map(),
          ...(l.hg && { hg: withoutFolders(l.hg) }),
          approved: new Map(),
          marks: now,
        })
        vaultOf(host).clear()
      } else l.marks = now
      changed(host, true)
      return {}
    },
    'library.state': (host) => rules.stateOf(libOf(host).marks, contents(host)),
    // The snapshot: the library itself, by a token of its own (the mock keeps no files).
    'library.export': (host, p) => {
      const l = libOf(host),
        move = rules.exported(l.marks, p.self)
      const token = `lib-${host}-${Date.now()}`
      snaps.set(token, { move, lib: { ...l }, vault: new Map(vaultOf(host)) })
      return { token: put(host, token), size: token.length, sha256: '' }
    },
    'library.import': (host, p) => {
      const snap = snaps.get(take(host, p.token).toString())
      if (!snap) throw new Error('not a library snapshot')
      const from = snap.lib,
        { hg, marks: was } = libOf(host),
        marks = rules.imported(was, snap.move, contents(host).holds)
      if (marks === was) return {}
      libs.set(host, {
        bytes: new Map(from.bytes),
        ready: new Map(from.ready),
        groups: new Map(from.groups),
        ...(from.autos && { autos: from.autos }),
        ...(from.hg ? { hg: structuredClone(from.hg) } : hg && { hg: withoutFolders(hg) }), // none: its own, as hostd's
        approved: new Map(from.approved),
        marks,
      })
      vaults.set(host, new Map(snap.vault))
      changed(host, true)
      return {}
    },
    'library.wipe': (host, p) => {
      const l = libOf(host),
        now = rules.wiped(l.marks, p)
      if (now === l.marks) return {}
      l.marks = now
      vaultOf(host).clear()
      changed(host, true)
      return {}
    },
    'library.wiped': (host, p) => {
      const l = libOf(host)
      l.marks = rules.wipedOff(l.marks, p)
      return {}
    },
    'kit.remove': (host, p) => {
      notPending(host)
      const l = libOf(host)
      l.bytes.delete(p.name)
      l.ready.delete(p.name)
      l.approved.delete(p.name)
      l.groups.delete(p.name)
      changed(host, true)
      return {}
    },
    'kit.apply': (host, p) => {
      fromHub(host)
      const k = readKit(take(host, p.token))
      if (k.manifest.name !== p.name || k.version !== p.version || k.exec !== p.exec)
        throw new Error(`${p.name}: its version or what it may run is not the one sent; nothing placed`)
      const h = mods().hostOf(host)
      const agents = k.manifest.agents ?? KIT_AGENTS
      const files = [...k.files.keys()].filter((f) => /^(skills|agents|commands)\//.test(f)).length
      const kit: HostKit = {
        name: p.name,
        version: p.version,
        exec: p.exec,
        files: files * agents.filter((a) => agentOn(h, a)).length,
        conflicts:
          host === 'server-1' && p.name === 'vk-base'
            ? [
                {
                  path: '/home/me/.claude/agents/reviewer.md',
                  reason: 'edited',
                  disk: 'a'.repeat(64),
                  kit: 'b'.repeat(64),
                },
              ]
            : [],
        shared: [],
        skipped: agents.filter((a) => !agentOn(h, a)),
        missingSecrets: [],
        instructions: k.files.has('instructions.md'),
        at: Date.now(),
        tools: [
          ...(['pkg', 'npm', 'bin'] as const).flatMap((kind) =>
            (kitTools(k.manifest)?.[kind] ?? []).map((name): KitTool => ({ kind, name, state: 'missing' })),
          ),
          ...setupPlan(k.manifest.tools?.items ?? [])
            .items.filter((i) => setupItem(i).by !== 'plugin' || k.manifest.commands?.[i])
            .map((name): KitTool => ({ kind: 'item', name, state: 'missing' })),
          ...kitPlugins(k.manifest).map((x): KitTool => ({
            kind: 'plugin',
            name: `${x.name}@${x.marketplace}`,
            agent: x.agent,
            state: 'missing',
          })),
        ],
      }
      placedOf(host).set(p.name, kit)
      const sh = k.files.get('install.sh')
      if (sh) scripted.set(`${host}\0${p.name}`, [...scriptSteps(new TextDecoder().decode(sh.data))])
      else scripted.delete(`${host}\0${p.name}`)
      setupAsks[k.manifest.commands?.codegraph?.setup ? 'add' : 'delete'](`${host}\0${p.name}`)
      runTools(host, kit, true)
      return kit
    },
    'kit.drop': (host, p) => {
      fromHub(host)
      placedOf(host).delete(p.name)
      logs.delete(`${host}\0${p.name}`)
      changed(host, false)
      return {}
    },
    'kit.status': (host) => {
      const group = mods().hostOf(host)?.group
      return { kits: [...placedOf(host).values()], ...(group && { group }) }
    },
    // The vault as hostd's (vault.ts): entries on the source, a host's secrets (hosts.ts) and files.
    'vault.list': (host) => {
      rules.notWiped(libOf(host).marks)
      return { entries: [...vaultOf(host).values()].map((x) => x.e) }
    },
    'vault.set': (host, p) => {
      notPending(host)
      // hostd's checks, in its order (vault.ts set)
      if (p.kind === 'secret') {
        if (!SECRET_NAME.test(p.name)) throw new Error(`secret name must match ${SECRET_NAME.source}`)
        if (reservedSecret(p.name)) throw new Error(`${p.name} is duckdock's own name: not for the vault`)
      } else vaultFile(p.name)
      const v = vaultOf(host)
      const was = [...v.values()].find((x) => x.e.kind === p.kind && x.e.name === p.name)
      if (!was && p.value === undefined) throw new Error(`${p.name}: a new entry needs its value`)
      if (p.kind === 'file' && p.value !== undefined && Buffer.from(p.value, 'base64').length > VAULT_FILE)
        throw new Error(`${p.name}: a vault file is at most ${VAULT_FILE >> 20} MB`)
      const value = p.value ?? was!.value
      const e = {
        id: was?.e.id ?? crypto.randomUUID(),
        kind: p.kind,
        name: p.name,
        ...(p.kind === 'file' && { mode: p.mode ?? was?.e.mode ?? 0o600 }),
        sha256: hash(p.kind === 'secret' ? value : Buffer.from(value, 'base64')),
        // as hostd's: a new secret on main's hosts, a new file on none
        groups: p.groups ?? was?.e.groups ?? (p.kind === 'secret' ? [groupsOf(libOf(host)).main] : []),
        at: p.value === undefined && was ? was.e.at : Date.now(),
      }
      v.set(e.id, { e, value })
      changed(host, true)
      return e
    },
    'vault.delete': (host, p) => {
      notPending(host)
      if (!vaultOf(host).delete(p.id)) throw new Error(`no vault entry ${p.id}`)
      changed(host, true)
      return {}
    },
    'vault.get': (host, p) => {
      const x = vaultOf(host).get(p.id)
      if (!x) throw new Error(`no vault entry ${p.id}`)
      return { value: x.value }
    },
    'vault.secrets': (host, p) => {
      fromHub(host)
      const had = new Map(mods().sharedOf(host)),
        s = mods().sharedOf(host)
      const bad = Object.keys(p.values).find((n) => !SECRET_NAME.test(n) || reservedSecret(n))
      if (bad) throw new Error(`values.${bad} must be a secret name, none of duckdock's`)
      s.clear()
      for (const [n, v] of Object.entries(p.values)) {
        const was = had.get(n)
        if (v !== null) s.set(n, was?.sha === hash(v) ? was : { at: Date.now(), sha: hash(v) })
        else if (was) s.set(n, was)
      }
      // as hostd's: kits when the host's shared copies moved
      if ([...new Set([...had.keys(), ...s.keys()])].some((n) => had.get(n)?.sha !== s.get(n)?.sha))
        changed(host, false)
      return {}
    },
    // the mock's hub is in the same call: the member's fromHub is not asked
    'vault.take': (host, p) => {
      notPending(host)
      const x = vaultOf(host).get(p.id)
      if (x?.e.kind !== 'file' || !onGroup(x.e.groups, groupAt(host, p.host)))
        throw new Error(`no vault file ${p.id} for ${p.host}`)
      if (!cx.H(host).hub?.includes(p.host)) throw new Error(`${p.host} is no connected member of this hub`)
      place(p.host, { path: x.e.name, mode: x.e.mode ?? 0o600, data: x.value, over: p.seen })
      return {}
    },
    'vault.put': (host, p) => {
      fromHub(host)
      place(host, p)
      return {}
    },
    'vault.drop': (host, p) => {
      fromHub(host)
      const x = filesOf(host).get(p.path)
      if (x?.ours === p.sha256 && x.disk === x.ours) filesOf(host).delete(p.path)
      else if (x) delete x.ours
      return {}
    },
    'vault.state': (host, p) => {
      const own = mods().secretsOf(host),
        shared = mods().sharedOf(host),
        f = filesOf(host)
      const kept = (n: string, sha: string) => !!sha && keeps.get(`${host}\0file:${n}`) === sha
      return {
        secrets: Object.fromEntries(
          p.secrets.map((n) => [n, { sha256: shared.get(n)?.sha ?? '', ...(own.has(n) && { own: true as const }) }]),
        ),
        files: Object.fromEntries(
          p.files.map((n) => {
            const x = f.get(n)
            return [
              n,
              x
                ? {
                    sha256: x.disk,
                    ...(x.ours && { ours: x.ours }),
                    ...(kept(n, x.disk) && { kept: true as const }),
                  }
                : { sha256: '' },
            ]
          }),
        ),
        owned: {
          secrets: [...shared.keys()],
          files: [...f].flatMap(([n, x]) => (x.ours ? [n] : [])),
        },
      }
    },
    'vault.keep': (host, p) => {
      const now = filesOf(host).get(p.name)?.disk ?? ''
      if (now !== p.seen) throw new Error(`${p.name} changed since it was shown; look again`)
      keeps.set(`${host}\0file:${p.name}`, now)
      return {}
    },
    'kit.review': (host, p) => {
      const l = libOf(host),
        b = kitBytes(l, p.name)
      const r = l.ready.get(p.name)
      return {
        name: p.name,
        from: r ? execView(readKit(r)) : null,
        to: execView(readKit(b)),
        files: { added: [], removed: [], changed: [] },
      }
    },
    'kit.approve': (host, p) => {
      notPending(host)
      const l = libOf(host),
        b = kitBytes(l, p.name)
      if (readKit(b).exec !== p.exec) throw new HostError('stale', `${p.name} changed since it was shown; look again`)
      l.approved.set(p.name, new Set([...(l.approved.get(p.name) ?? []), p.exec]))
      promote(l, p.name)
      changed(host, true)
      return view(l, p.name)
    },
    'kit.rerun': (host, p) => {
      const k = placedOf(host).get(p.name)
      if (!k) throw new Error(`no kit ${p.name} on this host`)
      runTools(host, k, !!p.script)
      return k
    },
    'kit.answer': (host, p) => {
      const w = p.tool === 'item:codegraph' && asking.get(`${host}\0${p.name}`)
      if (!w || w.at !== p.at) throw new HostError('stale', `nothing of ${p.name} asks now`)
      w.go()
      return {}
    },
    'kit.log': (host, p) => {
      if (!placedOf(host).has(p.name)) throw new Error(`no kit ${p.name} on this host`)
      return { text: logTail(logs.get(`${host}\0${p.name}`) ?? '', p.tail) }
    },
    'kit.resolve': (host, p) => {
      const k = placedOf(host).get(p.name)
      const c = k?.conflicts.find((x) => x.path === p.path)
      if (!k || !c) throw new Error(`${p.path} is no conflict of ${p.name}`)
      if (c.disk !== p.disk || c.kit !== p.kit) throw new HostError('stale', `${p.path} changed since it was shown`)
      k.conflicts = k.conflicts.filter((x) => x !== c)
      if (p.take === 'take') k.files++
      changed(host, false)
      return k
    },
  } satisfies Partial<Handlers>
  // As hostd's move of the library's folder: refused while a hub's move waits, if it has files to move.
  const moveDir = (host: string) => {
    const l = libOf(host)
    if (l.bytes.size || l.ready.size || l.groups.size) notPending(host)
  }
  return { api, moveDir }
}
