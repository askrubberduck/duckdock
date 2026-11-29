// What a kit runs on this host once its files are placed (hostd/kits.ts): its [tools] (packages by name through the
// host's manager, npm's, binaries from a URL checked by sha256 into ~/.local/bin), its [[plugins]] through their
// agents' CLIs (hostd/marketplaces.ts says which are there), and then its install.sh. A tool present (which cmd) is
// not installed again. install.sh runs once per sha256: kit_runs keeps it; a run cut by a
// stop is unknown at the next start, and only kit.rerun runs it again. Output goes through redactStream into a log
// of the last KIT_LOG bytes per kit. A run is an op of the host's one queue (hostd/host-ops.ts): it waits behind an
// install, and a long npm or apt keeps the next apply waiting meanwhile.
import type { Database } from 'bun:sqlite'
import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { dirname, join } from 'node:path'

import { AGENT_TRAITS, type AgentTraits } from '../agents.ts'
import { MANAGERS, type Manager, npmArgv, pkgArgv, pkgTermArgv } from '../install-argv.ts'
import { type Kit, sha256 } from '../kit.ts'
import { type AgentKind, KIT_LOG, type KitScript, type KitTool } from '../protocol.ts'
import { binDir, exec as run, kill, runPath, sys, userHome as user } from './host-ops.ts'
import type { Marketplaces } from './marketplaces.ts'
import { table } from './schema.ts'

type Run = { kit: string; sha: string; state: KitScript['state']; code: number | null; at: number }
type Bin = { kit: string; name: string; path: string; sha: string; dl: string }
const PKG_MS = 15 * 60_000 // a package's install at most
const SCRIPT_MS = 30 * 60_000 // install.sh at most
// A tool's key in a run's states: a plugin's by its agent too (claude's and codex's askrubberduck@askrubberduck).
const keyOf = (x: Pick<KitTool, 'kind' | 'name' | 'agent'>) =>
  x.agent ? `${x.kind}:${x.agent}:${x.name}` : `${x.kind}:${x.name}`

// A tool's state, the first rule that matches. host: what is on the host (ok, missing, conflict); run: what this hostd's
// runs keep of it (none: no run touched it).
//   1. a run holds it (queued, running): the run's. An installer can put the command there before it ends.
//   2. the last run failed it: failed, till a new run clears it. A command there does not undo a failed install
//      (npm's bin, then its postinstall failed).
//   3. on the host: ok, with the last run's install time if a run installed it.
//   4. the last run wants an admin's password for it: that, till it is on the host (the human installs it in a terminal).
//   5. else what is on the host: missing, conflict.
export function toolLook(host: KitTool, run: KitTool | undefined): KitTool {
  if (run?.state === 'queued' || run?.state === 'running') return run
  if (run?.state === 'failed') return run
  if (host.state === 'ok') return run?.state === 'ok' ? run : host
  if (run?.state === 'password') return run
  return host
}

export function createKitRun(o: {
  home: string
  raw: Database
  // The env a run gets (the host env, its kit's secrets resolved) and what to redact from its output.
  env: (secrets: string[]) => { env: Record<string, string>; secrets: Record<string, string> }
  lines: (extra: Record<string, string>) => [string, string][]
  changed: () => void
  plugins: Pick<Marketplaces, 'cli' | 'present' | 'listed' | 'connected' | 'pluginDir' | 'refresh'>
  on: (a: AgentKind) => boolean // the agent is on for this host (agentOn): its plugins go
}) {
  table(
    o.raw,
    `
    CREATE TABLE IF NOT EXISTS kit_runs (
      kit TEXT PRIMARY KEY,
      sha TEXT NOT NULL,
      state TEXT NOT NULL,
      code INTEGER,
      at INTEGER NOT NULL
    )
  `,
  )
  table(
    o.raw,
    `
    CREATE TABLE IF NOT EXISTS kit_bins (
      kit TEXT NOT NULL,
      name TEXT NOT NULL,
      path TEXT NOT NULL,
      sha TEXT NOT NULL,
      dl TEXT NOT NULL,
      PRIMARY KEY (kit, name)
    )
  `,
  )
  o.raw.run("UPDATE kit_runs SET state = 'unknown' WHERE state = 'running'") // a run this hostd's stop cut
  const q = {
    run: o.raw.query<Run, [string]>('SELECT * FROM kit_runs WHERE kit = ?'),
    setRun: o.raw.query('INSERT OR REPLACE INTO kit_runs (kit, sha, state, code, at) VALUES (?, ?, ?, ?, ?)'),
    bins: o.raw.query<Bin, [string]>('SELECT * FROM kit_bins WHERE kit = ?'),
    binAt: o.raw.query<Bin, [string]>('SELECT * FROM kit_bins WHERE path = ?'),
    setBin: o.raw.query('INSERT OR REPLACE INTO kit_bins (kit, name, path, sha, dl) VALUES (?, ?, ?, ?, ?)'),
    delBin: o.raw.query('DELETE FROM kit_bins WHERE kit = ? AND name = ?'),
  }
  const busy = new Map<string, Map<string, KitTool>>() // by kit: a tool's state past its presence (queued, failed…)
  const logs = new Map<string, string>()
  const say = (kit: string, s: string) => {
    const l = (logs.get(kit) ?? '') + s
    logs.set(kit, l.length > KIT_LOG ? l.slice(-KIT_LOG) : l)
  }

  const has = (cmd: string) => !!Bun.which(cmd, { PATH: runPath() })
  const manager = (): Manager | null =>
    (process.platform === 'darwin' ? (['brew'] as const) : MANAGERS).find((m) => sys(m)) ?? null
  const live = new Map<string, Set<number>>() // by kit: its runs' process groups, for a drop to stop
  const root = () => process.getuid?.() === 0

  // argv to the kit's log, its process group the kit's (a drop kills it). Its exit code (null: not started, or killed).
  const exec = (
    kit: string,
    argv: string[],
    cwd: string,
    env: Record<string, string>,
    secrets: Record<string, string>,
    ms: number,
  ) =>
    run(argv, {
      cwd,
      env,
      ms,
      say: (s) => say(kit, s),
      lines: () => o.lines(secrets),
      group: live.get(kit) ?? (live.set(kit, new Set()), live.get(kit)!),
    })

  const binPlatform = () => `${process.platform}-${process.arch}`
  // A file's sha256, read again only when its stat changed: a status reads every kit binary.
  const shas = new Map<string, { key: string; sha: string }>()
  const diskSha = (path: string) => {
    let st
    try {
      st = lstatSync(path)
    } catch {
      return ''
    }
    if (!st.isFile()) return 'other'
    const key = `${st.mtimeMs}:${st.size}:${st.ino}`
    const hit = shas.get(path)
    if (hit?.key === key) return hit.sha
    const sha = sha256(readFileSync(path))
    shas.set(path, { key, sha })
    return sha
  }
  // A binary's place, and whether it is the kit's as the kit wants it; another kit's or a file not written by it there
  // is a conflict.
  function binState(kit: string, b: NonNullable<NonNullable<Kit['manifest']['tools']>['bin']>[number]) {
    const path = join(binDir(), b.name)
    const want = b.sha256[binPlatform()]
    const row = q.binAt.get(path)
    const disk = diskSha(path)
    if ((row && row.kit !== kit) || (disk && (!row || row.sha !== disk)))
      return { path, want, state: 'conflict' as const }
    return { path, want, state: disk && row?.dl === want ? ('ok' as const) : ('missing' as const) }
  }
  async function getBin(kit: string, b: NonNullable<NonNullable<Kit['manifest']['tools']>['bin']>[number]) {
    const { path, want } = binState(kit, b)
    if (!want) throw new Error(`${b.name}: no build for ${binPlatform()}`)
    const url = b.url.replaceAll('{os}', process.platform).replaceAll('{arch}', process.arch)
    say(kit, `fetch ${url}\n`)
    const r = await fetch(url, { signal: AbortSignal.timeout(300_000) })
    if (!r.ok) throw new Error(`${b.name}: ${url} answered ${r.status}`)
    const dl = new Uint8Array(await r.arrayBuffer())
    if (sha256(dl) !== want) throw new Error(`${b.name}: the download's sha256 is not the kit's; nothing written`)
    let data = dl
    if (/\.(tar\.gz|tgz)$/.test(new URL(url).pathname)) {
      const tmp = join(o.home, 'tmp', `kitbin-${randomBytes(4).toString('hex')}`)
      writeFileSync(tmp, dl, { mode: 0o600 })
      try {
        const tar = sys('tar')
        if (!tar) throw new Error(`${b.name}: no tar here`)
        const p = Bun.spawn([tar, '-xzOf', tmp, '--', b.path ?? b.name], { stdout: 'pipe', stderr: 'ignore' })
        data = new Uint8Array(await new Response(p.stdout).arrayBuffer())
        if ((await p.exited) !== 0 || !data.length)
          throw new Error(`${b.name}: ${b.path ?? b.name} is no file in the archive`)
      } finally {
        rmSync(tmp, { force: true })
      }
    }
    mkdirSync(dirname(path), { recursive: true })
    const part = `${path}.ddkit-${randomBytes(4).toString('hex')}`
    const fd = openSync(part, 'wx', 0o755)
    try {
      writeSync(fd, data)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    chmodSync(part, 0o755)
    // A file put there while it downloaded is the human's: left.
    if (binState(kit, b).state !== 'missing') {
      rmSync(part, { force: true })
      throw new Error(`${b.name}: ${path} appeared meanwhile; left as it is`)
    }
    renameSync(part, path)
    q.setBin.run(kit, b.name, path, sha256(data), want)
  }

  const tools = (kit: Kit) => kit.manifest.tools ?? {}
  const plugins = (kit: Kit) => (kit.manifest.plugins ?? []).filter((p) => o.on(p.agent))
  const idOf = (p: { name: string; marketplace: string }) => `${p.name}@${p.marketplace}`
  // Each tool's state: what this hostd's runs keep of it (busy) over what is on the host, by toolLook.
  function toolsOf(name: string, kit: Kit): KitTool[] {
    const t = tools(kit),
      mem = busy.get(name)
    const pick = (x: KitTool) => toolLook(x, mem?.get(keyOf(x)))
    return [
      ...(t.pkg ?? []).map((p): KitTool => ({
        kind: 'pkg',
        name: p.name,
        state: has(p.cmd ?? p.name) ? 'ok' : 'missing',
      })),
      ...(t.npm ?? []).map((p): KitTool => ({
        kind: 'npm',
        name: p.name,
        state: has(p.cmd ?? p.name) ? 'ok' : 'missing',
      })),
      ...(t.bin ?? []).map((b): KitTool => ({ kind: 'bin', name: b.name, state: binState(name, b).state })),
      // its agent's CLI not here: missing, and no run installs it (the clients say it needs that CLI)
      ...plugins(kit).map((p): KitTool => ({
        kind: 'plugin',
        name: idOf(p),
        agent: p.agent,
        state: o.plugins.present(p.agent, p.name, p.marketplace) ? 'ok' : 'missing',
      })),
    ].map(pick)
  }
  // A tool's new state: running takes its start (at), an end its time (ms). Each but queued goes to the clients at
  // once: an end shows before the next tool starts.
  const mark = (name: string, x: KitTool) => {
    const m = busy.get(name) ?? (busy.set(name, new Map()), busy.get(name)!)
    const key = keyOf(x),
      at = m.get(key)?.at,
      now = Date.now()
    m.set(key, x.state === 'running' ? { ...x, at: now } : x.state === 'queued' || !at ? x : { ...x, at, ms: now - at })
    if (x.state !== 'queued') o.changed()
  }

  // A queued tool its turn passes by (there by now, or a file not the kit's in its place): what the host has shows.
  const pass = (name: string, x: Pick<KitTool, 'kind' | 'name' | 'agent'>) => {
    const m = busy.get(name)
    if (m?.get(keyOf(x))?.state === 'queued') (m.delete(keyOf(x)), o.changed())
  }

  // retry: the tools the last run failed (by kind:name), installed again even with a command there
  async function install(name: string, kit: Kit, retry: ReadonlySet<string>) {
    const t = tools(kit)
    const env = o.env(kit.manifest.secrets ?? [])
    for (const a of new Set(plugins(kit).map((p) => p.agent))) await o.plugins.refresh(a)
    // Each tool not there waits for its turn, shown at once.
    const wait = toolsOf(name, kit).filter(
      (x) => (x.state === 'missing' || retry.has(keyOf(x))) && !(x.agent && !o.plugins.cli(x.agent)),
    )
    for (const x of wait)
      mark(name, { kind: x.kind, name: x.name, ...(x.agent && { agent: x.agent }), state: 'queued' })
    if (wait.length) o.changed()
    for (const p of t.pkg ?? []) {
      if (has(p.cmd ?? p.name) && !retry.has(`pkg:${p.name}`)) {
        pass(name, { kind: 'pkg', name: p.name })
        continue
      }
      const x: KitTool = { kind: 'pkg', name: p.name, state: 'running' }
      mark(name, x)
      const m = manager()
      if (!m) {
        say(name, `${p.name}: no package manager known here\n`)
        mark(name, { ...x, state: 'failed' })
        continue
      }
      if (m !== 'brew' && !root() && !sys('sudo')) {
        say(name, `${p.name}: installing it needs root, and there is no sudo here\n`)
        mark(name, { ...x, state: 'failed' })
        continue
      }
      if (
        m !== 'brew'
        && !root()
        && (await exec(name, ['sudo', '-n', 'true'], user(), env.env, env.secrets, PKG_MS)) !== 0
      ) {
        mark(name, { ...x, state: 'password', argv: pkgTermArgv(m, p.name) })
        continue
      }
      let ok = true
      for (const argv of pkgArgv(m, p.name, { root: root(), hidden: true }))
        if ((await exec(name, argv, user(), env.env, env.secrets, PKG_MS)) !== 0) ok = false
      mark(name, { ...x, state: ok && has(p.cmd ?? p.name) ? 'ok' : 'failed' })
    }
    for (const p of t.npm ?? []) {
      if (has(p.cmd ?? p.name) && !retry.has(`npm:${p.name}`)) {
        pass(name, { kind: 'npm', name: p.name })
        continue
      }
      const x: KitTool = { kind: 'npm', name: p.name, state: 'running' }
      mark(name, x)
      const code = sys('npm')
        ? await exec(name, npmArgv(p.name), user(), env.env, env.secrets, PKG_MS)
        : (say(name, 'no npm here\n'), 1)
      mark(name, { ...x, state: code === 0 && has(p.cmd ?? p.name) ? 'ok' : 'failed' })
    }
    for (const b of t.bin ?? []) {
      const s = binState(name, b).state
      if (s !== 'missing') {
        pass(name, { kind: 'bin', name: b.name })
        continue
      }
      mark(name, { kind: 'bin', name: b.name, state: 'running' })
      await getBin(name, b).then(
        () => mark(name, { kind: 'bin', name: b.name, state: 'ok' }),
        (e: Error) => (say(name, `${e.message}\n`), mark(name, { kind: 'bin', name: b.name, state: 'failed' })),
      )
    }
    // A plugin through its agent's CLI: its marketplace added first when the CLI lacks it and the kit names a source,
    // then plugin@marketplace (agy: the plugin's folder, from the marketplace's copy) installed.
    for (const p of plugins(kit)) {
      const x: KitTool = { kind: 'plugin', name: idOf(p), agent: p.agent, state: 'running' },
        cli = o.plugins.cli(p.agent)
      if (cli) await o.plugins.listed(p.agent)
      if (!cli || (o.plugins.present(p.agent, p.name, p.marketplace) && !retry.has(keyOf(x)))) {
        pass(name, x)
        continue
      }
      mark(name, x)
      const tr: NonNullable<AgentTraits['plugins']> = AGENT_TRAITS[p.agent].plugins!
      const step = (argv: string[]) => exec(name, [cli, ...argv.slice(1)], user(), env.env, env.secrets, PKG_MS)
      let ok = true
      if (tr.add && p.source && !(await o.plugins.connected(p.agent)).some((m) => m.name === p.marketplace))
        ok = (await step([...tr.add, p.source])) === 0
      const target = !ok
        ? null
        : tr.dir
          ? await o.plugins
              .pluginDir(p.agent, p.marketplace, p.source, p.name)
              .then((x) => x.dir)
              .catch((e: Error) => (say(name, `${e.message}\n`), null))
          : x.name
      ok = !!target && (await step([...tr.install, target])) === 0
      await o.plugins.refresh(p.agent)
      mark(name, { ...x, state: ok && o.plugins.present(p.agent, p.name, p.marketplace) ? 'ok' : 'failed' })
    }
    // A binary that left the kit, unchanged since it wrote it: gone.
    for (const r of q.bins.all(name)) if (!(t.bin ?? []).some((b) => b.name === r.name)) dropBin(r)
  }
  function dropBin(r: Bin) {
    try {
      if (sha256(readFileSync(r.path)) === r.sha) rmSync(r.path, { force: true })
    } catch {}
    q.delBin.run(r.kit, r.name)
  }

  async function script(name: string, kit: Kit, force: boolean) {
    const f = kit.files.get('install.sh')
    if (!f) return
    const sha = sha256(f.data)
    const last = q.run.get(name)
    if (!force && last?.sha === sha) return // ran (or was cut, or failed) for this text: the human reruns it
    const dir = join(o.home, 'kits-applied', `${name}.d`)
    rmSync(dir, { recursive: true, force: true })
    for (const [p, x] of kit.files) {
      mkdirSync(dirname(join(dir, p)), { recursive: true })
      writeFileSync(join(dir, p), x.data, { mode: x.x ? 0o755 : 0o644 })
    }
    q.setRun.run(name, sha, 'running', null, Date.now())
    o.changed()
    const env = o.env(kit.manifest.secrets ?? [])
    const code = await exec(name, ['sh', 'install.sh'], dir, env.env, env.secrets, SCRIPT_MS)
    q.setRun.run(name, sha, code === 0 ? 'ok' : 'failed', code, Date.now())
    say(name, `install.sh exited ${code}\n`)
  }

  return {
    // Its tools, then its install.sh (force: again, kit.rerun). True: its tools are there and install.sh did not fail.
    run: async (name: string, kit: Kit, force = false) => {
      // What the last run left goes but an installed tool's time; the tools it failed are installed again (retry), and
      // they and the tools not there are queued below.
      const m = busy.get(name)
      const retry = new Set([...(m ?? [])].flatMap(([k, x]) => (x.state === 'failed' ? [k] : [])))
      m?.forEach((x, k) => x.state !== 'ok' && m.delete(k))
      // A run cut by an error: a tool it did not end failed, never queued or running for good.
      await install(name, kit, retry).catch((e: unknown) => {
        busy
          .get(name)
          ?.forEach((x) => (x.state === 'queued' || x.state === 'running') && mark(name, { ...x, state: 'failed' }))
        throw e
      })
      // install.sh after its tools only: one that is not there yet waits (the terminal's rerun runs it then). A plugin
      // whose agent's CLI is not here waits for nothing: no run of this host installs it.
      const ok = toolsOf(name, kit).every((x) => x.state === 'ok' || (!!x.agent && !o.plugins.cli(x.agent)))
      if (ok) await script(name, kit, force)
      else say(name, 'install.sh waits for its tools\n')
      o.changed()
      return ok && q.run.get(name)?.state !== 'failed'
    },
    // A drop's first step, before its turn in the queue: what the kit runs now stops.
    kill: (name: string) => live.get(name)?.forEach(kill),
    state: (name: string, kit: Kit): { tools: KitTool[]; script?: KitScript } => {
      // A run of another text is not this version's: none till this one runs.
      const f = kit.files.get('install.sh'),
        r = f ? q.run.get(name) : null
      return {
        tools: toolsOf(name, kit),
        ...(r && r.sha === sha256(f!.data) && { script: { state: r.state, code: r.code, at: r.at } }),
      }
    },
    log: (name: string) => logs.get(name) ?? '',
    drop(name: string) {
      for (const r of q.bins.all(name)) dropBin(r)
      o.raw.query('DELETE FROM kit_runs WHERE kit = ?').run(name)
      busy.delete(name)
      logs.delete(name)
      rmSync(join(o.home, 'kits-applied', `${name}.d`), { recursive: true, force: true })
    },
  }
}
export type KitRun = ReturnType<typeof createKitRun>
