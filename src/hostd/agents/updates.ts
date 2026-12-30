// tool.updates: each found tool's newest version, asked the way it was installed (ToolStatus.via).
import { realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { modules } from '../../adapters/index.ts'
import { AGENT_TRAITS, isAgent } from '../../agents.ts'
import { ttlCache } from '../../lib/cache.ts'
import { runFile } from '../../node/proc.ts'
import {
  type AcpId,
  type AgentChannel,
  type AgentKind,
  AGENTS,
  isAcpId,
  type Params,
  type Result,
  type Tool,
  type ToolStatus,
  VERSION,
} from '../../protocol.ts'
import { npmManifest } from '../../schema/external/external.ts'
import { parse } from '../../schema/settings.ts'

// Each update check's own name to the registries, the site and GitHub, in place of the runtime's.
export const UA = { 'user-agent': `duckdock/${VERSION}` }

const BREW = /^(.*)\/(Cellar|Caskroom)\/([^/]+)\//
// From where the path really lives: <prefix>/Cellar/<formula>/… or <prefix>/Caskroom/<cask>/… is Homebrew's, the
// first …/node_modules/<pkg>/… a global npm package's. Anything else (the vendors' installers): none.
export function viaOf(path: string): ToolStatus['via'] {
  let real: string
  try {
    real = realpathSync(path)
  } catch {
    return undefined
  }
  const b = BREW.exec(real)
  const n = /\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(real)
  // An npm global inside Homebrew's node keg is npm's: `brew upgrade node` would not update it.
  if (b && !(n && /^node(@\d+)?$/.test(b[3]!))) return { by: 'brew', pkg: b[3]!, cask: b[2] === 'Caskroom' }
  return n ? { by: 'npm', pkg: n[1]! } : undefined
}

// Versions compare by their first dotted number ("gh version 2.103.2 (2026-…)" is 2.103.2); either without one: no.
// A version's first dotted number, as a version line names it.
export const versionNumber = (v?: string | null) => /\d+(?:\.\d+)+/.exec(v ?? '')?.[0]
const nums = (v?: string | null) => versionNumber(v)?.split('.').map(Number)
export function newer(latest: string, installed?: string | null) {
  const a = nums(latest),
    b = nums(installed)
  if (!a || !b) return false
  for (let i = 0; i < Math.max(a.length, b.length); i++)
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0)
  return false
}

const why = (e: unknown) =>
  (e as Error)?.name === 'TimeoutError' ? 'timed out' : String((e as Error)?.message ?? e).slice(0, 100)

type Manifest = ReturnType<typeof npmManifest.parse>
// owner/name, whichever way the manifest writes the address.
const repoOf = ({ repository: r }: Manifest) =>
  (typeof r === 'string' ? r : r?.url)
    ?.toLowerCase()
    .replace(/(\.git)?(#.*)?\/?$/, '')
    .split(/[/:]/)
    .slice(-2)
    .join('/')
// Whether the package at path is the public registry's one of that name. npm does not record where a global package came
// from, and one from git, a file or a private registry can share its name with a stranger's: that one must never take its
// place. So the registry has the installed version, and it names the same repository (none: the same description).
async function isPublic(path: string, pkg: string, get: typeof fetch) {
  const real = realpathSync(path),
    dir = `/node_modules/${pkg}/`,
    f = join(real.slice(0, real.indexOf(dir)), dir, 'package.json')
  const mine = parse(npmManifest, JSON.parse(await readFile(f, 'utf8')), f)
  const r = await get(`https://registry.npmjs.org/${pkg}/${mine.version}`, {
    headers: UA,
    signal: AbortSignal.timeout(10_000),
  })
  if (r.status === 404) return false
  if (!r.ok) throw new Error(`npm registry: HTTP ${r.status}`)
  const theirs = parse(npmManifest, await r.json(), pkg),
    repo = repoOf(mine)
  return repo ? repo === repoOf(theirs) : !!mine.description && mine.description === theirs.description
}

// The release channel, as its npm dist-tag, that a tool's own update follows (AgentModule.channel): claude's stable
// channel serves an older version than latest, and an offer of latest never installs. env: the one the agent's chats
// get, where its config is.
export const readChannel = async (t: Tool | AcpId, env: Record<string, string | undefined>): Promise<AgentChannel> =>
  (isAgent(t) && (await modules[t]()).channel?.(env)) || { channel: 'latest' }

// registry: the ACP registry's version of an agent that the catalog installed. get: tests' fetch; tag: each tool's channel (readChannel, with hostd's last write failure). Brew runs once per Homebrew prefix (`brew update`, then `brew outdated`), fetches go in parallel.
export async function toolUpdates(
  tools: Partial<Record<Tool | AcpId, ToolStatus | null>>,
  tag: (t: Tool | AcpId) => Promise<AgentChannel>,
  get: typeof fetch = fetch,
  registry?: (a: AcpId, via: ToolStatus['via']) => Promise<string | undefined>,
): Promise<Omit<Result<'tool.updates'>, 'fetchedAt'>> {
  const latest: Partial<Record<Tool | AcpId, string>> = {},
    channels: Partial<Record<AgentKind, AgentChannel>> = {},
    errs: string[] = []
  const ask = (t: Tool | AcpId, p: Promise<string>) =>
    p.then(
      (v) => void (newer(v, tools[t]?.version) && (latest[t] = v)),
      (e) => void errs.push(`${t}: ${why(e)}`),
    )
  const dist = async (t: Tool | AcpId, pkg: string) => {
    const [{ channel: tg }, r] = await Promise.all([
      tag(t),
      get(`https://registry.npmjs.org/-/package/${pkg}/dist-tags`, {
        headers: UA,
        signal: AbortSignal.timeout(10_000),
      }),
    ])
    if (!r.ok) throw new Error(`npm registry: HTTP ${r.status}`)
    const v = ((await r.json()) as Record<string, unknown> | null)?.[tg]
    if (typeof v !== 'string') throw new Error(`npm registry: no ${tg} for ${pkg}`)
    return v
  }
  const ghRelease = () =>
    get('https://github.com/cli/cli/releases/latest', {
      headers: UA,
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    }).then((r) => {
      const v = /\/tag\/v?([^/]+)$/.exec(r.headers.get('location') ?? '')?.[1]
      return v ?? Promise.reject(new Error(`github: no latest release (HTTP ${r.status})`))
    })
  const brews = new Map<string, [Tool | AcpId, { pkg: string; cask: boolean }][]>() // brew binary → its tools
  const asks: Promise<void>[] = []
  for (const [t, s] of Object.entries(tools) as [Tool | AcpId, ToolStatus | null][]) {
    // ponytail: an agent without a source (AgentTraits.latest), git and tmux (the distro's) are not checked; add a source per
    // tool when one compares.
    const source = isAgent(t) ? AGENT_TRAITS[t].latest : undefined
    if (!s || source === null || t === 'git' || t === 'tmux') continue
    if (isAcpId(t) && (s.via?.by === 'uv' || s.via?.by === 'archive'))
      asks.push(
        ask(
          t,
          Promise.resolve(registry?.(t, s.via)).then((v) => v ?? ''),
        ),
      )
    else if (s.via?.by === 'brew') {
      let real = ''
      try {
        real = realpathSync(s.path)
      } catch {}
      const prefix = BREW.exec(real)?.[1]
      if (!prefix) errs.push(`${t}: its Homebrew prefix is gone`)
      else {
        const brew = join(prefix, 'bin/brew')
        brews.set(brew, [...(brews.get(brew) ?? []), [t, s.via]])
      }
    } else if (s.via?.by === 'npm') {
      const { pkg } = s.via,
        known = isAcpId(t) ? isPublic(s.path, pkg, get) : Promise.resolve(true)
      asks.push(
        ask(
          t,
          known.then((yes) => (yes ? dist(t, pkg) : '')),
        ),
      )
    } else if (source?.npm) asks.push(ask(t, dist(t, source.npm)))
    else if (t === 'gh') asks.push(ask(t, ghRelease()))
  }
  for (const [brew, ts] of brews) {
    asks.push(
      (async () => {
        const up = await runFile([brew, 'update', '--quiet'], { timeoutMs: 120_000 }).catch(() => null)
        if (up?.code !== 0) errs.push(`brew update ${up?.code === null ? 'timed out' : 'failed'}`) // outdated still answers, from what it has
        const r = await runFile([brew, 'outdated', '--json=v2', '--greedy-auto-updates'], { timeoutMs: 60_000 }).catch(
          () => null,
        )
        let j: {
          formulae?: { name: string; current_version: string }[]
          casks?: { name: string; current_version: string }[]
        }
        try {
          j = JSON.parse(r!.stdout)
        } catch {
          return void errs.push(`brew outdated ${r?.code === null ? 'timed out' : 'failed'}`)
        }
        for (const [t, v] of ts) {
          const e = (v.cask ? j.casks : j.formulae)?.find((x) => x.name === v.pkg || x.name.endsWith(`/${v.pkg}`)) // a tap's is user/tap/name
          if (e) await ask(t, Promise.resolve(e.current_version.split(',')[0]!)) // a cask's "1.4.7,<build>"
        }
      })(),
    )
  }
  // The channel each agent's update follows, as its config says now (duckdock's choice, or the managed settings' over it).
  for (const a of AGENTS)
    if (tools[a] && AGENT_TRAITS[a].channel)
      asks.push(
        tag(a).then(
          (c) => void (channels[a] = c),
          (e) => void errs.push(`${a}: ${why(e)}`),
        ),
      )
  await Promise.all(asks)
  return {
    latest,
    ...(Object.keys(channels).length > 0 && { channels }),
    ...(errs.length > 0 && { error: errs.join('; ') }),
  }
}

// tool.updates: one check at a time; an ask while one runs (the app's, as an update's refresh is under way) gets it,
// refresh or not. A check with an error is asked again next time, and drops an older cache; one that throws keeps it.
// forget: the next ask checks again (an agent's channel changed).
export function createUpdates(
  find: () => Promise<Parameters<typeof toolUpdates>[0]>,
  tag: Parameters<typeof toolUpdates>[1],
  registry: Parameters<typeof toolUpdates>[3],
) {
  const cache = ttlCache<Promise<Result<'tool.updates'>>>(3600_000, 1)
  const ask = (p: Params<'tool.updates'>) => {
    const prev = cache.peek('updates')
    const v = cache.once('updates', p.refresh, () =>
      find()
        .then((tools) => toolUpdates(tools, tag, fetch, registry))
        .then((r) => ({ ...r, fetchedAt: Date.now() })),
    )
    void v.then(
      (x) => x.error && cache.peek('updates') === v && cache.delete('updates'),
      () =>
        prev
        && prev !== v
        && !cache.peek('updates')
        && void prev.then((o) => !cache.peek('updates') && cache.set('updates', prev, o.fetchedAt)),
    )
    return v
  }
  return Object.assign(ask, { forget: () => cache.delete('updates') })
}
