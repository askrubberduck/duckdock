// What a kit runs on this host once its files are placed (hostd/kits.ts): its [tools] (packages by name through the
// host's manager, npm's, binaries from a URL checked by sha256 into ~/.local/bin), its [[plugins]] through their
// agents' CLIs (hostd/marketplaces.ts says which are there), and then its install.sh, which waits for the packages and
// the binaries alone; then the plugins whose agent's CLI install.sh brought. A tool present (which cmd) is not installed
// again. install.sh runs once per sha256: kit_runs keeps it; a run cut by a
// stop is unknown at the next start, and only kit.rerun runs it again. Output goes through redactStream into a log
// of the last KIT_LOG bytes per kit. A run is an op of the host's one queue (hostd/host-ops.ts): it waits behind an
// install, and a long npm or apt keeps the next apply waiting meanwhile.
// Installs and install.sh run in a pty (host-ops.ts exec): one that waits for an answer is asks (KitAsk) till new
// output, and kit.answer writes the human's line to it. install.sh says the setup item it runs now (KitScript.step) by
// a line of its own output, `echo "@@duckdock step <id>"`, and the one that failed by `@@duckdock failed <id>` after
// what that printed: such lines set step and why, and stay out of the log.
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
import { type Kit, scriptSteps, sha256 } from '../kit.ts'
import {
  type AgentKind,
  HostError,
  KIT_BUSY,
  KIT_LOG,
  type KitAsk,
  type KitScript,
  type KitTool,
  logTail,
  type Params,
} from '../protocol.ts'
import { binDir, exec as run, runPath, sys } from './host-ops.ts'
import type { Marketplaces } from './marketplaces.ts'
import { killGroup, userHome } from './proc.ts'
import { table } from './schema.ts'

type Run = {
  kit: string
  sha: string
  state: KitScript['state']
  code: number | null
  at: number
  ms: number | null // null: it runs, was cut, or an earlier build ran it
  why: string | null
}
type Bin = { kit: string; name: string; path: string; sha: string; dl: string }
const PKG_MS = 15 * 60_000 // a package's install at most
const SCRIPT_MS = 30 * 60_000 // install.sh at most
// A tool's key in a run's states: a plugin's by its agent too (claude's and codex's askrubberduck@askrubberduck).
const keyOf = (x: Pick<KitTool, 'kind' | 'name' | 'agent'>) =>
  x.agent ? `${x.kind}:${x.agent}:${x.name}` : `${x.kind}:${x.name}`
// install.sh's step and failed lines (the module's head), at a line's start in its output.
const MARK = /^@@duckdock (step|failed) ([a-z0-9-]+)\r?(?:\n|$)/gm

// A tool's state, the first rule that matches. host: what is on the host (ok, missing, conflict); run: what this hostd's
// runs keep of it (none: no run touched it).
//   1. a run holds it (queued, running, asks): the run's. An installer can put the command there before it ends.
//   2. the last run failed it: failed, till a new run clears it. A command there does not undo a failed install
//      (npm's bin, then its postinstall failed).
//   3. on the host: ok, with the last run's install time if a run installed it.
//   4. the last run wants an admin's password for it: that, till it is on the host (the human installs it in a terminal).
//   5. else what is on the host: missing, conflict.
export function toolLook(host: KitTool, run: KitTool | undefined): KitTool {
  if (run && KIT_BUSY.has(run.state)) return run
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
  redact: (s: string) => string // a stored text on its way out, by today's secrets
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
      at INTEGER NOT NULL,
      ms INTEGER,
      why TEXT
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
    setRun: o.raw.query(
      'INSERT OR REPLACE INTO kit_runs (kit, sha, state, code, at, ms, why) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ),
    bins: o.raw.query<Bin, [string]>('SELECT * FROM kit_bins WHERE kit = ?'),
    binAt: o.raw.query<Bin, [string]>('SELECT * FROM kit_bins WHERE path = ?'),
    setBin: o.raw.query('INSERT OR REPLACE INTO kit_bins (kit, name, path, sha, dl) VALUES (?, ?, ?, ?, ?)'),
    delBin: o.raw.query('DELETE FROM kit_bins WHERE kit = ? AND name = ?'),
  }
  const busy = new Map<string, Map<string, KitTool>>() // by kit: a tool's state past its presence (queued, failed…)
  const logs = new Map<string, string>()
  const said = new Map<string, number>() // by kit: the chars its log took in all, cut ones too
  const say = (kit: string, s: string) => {
    const l = (logs.get(kit) ?? '') + s
    logs.set(kit, l.length > KIT_LOG ? l.slice(-KIT_LOG) : l)
    said.set(kit, (said.get(kit) ?? 0) + s.length)
  }
  // The last line of the kit's log since from (a said count), the command lines left out: a failure's cause.
  const lastLine = (kit: string, from: number) => {
    const l = logs.get(kit) ?? ''
    return lastOf(l.slice(Math.max(0, l.length - ((said.get(kit) ?? 0) - from))))
  }
  const lastOf = (s: string) =>
    s
      .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
      .split(/\r?\n|\r/)
      .map((x) => x.trim())
      .filter((x) => x && !x.startsWith('$ '))
      .at(-1)
  const cut = (s: string) => s.slice(0, 200)
  // A failed command's cause: its exit code and its last line (from: the log's said count at its start).
  const causeOf = (kit: string, code: number | null, from: number) =>
    [code !== null && `exit ${code}`, lastLine(kit, from)].filter(Boolean).join(': ') || 'stopped'

  const has = (cmd: string) => !!Bun.which(cmd, { PATH: runPath() })
  const manager = (): Manager | null =>
    (process.platform === 'darwin' ? (['brew'] as const) : MANAGERS).find((m) => sys(m)) ?? null
  const live = new Map<string, Set<number>>() // by kit: its runs' process groups, for a drop to stop
  // The kits whose drop waits for its turn (kill, dropEnd): their runs start nothing more.
  const dropping = new Set<string>()
  const alive = (kit: string) => {
    if (dropping.has(kit)) throw new Error('it is being dropped')
  }
  const root = () => process.getuid?.() === 0
  // by kit: its run that asks now (tool: its kind:name, none: install.sh's), and the way to its pty
  const asking = new Map<string, { tool?: string; at: number; write: (s: string) => void }>()
  const scripts = new Map<string, Pick<KitScript, 'step' | 'n' | 'of' | 'ask'>>() // by kit: its install.sh's run now

  // argv to the kit's log, its process group the kit's (a drop kills it). Its exit code (null: not started, or killed).
  // ask: it runs in a pty, and its question goes there (tool: whose, for kit.answer; password: sudo asked for one).
  // out: its log's text first.
  const exec = (
    kit: string,
    argv: string[],
    cwd: string,
    env: Record<string, string>,
    secrets: Record<string, string>,
    ms: number,
    ask?: { tool?: string; to: (a: KitAsk | null) => void; password?: () => void; out?: (s: string) => string },
  ) => {
    alive(kit)
    return run(argv, {
      cwd,
      env,
      ms,
      say: (s) => say(kit, ask?.out ? ask.out(s) : s),
      lines: () => o.lines(secrets),
      group: live.get(kit) ?? (live.set(kit, new Set()), live.get(kit)!),
      ...(ask && {
        pty: {
          ask: (a, write) => {
            if (a && write) asking.set(kit, { ...(ask.tool && { tool: ask.tool }), at: a.at, write })
            else asking.delete(kit)
            ask.to(a)
          },
          ...(ask.password && { password: ask.password }),
        },
      }),
    })
  }
  // A tool's run in a pty: asks while it waits (argv: its run in a terminal there), running again on its output. pw:
  // sudo asked for a password; its end is password then (end). code, from: its last failed command's exit code and
  // the log's said count at that command's start (ran).
  const askOf = (name: string, x: KitTool, argv: string[]) => {
    const a = {
      tool: `${x.kind}:${x.name}`,
      argv,
      pw: false,
      from: said.get(name) ?? 0,
      code: 0 as number | null,
      to: (q: KitAsk | null) => mark(name, q ? { ...x, state: 'asks', ask: q, argv: a.argv } : x),
      password: () => void (a.pw = true),
    }
    return a
  }
  // A command of the tool's run: a failed one keeps its exit code and where its output starts (a later one runs on).
  const ran = async (name: string, a: ReturnType<typeof askOf>, go: () => Promise<number | null>) => {
    const from = said.get(name) ?? 0,
      code = await go()
    if (code !== 0) ((a.code = code), (a.from = from))
    return code
  }
  // A failed end's why: the failed command's exit code and its last line; all exited 0, the tool is still not there.
  const end = (name: string, x: KitTool, a: ReturnType<typeof askOf>, ok: boolean) => {
    if (a.pw) return mark(name, { ...x, state: 'password', argv: a.argv })
    if (ok) return mark(name, { ...x, state: 'ok' })
    const why =
      a.code === 0 ? 'the install ended with no error, and the tool is still not there' : causeOf(name, a.code, a.from)
    mark(name, { ...x, state: 'failed', why: cut(why) })
  }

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
  // A tool's new state: running takes its start (at; one that asked keeps it), an end its time (ms). Each but queued
  // goes to the clients at once: an end shows before the next tool starts.
  const mark = (name: string, x: KitTool) => {
    const m = busy.get(name) ?? (busy.set(name, new Map()), busy.get(name)!)
    const key = keyOf(x),
      was = m.get(key),
      at = was?.at,
      now = Date.now()
    const on = (s?: KitTool['state']) => s === 'running' || s === 'asks'
    m.set(
      key,
      on(x.state)
        ? { ...x, at: on(was?.state) ? at : now }
        : x.state === 'queued' || !at
          ? x
          : { ...x, at, ms: now - at },
    )
    if (x.state !== 'queued') o.changed()
  }

  // A queued tool its turn passes by (there by now, or a file not the kit's in its place): what the host has shows.
  const pass = (name: string, x: Pick<KitTool, 'kind' | 'name' | 'agent'>) => {
    const m = busy.get(name)
    if (m?.get(keyOf(x))?.state === 'queued') (m.delete(keyOf(x)), o.changed())
  }

  // Each tool not there waits for its turn, shown at once.
  function enqueue(name: string, all: KitTool[], retry: ReadonlySet<string>) {
    const wait = all.filter(
      (x) => (x.state === 'missing' || retry.has(keyOf(x))) && !(x.agent && !o.plugins.cli(x.agent)),
    )
    for (const x of wait)
      mark(name, { kind: x.kind, name: x.name, ...(x.agent && { agent: x.agent }), state: 'queued' })
    if (wait.length) o.changed()
  }

  // retry: the tools the last run failed (by kind:name), installed again even with a command there
  async function install(name: string, kit: Kit, retry: ReadonlySet<string>) {
    const t = tools(kit)
    const env = o.env(kit.manifest.secrets ?? [])
    for (const a of new Set(plugins(kit).map((p) => p.agent))) await o.plugins.refresh(a)
    enqueue(name, toolsOf(name, kit), retry)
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
        mark(name, { ...x, state: 'failed', why: 'no package manager known here' })
        continue
      }
      if (m !== 'brew' && !root() && !sys('sudo')) {
        say(name, `${p.name}: installing it needs root, and there is no sudo here\n`)
        mark(name, { ...x, state: 'failed', why: 'installing it needs root, and there is no sudo here' })
        continue
      }
      if (
        m !== 'brew'
        && !root()
        && (await exec(name, ['sudo', '-n', 'true'], userHome(), env.env, env.secrets, PKG_MS)) !== 0
      ) {
        mark(name, { ...x, state: 'password', argv: pkgTermArgv(m, p.name) })
        continue
      }
      let ok = true
      const a = askOf(name, x, pkgTermArgv(m, p.name))
      for (const argv of pkgArgv(m, p.name, { root: root(), hidden: true }))
        if (!a.pw && (await ran(name, a, () => exec(name, argv, userHome(), env.env, env.secrets, PKG_MS, a))) !== 0)
          ok = false
      end(name, x, a, ok && has(p.cmd ?? p.name))
    }
    for (const p of t.npm ?? []) {
      if (has(p.cmd ?? p.name) && !retry.has(`npm:${p.name}`)) {
        pass(name, { kind: 'npm', name: p.name })
        continue
      }
      const x: KitTool = { kind: 'npm', name: p.name, state: 'running' }
      mark(name, x)
      const npm = sys('npm') // by its path: the argv's sh finds ~/.local/bin first
      const a = askOf(name, x, npmArgv(p.name, npm ?? undefined))
      const code = npm
        ? await ran(name, a, () => exec(name, a.argv, userHome(), env.env, env.secrets, PKG_MS, a))
        : (say(name, 'no npm here\n'), (a.code = null), 1)
      end(name, x, a, code === 0 && has(p.cmd ?? p.name))
    }
    for (const b of t.bin ?? []) {
      alive(name)
      const s = binState(name, b).state
      if (s !== 'missing') {
        pass(name, { kind: 'bin', name: b.name })
        continue
      }
      mark(name, { kind: 'bin', name: b.name, state: 'running' })
      await getBin(name, b).then(
        () => mark(name, { kind: 'bin', name: b.name, state: 'ok' }),
        (e: Error) => (
          say(name, `${e.message}\n`),
          mark(name, { kind: 'bin', name: b.name, state: 'failed', why: cut(e.message) })
        ),
      )
    }
    await installPlugins(name, kit, plugins(kit), retry)
    // A binary that left the kit, unchanged since it wrote it: gone.
    for (const r of q.bins.all(name)) if (!(t.bin ?? []).some((b) => b.name === r.name)) dropBin(r)
  }
  // A plugin through its agent's CLI: its marketplace added first when the CLI lacks it and the kit names a source,
  // then plugin@marketplace (agy: the plugin's folder, from the marketplace's copy) installed.
  async function installPlugins(name: string, kit: Kit, list: ReturnType<typeof plugins>, retry: ReadonlySet<string>) {
    const env = o.env(kit.manifest.secrets ?? [])
    for (const p of list) {
      alive(name)
      const x: KitTool = { kind: 'plugin', name: idOf(p), agent: p.agent, state: 'running' },
        cli = o.plugins.cli(p.agent)
      if (cli) await o.plugins.listed(p.agent)
      if (!cli || (o.plugins.present(p.agent, p.name, p.marketplace) && !retry.has(keyOf(x)))) {
        pass(name, x)
        continue
      }
      mark(name, x)
      const tr: NonNullable<AgentTraits['plugins']> = AGENT_TRAITS[p.agent].plugins!
      const a = askOf(name, x, [cli])
      const step = (argv: string[]) => (
        (a.argv = [cli, ...argv.slice(1)]),
        ran(name, a, () => exec(name, a.argv, userHome(), env.env, env.secrets, PKG_MS, a))
      )
      let ok = true
      if (tr.add && p.source && !(await o.plugins.connected(p.agent)).some((m) => m.name === p.marketplace))
        ok = (await step([...tr.add, p.source])) === 0
      const target = !ok
        ? null
        : tr.dir
          ? await o.plugins
              .pluginDir(p.agent, p.marketplace, p.source, p.name)
              .then((x) => x.dir)
              .catch((e: Error) => (say(name, `${e.message}\n`), (a.code = null), null))
          : x.name
      ok = !!target && !a.pw && (await step([...tr.install, target])) === 0
      await o.plugins.refresh(p.agent)
      end(name, x, a, ok && o.plugins.present(p.agent, p.name, p.marketplace))
    }
  }
  // After install.sh: the plugins the first pass left for want of their agent's CLI, where it is there now.
  async function latePlugins(name: string, kit: Kit, left: ReturnType<typeof plugins>, retry: ReadonlySet<string>) {
    alive(name)
    const now = left.filter((p) => o.plugins.cli(p.agent))
    for (const a of new Set(now.map((p) => p.agent))) await o.plugins.refresh(a)
    const keys = new Set(now.map((p) => keyOf({ kind: 'plugin', name: idOf(p), agent: p.agent })))
    enqueue(
      name,
      toolsOf(name, kit).filter((x) => keys.has(keyOf(x))),
      retry,
    )
    await installPlugins(name, kit, now, retry)
  }
  function dropBin(r: Bin) {
    try {
      if (sha256(readFileSync(r.path)) === r.sha) rmSync(r.path, { force: true })
    } catch {}
    q.delBin.run(r.kit, r.name)
  }

  // True: install.sh ran now. mended: an npm tool it may need came in this run, so one that failed runs again.
  async function script(name: string, kit: Kit, force: boolean, mended: boolean): Promise<boolean> {
    alive(name)
    const f = kit.files.get('install.sh')
    if (!f) return false
    const sha = sha256(f.data)
    const last = q.run.get(name)
    // ran (or was cut, or failed) for this text: the human reruns it
    if (!force && last?.sha === sha && !(mended && last.state === 'failed')) return false
    const dir = join(o.home, 'kits-applied', `${name}.d`)
    rmSync(dir, { recursive: true, force: true })
    for (const [p, x] of kit.files) {
      mkdirSync(dirname(join(dir, p)), { recursive: true })
      writeFileSync(join(dir, p), x.data, { mode: x.x ? 0o755 : 0o644 })
    }
    const at = Date.now(),
      from = said.get(name) ?? 0
    q.setRun.run(name, sha, 'running', null, at, null, null)
    o.changed()
    const env = o.env(kit.manifest.secrets ?? [])
    const now: Pick<KitScript, 'step' | 'n' | 'of' | 'ask'> = {}
    scripts.set(name, now)
    // ponytail: a step line split across two of redactStream's chunks stays in the log; echo writes it whole
    let text = '' // the step's output, its end
    const failed = new Map<string, string | undefined>() // by item: the line before its failed mark
    const out = (s: string) => {
      let at = 0
      const kept = s.replace(MARK, (m: string, what: string, id: string, i: number) => {
        text = (text + s.slice(at, i)).slice(-4096)
        at = i + m.length
        if (what === 'step') ((text = ''), begin(id), o.changed())
        else if (!failed.has(id)) failed.set(id, lastOf(text))
        return ''
      })
      text = (text + s.slice(at)).slice(-4096)
      return kept
    }
    const steps = scriptSteps(new TextDecoder().decode(f.data)),
      begun = new Set<string>()
    const begin = (id: string) => {
      now.step = id
      if (steps.has(id)) begun.add(id)
      if (begun.size) Object.assign(now, { n: begun.size, of: steps.size })
    }
    const code = await exec(name, ['sh', 'install.sh'], dir, env.env, env.secrets, SCRIPT_MS, {
      to: (a) => {
        if (a) now.ask = { ...a, text: a.text.replace(MARK, '').trim() }
        else delete now.ask
        o.changed()
      },
      out,
    }).finally(() => scripts.delete(name))
    // A script that setupKit made goes on after a failure and ends with the failed items: them first, then each cause.
    const causes = (code: number | null) => {
      if (!failed.size || !lastLine(name, from)?.startsWith('duckdock: failed: ')) return null
      const each = [...failed].flatMap(([id, l]) => (l ? [`${id}: ${l}`] : []))
      return `exit ${code}: ${(failed.size > 1 || !each.length ? [[...failed.keys()].join(', '), ...each] : each).join(' · ')}`
    }
    const end = Date.now(),
      why = code === 0 ? null : cut(causes(code) ?? causeOf(name, code, from))
    q.setRun.run(name, sha, code === 0 ? 'ok' : 'failed', code, end, end - at, why)
    o.changed()
    say(name, `install.sh exited ${code}\n`)
    return true
  }

  return {
    // Its tools, then its install.sh (force: again, kit.rerun), then the plugins of the agents it brought. True: its
    // tools are there, npm's and the plugins too, and install.sh did not fail.
    run: async (name: string, kit: Kit, force = false) => {
      alive(name)
      const npms = () => toolsOf(name, kit).filter((x) => x.kind === 'npm')
      const lacked = new Set(npms().flatMap((x) => (x.state === 'ok' ? [] : [x.name])))
      // What the last run left goes but an installed tool's time; the tools it failed are installed again (retry), and
      // they and the tools not there are queued below.
      const m = busy.get(name)
      const retry = new Set([...(m ?? [])].flatMap(([k, x]) => (x.state === 'failed' ? [k] : [])))
      m?.forEach((x, k) => x.state !== 'ok' && m.delete(k))
      // A run cut by an error, in either pass: a tool it did not end failed, never queued or running for good.
      const cutBy = (e: unknown) => {
        busy
          .get(name)
          ?.forEach(
            (x) =>
              KIT_BUSY.has(x.state)
              && mark(name, { ...x, state: 'failed', why: cut(String((e as Error)?.message ?? e)) }),
          )
        throw e
      }
      await install(name, kit, retry).catch(cutBy)
      // install.sh after its packages and binaries only: one that is not there yet holds it (the terminal's rerun runs
      // it then). An npm tool or a plugin holds nothing. install.sh can bring the plugin's agent (latePlugins); an
      // npm tool that failed needs a rerun.
      const wants = toolsOf(name, kit).filter((x) => (x.kind === 'pkg' || x.kind === 'bin') && x.state !== 'ok')
      const left = plugins(kit).filter((p) => !o.plugins.cli(p.agent))
      if (wants.length) say(name, `install.sh waits for ${wants.map((x) => x.name).join(', ')}\n`)
      else if (
        await script(
          name,
          kit,
          force,
          npms().some((x) => x.state === 'ok' && lacked.has(x.name)),
        )
      )
        await latePlugins(name, kit, left, retry).catch(cutBy)
      o.changed()
      // A plugin whose agent's CLI is not here fails no run: no run of this host installs it.
      const ok = toolsOf(name, kit).every((x) => x.state === 'ok' || (!!x.agent && !o.plugins.cli(x.agent)))
      return ok && q.run.get(name)?.state !== 'failed'
    },
    // A drop's first step, before its turn in the queue: what the kit runs now stops, and nothing of it starts till
    // dropEnd, the drop's end, done or failed. A run queued before the drop does nothing.
    kill: (name: string) => {
      dropping.add(name)
      live.get(name)?.forEach((pid) => killGroup(pid, 'SIGKILL'))
    },
    dropEnd: (name: string) => void dropping.delete(name),
    state: (name: string, kit: Kit): { tools: KitTool[]; script?: KitScript } => {
      // A run of another text is not this version's: none till this one runs.
      const f = kit.files.get('install.sh'),
        r = f ? q.run.get(name) : null
      return {
        tools: toolsOf(name, kit),
        ...(r
          && r.sha === sha256(f!.data) && {
            script: ((now) => ({
              state: r.state === 'running' && now?.ask ? 'asks' : r.state,
              code: r.code,
              at: r.at,
              ...(r.ms !== null && { ms: r.ms }),
              ...(r.why !== null && { why: o.redact(r.why) }),
              ...(r.state === 'running' && now),
            }))(scripts.get(name)),
          }),
      }
    },
    // kit.answer: the human's line to the kit's run that asks (protocol.ts).
    answer: (p: Params<'kit.answer'>) => {
      const a = asking.get(p.name)
      if (!a || a.tool !== p.tool || a.at !== p.at)
        throw new HostError('stale', `nothing of ${p.name} asks now; look again`)
      asking.delete(p.name)
      a.write(`${p.text}\n`)
      return {}
    },
    log: (name: string, tail?: number) => logTail(logs.get(name) ?? '', tail),
    drop(name: string) {
      for (const r of q.bins.all(name)) dropBin(r)
      o.raw.query('DELETE FROM kit_runs WHERE kit = ?').run(name)
      busy.delete(name)
      logs.delete(name)
      said.delete(name)
      rmSync(join(o.home, 'kits-applied', `${name}.d`), { recursive: true, force: true })
    },
  }
}
export type KitRun = ReturnType<typeof createKitRun>
