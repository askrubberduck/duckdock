// The catalog of agents over ACP: the public registry's list (agent.catalog), and how this host installs one of them
// (tool.install of acp:<id>). An installed one is an entry of the host's settings as the human's own is, so a chat
// knows nothing of the catalog. npm's and uv's packages are global ones; an archive goes to <home>/agents/<id>/<version>.
import { existsSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'

import { archiveCmd, npmAgentCmd, uvAgentCmd } from '../../install-cmd.ts'
import { ttlCache } from '../../lib/cache.ts'
import { Duration } from '../../lib/time.ts'
import { which } from '../../node/proc.ts'
import { UA } from '../../node/versions.ts'
import type { AcpId, CatalogAgent, HostSettings, Params, Result, ToolStatus } from '../../protocol.ts'
import { registryAgent, type RegistryAgent, registryFile } from '../../schema/acp-registry.ts'
import { npmManifest } from '../../schema/external/external.ts'
import { parse } from '../../schema/settings.ts'

// Mutable for tests.
export const registryAt = { url: 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json' }
// The registry's wrappers of duckdock's built-in agents.
const BUILT_IN = new Set(['antigravity-acp', 'claude-acp', 'codex-acp', 'grok-build', 'opencode', 'opencode-v2'])

const folderOf = (home: string, a: AcpId) => join(home, 'agents', a.slice(4))
// The version of the agent a's program at path, where the catalog unpacked it.
export function unpacked(home: string, a: AcpId, path: string): string | undefined {
  const dir = folderOf(home, a) + sep
  return path.startsWith(dir) ? path.slice(dir.length).split(sep)[0] : undefined
}

// The registry's names of this machine's builds. One for glibc does not start on musl; a glibc host may have musl too.
const ARCH: Record<string, string> = { arm64: 'aarch64', x64: 'x86_64' }
const GLIBC = ['/lib64/ld-linux-x86-64.so.2', '/lib/ld-linux-aarch64.so.1']
const isMusl = () =>
  existsSync(`/lib/ld-musl-${ARCH[process.arch] ?? process.arch}.so.1`) && !GLIBC.some((f) => existsSync(f))
const target = () => `${process.platform}-${ARCH[process.arch] ?? process.arch}${isMusl() ? '-musl' : ''}`

type Build = { args: string[]; env?: Record<string, string> } & (
  | { by: 'npm' | 'uv'; pkg: string; version: string }
  | { by: 'archive'; url: string; cmd: string; version: string; sha256?: string }
)
// How this host installs it: from npm if it is there, as npm says its newer versions itself; null: no build for it.
function buildOf(a: RegistryAgent): Build | null {
  const { npx, uvx, binary } = a.distribution
  const p = npx ?? uvx
  if (p) {
    const [, pkg, version] = /^(.+?)(?:@|==)([^@=]+)$/.exec(p.package)!
    return { by: npx ? 'npm' : 'uv', pkg: pkg!, version: version!, args: p.args ?? [], ...(p.env && { env: p.env }) }
  }
  const b = binary?.[target()]
  if (!b) return null
  return {
    by: 'archive',
    url: b.archive,
    cmd: b.cmd.replace(/^(\.\/)+/, ''),
    version: a.version,
    ...(b.sha256 && { sha256: b.sha256.toLowerCase() }),
    args: b.args ?? [],
    ...(b.env && { env: b.env }),
  }
}

// The program of an npm package as npx picks it: its only one, else the one of the package's name.
function binOf(pkg: string, bin: string | Record<string, string> | null | undefined) {
  const own = pkg.split('/').at(-1)!
  if (typeof bin === 'string') return own
  const names = Object.keys(bin ?? {})
  return names.includes(own) ? own : new Set(Object.values(bin ?? {})).size === 1 ? names[0] : undefined
}
// The bare name where the chats' PATH finds this very program, so a Node update that moves npm's folder keeps it.
function onPath(path: string) {
  const name = path.split('/').at(-1)!,
    found = which(name)
  return found && realpathSync(found) === realpathSync(path) ? name : path
}

// argv: hidden or the human's terminal's; settle: after its exit, the agent's entry in the host's settings.
export type AcpInstall = { argv: (hidden: boolean) => string[]; settle: (code: number) => Promise<void> }

// A folder that cannot be deleted stops nothing.
const kept = (e: unknown) => console.error(`duckdock hostd: an old agent stays: ${(e as Error).message}`)

export function createAcpRegistry(o: {
  home: string
  host: () => HostSettings
  setHost: (patch: HostSettings) => unknown
}) {
  const cache = ttlCache<Promise<{ agents: RegistryAgent[]; at: number }>>(Duration.Hour, 1)
  async function read() {
    const r = await fetch(registryAt.url, { headers: UA, signal: AbortSignal.timeout(10_000) })
    if (!r.ok) throw new Error(`ACP registry: HTTP ${r.status}`)
    const agents = parse(registryFile, await r.json(), 'ACP registry').agents.flatMap((x) => {
      const a = registryAgent.safeParse(x)
      return a.success && !BUILT_IN.has(a.data.id) ? [a.data] : []
    })
    return { agents, at: Date.now() }
  }
  function registry(refresh?: boolean) {
    const was = cache.peek('list')
    const v = cache.once('list', refresh, read)
    // a failed read is asked again next time, and keeps the list before it
    v.catch(() => {
      if (cache.peek('list') && cache.peek('list') !== v) return
      cache.delete('list')
      if (was && was !== v) void was.then((l) => !cache.peek('list') && cache.set('list', was, l.at))
    })
    return v
  }
  const entry = async (a: AcpId) => (await registry()).agents.find((x) => `acp:${x.id}` === a)

  async function catalog(p: Params<'agent.catalog'>): Promise<Result<'agent.catalog'>> {
    const { agents, at } = await registry(p.refresh)
    return {
      agents: agents.map((a): CatalogAgent => {
        const b = buildOf(a),
          url = [a.website, a.repository].find((u) => u?.startsWith('https://'))
        return {
          id: `acp:${a.id}`,
          name: a.name,
          version: b?.version ?? a.version,
          by: b?.by ?? null,
          ...(a.description && { description: a.description }),
          ...(url && { url }),
          ...(b?.by === 'archive' && !b.sha256 && { unverified: true as const }),
        }
      }),
      fetchedAt: at,
    }
  }

  // What the catalog itself updates: its archives, and its uv packages (npm's go npm's way, agents/updates.ts).
  const takes = (b: Build, via: ToolStatus['via']) =>
    via?.by === 'archive' || (via?.by === 'uv' && b.by === 'uv' && b.pkg === via.pkg)
  // The registry's version of an agent that the catalog updates; none: it left the registry, or has no build here now.
  async function latest(a: AcpId, via: ToolStatus['via']) {
    const e = await entry(a),
      b = e && buildOf(e)
    return b && takes(b, via) ? b.version : undefined
  }

  // An install or an update (via: the agent's now) of a catalog's agent; null: not the catalog's to update.
  async function plan(a: AcpId, up?: { via: ToolStatus['via'] }): Promise<AcpInstall | null> {
    const mine = o.host().agents?.[a]
    // an entry whose program is gone (a restore, a deleted folder) gets it again
    if (!up && mine?.command && which(mine.command[0]!)) throw new Error(`${a} is already set up on this host`)
    if (up && up.via?.by !== 'archive' && up.via?.by !== 'uv') return null
    const e = await entry(a)
    if (!e) {
      if (up) return null
      throw new Error(`${a} is not in the ACP registry`)
    }
    const b = buildOf(e)
    if (!b) throw new Error(`${e.name} has no build for ${target()}`)
    if (up && !takes(b, up.via)) return null
    const dir = b.by === 'archive' ? join(folderOf(o.home, a), b.version) : await mkdtemp(join(tmpdir(), 'dd-acp-')),
      out = join(dir, 'out') // where npm's and uv's scripts say their folder
    async function exe() {
      if (b!.by === 'archive') return join(dir, b!.cmd)
      const at = (await readFile(out, 'utf8')).trim()
      if (b!.by === 'uv') return onPath(join(at, b!.pkg))
      const f = join(at, b!.pkg, 'package.json'),
        bin = binOf(b!.pkg, parse(npmManifest, JSON.parse(await readFile(f, 'utf8')), f).bin)
      if (!bin) throw new Error(`${b!.pkg} names no program to run`)
      return onPath(join(at, '../../bin', bin))
    }
    return {
      argv: (hidden) =>
        b.by === 'archive'
          ? archiveCmd(b.url, b.sha256 ?? '', dir, b.cmd)
          : b.by === 'npm'
            ? npmAgentCmd(`${b.pkg}@${b.version}`, out, { hidden })
            : uvAgentCmd(`${b.pkg}==${b.version}`, out, { hidden }),
      async settle(code) {
        try {
          if (code !== 0) return
          const path = await exe()
          const now = o.host().agents?.[a]
          if (JSON.stringify(now?.command) !== JSON.stringify(mine?.command))
            throw new Error(`${a} was changed in the settings meanwhile`)
          // the human's arguments stay
          o.setHost({
            agents: {
              [a]: now
                ? { command: [path, ...(now.command?.slice(1) ?? [])] }
                : { name: e.name, command: [path, ...b.args], ...(b.env && { env: b.env }) },
            },
          })
          if (b.by === 'archive') await prune(a, [b.version, now?.command && unpacked(o.home, a, now.command[0]!)])
        } finally {
          if (b.by !== 'archive') await rm(dir, { recursive: true, force: true })
        }
      },
    }
  }
  // The version before stays till the next update: running chats use it.
  async function prune(a: AcpId, keep: (string | undefined)[]) {
    const root = folderOf(o.home, a)
    for (const v of await readdir(root))
      if (!keep.includes(v)) await rm(join(root, v), { recursive: true, force: true }).catch(kept)
  }
  // At hostd's start, when no chat runs: the folders of agents that the human removed.
  function sweep() {
    const root = join(o.home, 'agents')
    if (!existsSync(root)) return
    const agents = o.host().agents ?? {},
      words = Object.values(agents).flatMap((x) => x?.command ?? []) // a wrapper may start it
    for (const id of readdirSync(root)) {
      const dir = join(root, id)
      if (Object.hasOwn(agents, `acp:${id}`) || words.some((w) => w.includes(dir + sep))) continue
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch (e) {
        kept(e)
      }
    }
  }
  return { catalog, latest, plan, sweep }
}

const NORM = (s: string) => s.toLowerCase().replace(/[-_.]+/g, '-')
// A uv tool's package and version, by where its program really lives (<tools>/<pkg>/bin/<program>); its folder of
// installed packages names the version.
export function uvTool(real: string): { pkg: string; version: string | null } | undefined {
  const m = /^(.*\/uv\/tools\/([^/]+))\/bin\/[^/]+$/.exec(real)
  if (!m) return undefined
  const [, root, pkg] = m
  try {
    for (const py of readdirSync(join(root!, 'lib')))
      for (const d of readdirSync(join(root!, 'lib', py, 'site-packages'))) {
        const x = /^(.+)-([^-]+)\.dist-info$/.exec(d)
        if (x && NORM(x[1]!) === NORM(pkg!)) return { pkg: pkg!, version: x[2]! }
      }
  } catch {}
  return { pkg: pkg!, version: null }
}
// An npm package's version, from its own package.json: many agents take no --version, and start instead.
export function npmVersion(real: string, pkg: string): string | null {
  const dir = `/node_modules/${pkg}/`
  try {
    const f = join(real.slice(0, real.indexOf(dir)), dir, 'package.json')
    return parse(npmManifest, JSON.parse(readFileSync(f, 'utf8')), f).version
  } catch {
    return null
  }
}
