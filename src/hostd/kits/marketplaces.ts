// Plugin marketplaces on this host (protocol.ts kit.marketplaces, kit.marketplace): those an agent's CLI has
// connected, read from the CLI's own copy, and the known ones not connected (src/kits/marketplaces.ts), read from a shallow
// clone in <home>/marketplaces. A plugin's skills are the skill dirs of a plugin that lives in its marketplace's repo.
// Which plugins an agent has (present) reads its files, and codex's and agy's CLI lists as last read: a kit's status
// asks often.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'

import type { z } from 'zod'

import { AGENT_TRAITS } from '../../agents.ts'
import { partName, sha256 } from '../../kits/kit.ts'
import {
  duckFirst,
  duckSkillsFirst,
  knownMarkets,
  marketAgent,
  MARKET_NAME,
  MARKET_SOURCE,
} from '../../kits/marketplaces.ts'
import { ttlCache } from '../../lib/cache.ts'
import { capRedacted } from '../../lib/redact.ts'
import { Duration } from '../../lib/time.ts'
import { netEnv } from '../../node/git.ts'
import { agentHome, envOf, runFile, userHome, which } from '../../node/proc.ts'
import type { AgentKind, HostSettings, Marketplace, MarketPlugin, Params } from '../../protocol.ts'
import {
  agyPluginList,
  claudePlugins,
  claudeMarkets,
  codexConfigPlugins,
  codexMarkets,
  codexPluginList,
  marketManifest,
  type MarketManifest,
} from '../../schema/external/plugin.ts'
import { parse } from '../../schema/settings.ts'
import { runPath } from '../host-ops.ts'
import { inside } from '../path.ts'

const CLI_MS = 30_000 // one CLI read at most
const GIT_MS = 5 * Duration.Minute // a clone or fetch at most
const READ_MS = Duration.Minute // a CLI's marketplace list, kept
const CLONE_MS = 10 * Duration.Minute // a clone read again without a fetch this long
const FILE_MS = 2000 // an installed list read from a file, kept: a status reads it for each plugin

// A connected marketplace: its source (a kit's [[plugins]] source; null: a local path, or it comes with the agent) and
// its copy's root.
type Conn = { name: string; source: string | null; root: string | null }
const sourceOf = (v: string | null | undefined) => (v && v.length <= 300 && MARKET_SOURCE.test(v) ? v : null)
const urlOf = (src: string) => (src.startsWith('https://') ? src : `https://github.com/${src}.git`)

export function createMarketplaces(o: {
  home: string
  host: () => HostSettings
  env: () => Record<string, string> // the host env, secrets resolved: what the agents' CLIs run with
  redact: (s: string) => string // an error's text, before it is cut
}) {
  const cli = (a: AgentKind) => o.host().agents?.[a]?.binary ?? which(AGENT_TRAITS[a].exe, runPath()) ?? null
  // A CLI's JSON, parsed; null: the CLI is not on this host.
  async function json<S extends z.ZodType>(a: AgentKind, args: string[], schema: S): Promise<z.output<S> | null> {
    const bin = cli(a)
    if (!bin) return null
    const what = `${AGENT_TRAITS[a].exe} ${args.join(' ')}`
    const r = await runFile([bin, ...args], {
      cwd: userHome(),
      env: { ...o.env(), PATH: runPath() },
      timeoutMs: CLI_MS,
    })
    if (r.code !== 0)
      throw new Error(`${what} exited ${r.code}: ${capRedacted(r.stderr.trim(), o.redact, 300, 'tail')}`)
    return parse(schema, JSON.parse(r.stdout), what)
  }

  // By the agent whose CLI has marketplaces (marketAgent): its list, and where a marketplace keeps marketplace.json.
  const MARKETS: Record<AgentKind, { manifest: string; list: () => Promise<Conn[]> } | null> = {
    claude: {
      manifest: '.claude-plugin/marketplace.json',
      list: async () =>
        ((await json('claude', ['plugin', 'marketplace', 'list', '--json'], claudeMarkets)) ?? []).map((m) => ({
          name: m.name,
          source: sourceOf(m.repo ?? m.url),
          root: m.installLocation ?? null,
        })),
    },
    codex: {
      manifest: '.agents/plugins/marketplace.json',
      list: async () =>
        ((await json('codex', ['plugin', 'marketplace', 'list', '--json'], codexMarkets))?.marketplaces ?? []).map(
          (m) => ({ name: m.name, source: sourceOf(m.marketplaceSource?.source), root: m.root ?? null }),
        ),
    },
    opencode: null,
    antigravity: null,
    grok: null,
  }
  const conns = ttlCache<Promise<Conn[]>>(READ_MS, 10)
  // A CLI that fails reads as no marketplace: the editor still offers the known ones.
  const connected = (a: AgentKind) => {
    const m = marketAgent(a)
    return conns.once(m, false, () =>
      (MARKETS[m]?.list() ?? Promise.resolve([])).catch((e: Error) => {
        console.error(`duckdock hostd: ${m}'s marketplaces: ${e.message}`)
        return []
      }),
    )
  }

  // Installed plugins as their files say (by plugin@marketplace), and the CLI lists as last read (last): codex's
  // config.toml lacks the remote ones, agy keeps no file of them.
  const files = ttlCache<Set<string>>(FILE_MS, 10)
  const keysOf = (path: string, read: (text: string) => Record<string, unknown> | null | undefined) =>
    files.once(path, false, () => {
      try {
        return new Set(Object.keys(read(readFileSync(path, 'utf8')) ?? {}))
      } catch {
        return new Set<string>() // no file: none
      }
    })
  const LISTS: Record<AgentKind, (() => Promise<string[]>) | null> = {
    claude: null,
    codex: async () =>
      ((await json('codex', ['plugin', 'list', '--json'], codexPluginList))?.installed ?? [])
        .filter((p) => p.installed !== false)
        .map((p) => p.pluginId),
    antigravity: async () =>
      ((await json('antigravity', ['plugin', 'list', '--json'], agyPluginList)) ?? []).map((p) => p.name),
    opencode: null,
    grok: null,
  }
  const lists = ttlCache<Promise<Set<string>>>(READ_MS, 10),
    last = ttlCache<Set<string>>(Infinity, 10)
  // A CLI list read again past READ_MS; a failed read keeps the last one.
  const listed = (a: AgentKind) =>
    lists.once(a, false, () =>
      (LISTS[a]?.() ?? Promise.resolve([])).then(
        (l) => (last.set(a, new Set(l)), last.peek(a)!),
        () => last.peek(a) ?? new Set<string>(),
      ),
    )
  // The last list read; none yet: a read starts for the next ask.
  const lastList = (a: AgentKind) => last.peek(a) ?? (void listed(a), new Set<string>())
  const PRESENT: Record<AgentKind, ((plugin: string, market: string) => boolean) | null> = {
    claude: (p, m) => {
      const f = join(agentHome('claude', envOf(o.host(), 'claude')), 'plugins', 'installed_plugins.json')
      return keysOf(f, (t) => parse(claudePlugins, JSON.parse(t), f).plugins).has(`${p}@${m}`)
    },
    codex: (p, m) => {
      const f = join(agentHome('codex', envOf(o.host(), 'codex')), 'config.toml')
      return (
        lastList('codex').has(`${p}@${m}`)
        || keysOf(f, (t) => parse(codexConfigPlugins, Bun.TOML.parse(t), f).plugins).has(`${p}@${m}`)
      )
    },
    // agy names a plugin without its marketplace
    antigravity: (p) => lastList('antigravity').has(p),
    opencode: null,
    grok: null,
  }
  const present = (a: AgentKind, plugin: string, market: string) => !!PRESENT[a]?.(plugin, market)

  // A path's real one when it is in root by its real path too (no link out); null: not, or none.
  function within(root: string, path: string) {
    try {
      const r = realpathSync(root),
        d = realpathSync(path)
      return inside(r, d) ? d : null
    } catch {
      return null
    }
  }
  // A plugin's folder in its marketplace's copy, when its source is a path in it.
  function localDir(root: string, src: MarketManifest['plugins'][number]['source']) {
    const path = typeof src === 'string' ? src : src?.source === 'local' ? src.path : null
    return !path || path.startsWith('/') ? null : within(root, join(root, path))
  }
  // A plugin's skill dir, its skills/ and it in root.
  const skillDir = (root: string, dir: string, s: string) =>
    (within(root, join(dir, 'skills')) && within(root, join(dir, 'skills', s))) || null
  // Its skills: each dir of skills/ with a SKILL.md, no link, a name a kit can hold, in root by its real path too.
  function skillsIn(root: string, dir: string) {
    const at = join(dir, 'skills')
    try {
      return duckSkillsFirst(
        readdirSync(at).filter((n) => {
          try {
            const st = lstatSync(join(at, n))
            return (
              st.isDirectory() && partName(n) && lstatSync(join(at, n, 'SKILL.md')).isFile() && !!skillDir(root, dir, n)
            )
          } catch {
            return false
          }
        }),
      )
    } catch {
      return []
    }
  }
  function manifestAt(a: AgentKind, root: string) {
    const f = join(root, MARKETS[marketAgent(a)]!.manifest)
    const m = parse(marketManifest, JSON.parse(readFileSync(f, 'utf8')), f)
    return { name: m.name, plugins: m.plugins.filter((p) => MARKET_NAME.test(p.name)) }
  }
  const pluginsAt = (a: AgentKind, market: string, root: string): MarketPlugin[] =>
    manifestAt(a, root).plugins.map((p) => {
      const d = localDir(root, p.source)
      return {
        name: p.name,
        ...(p.description && { description: p.description }),
        skills: d ? skillsIn(root, d) : [],
        installed: present(a, p.name, market),
      }
    })
  const view = (a: AgentKind, c: Conn): Marketplace => {
    try {
      if (!c.root) throw new Error('its CLI names no folder for it')
      return { name: c.name, source: c.source, connected: true, plugins: pluginsAt(a, c.name, c.root) }
    } catch (e) {
      return { name: c.name, source: c.source, connected: true, plugins: null, error: (e as Error).message }
    }
  }

  // A marketplace not connected: a shallow clone, fetched again past CLONE_MS (a failed fetch keeps the copy). The
  // source is checked again here: it goes to git as an argv element, https only.
  const clones = ttlCache<Promise<string>>(CLONE_MS, 50)
  const git = (args: string[]) => runFile(['git', ...args], { env: netEnv(o.env()), timeoutMs: GIT_MS, cwd: o.home })
  // Its dir: the source's last part and its URL's hash, so two sources never share one.
  function clone(source: string) {
    if (!sourceOf(source)) throw new Error(`${JSON.stringify(source)}: a source is GitHub owner/repo or an https URL`)
    const url = urlOf(source),
      tail = url
        .replace(/(?:\.git)?\/*$/, '')
        .split('/')
        .at(-1)!
        .replace(/[^\w.-]/g, '_')
        .slice(0, 40),
      dir = join(o.home, 'marketplaces', `${tail}-${sha256(url).slice(0, 10)}`)
    return clones.once(url, false, async () => {
      const was = existsSync(join(dir, '.git')) && (await git(['-C', dir, 'remote', 'get-url', 'origin'])).stdout.trim()
      if (was === url) {
        if ((await git(['-C', dir, 'fetch', '--quiet', '--depth', '1', 'origin', 'HEAD'])).code === 0)
          await git(['-C', dir, 'reset', '--quiet', '--hard', 'FETCH_HEAD'])
        return dir
      }
      rmSync(dir, { recursive: true, force: true })
      mkdirSync(dirname(dir), { recursive: true })
      const r = await git(['clone', '--quiet', '--depth', '1', '--', url, dir])
      if (r.code !== 0)
        throw new Error(
          `git clone ${url}: ${capRedacted(r.stderr.trim(), o.redact, 300, 'tail') || `exited ${r.code}`}`,
        )
      return dir
    })
  }
  const knownSource = (a: AgentKind, name: string) => knownMarkets(a).find((m) => m.name === name)?.source
  // Where a marketplace's copy is: the CLI's, else hostd's clone of source (none: the known one's).
  async function rootOf(a: AgentKind, market: string, source?: string) {
    const c = (await connected(a)).find((m) => m.name === market)
    if (c?.root) return c.root
    const src = source ?? knownSource(a, market)
    if (!src) throw new Error(`no marketplace ${market} here, and no source to read it from`)
    return clone(src)
  }

  const api = {
    // An agent's CLI on this host (its binary setting, else on hostd's PATH); null: none.
    cli,
    connected,
    present,
    // What the CLIs and files say, read again (a kit's plugins before and after their install); codex's CLI list now.
    refresh: async (a: AgentKind) => {
      conns.clear()
      lists.clear()
      files.clear()
      await listed(a)
    },
    // The agent's CLI list read (past READ_MS again): present asks it.
    listed,
    // A plugin's folder (a capture's skills, agy's install): in its marketplace's copy, or none to take.
    pluginDir: async (a: AgentKind, market: string, source: string | undefined, plugin: string) => {
      const root = await rootOf(a, market, source)
      const p = manifestAt(a, root).plugins.find((x) => x.name === plugin)
      if (!p) throw new Error(`marketplace ${market} has no plugin ${plugin}`)
      const d = localDir(root, p.source)
      if (!d) throw new Error(`${plugin}@${market} lives outside its marketplace's repo: it goes by reference only`)
      return { root, dir: d }
    },
    // A plugin's skills' dirs (a capture's): each in its marketplace's copy, by its real path too.
    pluginSkills: async (
      a: AgentKind,
      market: string,
      source: string | undefined,
      plugin: string,
      skills: string[],
    ) => {
      const { root, dir } = await api.pluginDir(a, market, source, plugin)
      return skills.map((s) => {
        const d = skillDir(root, dir, s)
        if (!d) throw new Error(`${plugin}@${market} has no skill ${s} in its marketplace's repo`)
        return d
      })
    },
    'kit.marketplaces': async (p: Params<'kit.marketplaces'>): Promise<{ marketplaces: Marketplace[] }> => {
      const [have] = await Promise.all([connected(p.agent), listed(p.agent)])
      const names = new Set(have.map((c) => c.name))
      return {
        marketplaces: duckFirst([
          ...have.map((c) => view(p.agent, c)),
          ...knownMarkets(p.agent)
            .filter((m) => !names.has(m.name))
            .map((m) => ({ name: m.name, source: m.source, connected: false, plugins: null })),
        ]),
      }
    },
    // No name: one added from source, by the name its marketplace.json gives (the one its CLI registers).
    'kit.marketplace': async (p: Params<'kit.marketplace'>): Promise<Marketplace> => {
      const [have] = await Promise.all([connected(p.agent), listed(p.agent)])
      const c = p.name !== undefined && have.find((m) => m.name === p.name)
      if (c) return view(p.agent, c)
      const source = p.source ?? (p.name !== undefined ? knownSource(p.agent, p.name) : undefined)
      if (!source) throw new Error(`no marketplace ${p.name} here: give its source`)
      if (p.name === undefined) {
        const root = await clone(source)
        const name = manifestAt(p.agent, root).name
        if (!name || !MARKET_NAME.test(name))
          throw new Error(`${source}: its marketplace.json names no marketplace a CLI takes`)
        const c = have.find((m) => m.name === name)
        if (c) return view(p.agent, c)
        return { name, source, connected: false, plugins: pluginsAt(p.agent, name, root) }
      }
      const name = p.name
      try {
        return { name, source, connected: false, plugins: pluginsAt(p.agent, name, await clone(source)) }
      } catch (e) {
        return { name, source, connected: false, plugins: null, error: (e as Error).message }
      }
    },
  }
  return api
}
export type Marketplaces = ReturnType<typeof createMarketplaces>
