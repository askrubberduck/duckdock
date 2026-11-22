// What a kit runs on this host once its files are placed (hostd/kits.ts): its [tools] (packages by name through the
// host's manager, npm's, binaries from a URL checked by sha256 into ~/.local/bin) and then its install.sh. A tool
// present (which cmd) is not installed again. install.sh runs once per sha256: kit_runs keeps it; a run cut by a
// stop is unknown at the next start, and only kit.rerun runs it again. Output goes through redactStream into a log
// of the last KIT_LOG bytes per kit.
// ponytail: a kit's run waits in its host's one queue; a long npm or apt keeps the next apply waiting meanwhile.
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
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import { MANAGERS, type Manager, npmArgv, pkgArgv } from '../install-argv.ts'
import { type Kit, sha256 } from '../kit.ts'
import { KIT_LOG, type KitScript, type KitTool } from '../protocol.ts'
import { redactStream } from './redact.ts'
import { table } from './schema.ts'

type Run = { kit: string; sha: string; state: KitScript['state']; code: number | null; at: number }
type Bin = { kit: string; name: string; path: string; sha: string; dl: string }
const BREW = ['/opt/homebrew/bin', '/usr/local/bin', '/home/linuxbrew/.linuxbrew/bin']

export function createKitRun(o: {
  home: string
  raw: Database
  // The env a run gets (the host env, its kit's secrets resolved) and what to redact from its output.
  env: (secrets: string[]) => { env: Record<string, string>; secrets: Record<string, string> }
  lines: (extra: Record<string, string>) => [string, string][]
  changed: () => void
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
  const busy = new Map<string, Map<string, KitTool>>() // by kit: a tool's state past its presence (running, failed…)
  const logs = new Map<string, string>()
  const say = (kit: string, s: string) => {
    const l = (logs.get(kit) ?? '') + s
    logs.set(kit, l.length > KIT_LOG ? l.slice(-KIT_LOG) : l)
  }

  const user = () => process.env.HOME || homedir()
  const bindir = () => join(user(), '.local', 'bin')
  const PATH = () => [bindir(), ...(process.env.PATH ?? '').split(':'), ...BREW].filter(Boolean).join(':')
  const has = (cmd: string) => !!Bun.which(cmd, { PATH: PATH() })
  const manager = (): Manager | null =>
    (process.platform === 'darwin' ? (['brew'] as const) : MANAGERS).find((m) => has(m)) ?? null
  const root = () => process.getuid?.() === 0

  // argv, its output to the kit's log; its exit code (null: it could not start).
  async function exec(kit: string, argv: string[], cwd: string, env: Record<string, string>, secrets = {}) {
    say(kit, `$ ${argv.join(' ')}\n`)
    const push = redactStream(
      () => o.lines(secrets),
      (s) => say(kit, s),
    )
    try {
      const p = Bun.spawn(argv, {
        cwd,
        env: { ...process.env, ...env, PATH: PATH() },
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      })
      const read = async (r: ReadableStream<Uint8Array>) => {
        const dec = new TextDecoder()
        for await (const c of r) push(dec.decode(c, { stream: true }))
      }
      await Promise.all([read(p.stdout), read(p.stderr)])
      const code = await p.exited
      push('', true)
      return code
    } catch (e) {
      push(`${(e as Error).message}\n`, true)
      return null
    }
  }

  const binPlatform = () => `${process.platform}-${process.arch}`
  // A binary's place, and whether it is the kit's as the kit wants it.
  function binState(kit: string, b: NonNullable<NonNullable<Kit['manifest']['tools']>['bin']>[number]) {
    const path = join(bindir(), b.name)
    const want = b.sha256[binPlatform()]
    const row = q.binAt.get(path)
    let disk = ''
    try {
      if (lstatSync(path).isFile()) disk = sha256(readFileSync(path))
      else disk = 'other'
    } catch {}
    if (disk && (!row || row.kit !== kit || row.sha !== disk)) return { path, want, state: 'conflict' as const }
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
        const p = Bun.spawnSync(['tar', '-xzOf', tmp, '--', b.path ?? b.name], { stderr: 'pipe' })
        if (p.exitCode !== 0) throw new Error(`${b.name}: ${b.path ?? b.name} is not in the archive`)
        data = new Uint8Array(p.stdout)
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
    renameSync(part, path)
    q.setBin.run(kit, b.name, path, sha256(data), want)
  }

  const tools = (kit: Kit) => kit.manifest.tools ?? {}
  // Each tool's state: running/failed/password as its last try left it, else what is on the host.
  function toolsOf(name: string, kit: Kit): KitTool[] {
    const t = tools(kit),
      mem = busy.get(name)
    const pick = (x: KitTool) => {
      const m = mem?.get(`${x.kind}:${x.name}`)
      return x.state === 'ok' || !m ? x : m
    }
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
    ].map(pick)
  }
  const mark = (name: string, x: KitTool) =>
    void (busy.get(name) ?? (busy.set(name, new Map()), busy.get(name)!)).set(`${x.kind}:${x.name}`, x)

  async function install(name: string, kit: Kit) {
    const t = tools(kit)
    const env = o.env(kit.manifest.secrets ?? [])
    for (const p of t.pkg ?? []) {
      if (has(p.cmd ?? p.name)) continue
      const x: KitTool = { kind: 'pkg', name: p.name, state: 'running' }
      mark(name, x)
      o.changed()
      const m = manager()
      if (!m) {
        say(name, `${p.name}: no package manager known here\n`)
        mark(name, { ...x, state: 'failed' })
        continue
      }
      if (m !== 'brew' && !root() && (await exec(name, ['sudo', '-n', 'true'], user(), env.env)) !== 0) {
        mark(name, { ...x, state: 'password', argv: pkgArgv(m, p.name, { root: false, hidden: false }).at(-1)! })
        continue
      }
      let ok = true
      for (const argv of pkgArgv(m, p.name, { root: root(), hidden: true }))
        if ((await exec(name, argv, user(), env.env)) !== 0) ok = false
      mark(name, { ...x, state: ok && has(p.cmd ?? p.name) ? 'ok' : 'failed' })
    }
    for (const p of t.npm ?? []) {
      if (has(p.cmd ?? p.name)) continue
      const x: KitTool = { kind: 'npm', name: p.name, state: 'running' }
      mark(name, x)
      o.changed()
      const code = has('npm') ? await exec(name, npmArgv(p.name), user(), env.env) : (say(name, 'no npm here\n'), 1)
      mark(name, { ...x, state: code === 0 && has(p.cmd ?? p.name) ? 'ok' : 'failed' })
    }
    for (const b of t.bin ?? []) {
      const s = binState(name, b).state
      if (s !== 'missing') continue
      mark(name, { kind: 'bin', name: b.name, state: 'running' })
      o.changed()
      await getBin(name, b).then(
        () => mark(name, { kind: 'bin', name: b.name, state: 'ok' }),
        (e: Error) => (say(name, `${e.message}\n`), mark(name, { kind: 'bin', name: b.name, state: 'failed' })),
      )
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
    const code = await exec(name, ['sh', 'install.sh'], dir, env.env, env.secrets)
    q.setRun.run(name, sha, code === 0 ? 'ok' : 'failed', code, Date.now())
    say(name, `install.sh exited ${code}\n`)
  }

  return {
    // Its tools, then its install.sh (force: again, kit.rerun).
    run: async (name: string, kit: Kit, force = false) => {
      busy.delete(name)
      await install(name, kit)
      await script(name, kit, force)
      o.changed()
    },
    state: (name: string, kit: Kit): { tools: KitTool[]; script?: KitScript } => {
      const r = kit.files.has('install.sh') ? q.run.get(name) : null
      return {
        tools: toolsOf(name, kit),
        ...(r && { script: { state: r.state, code: r.code, at: r.at } }),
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
