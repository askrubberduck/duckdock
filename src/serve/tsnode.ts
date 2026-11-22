// The remote panel's own tailnet node: a tailscaled of its own (userspace networking, no root, beside the system
// Tailscale if any) with its state beside the prefs, named readRemote().name. Its address,
// https://<name>.<tailnet>.ts.net, is the one phones keep: when the panel moves (panel.ts) the node's state (its keys)
// moves with it, so the name, address and certificate stay. Signed in once by its user from the link it gives (no
// admin, no auth key); a tailnet with device approval on needs an admin's approval once. Its CLI is the same binary
// (built with ts_include_cli: TS_BE_CLI=1), so a machine needs nothing of Tailscale's installed.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { builds } from '../client/deploy.ts'
import { PREFS } from '../client/prefs.ts'

export const TAILSCALED = '1.104.5' // scripts/tailscaled.sh builds this
export const NODE_BIN = 'duckdock-tailscaled' // its name beside a host's panel binary
export const nodeDir = (dir = dirname(PREFS)) => join(dir, 'tsnode')
export const sock = () => join(nodeDir(), 'ts.sock')
const STATE = 'tailscaled.state'

// The binary for a platform: DUCKDOCK_TAILSCALED (tests), the one beside a host's panel, the build shipped for it (gz
// allowed only to upload elsewhere), else PATH's (brew's tailscale).
export function tailscaledFor(target = `${process.platform}-${process.arch}`, here = true) {
  if (here && process.env.DUCKDOCK_TAILSCALED) return process.env.DUCKDOCK_TAILSCALED
  return (
    [...(here ? builds(NODE_BIN, false) : []), ...builds(`tailscaled-${target}`, !here)].find(existsSync)
    ?? (here ? (Bun.which('tailscaled', { PATH: process.env.PATH ?? '' }) ?? undefined) : undefined)
  )
}
// The node's CLI over its socket; not running: fails with why. On macOS each local API call of a run also runs
// `lsof -c IPNExtension` (tailscale's safesocket_darwin.go readMacosSameUserProof, from client/local DoLocalRequest's
// auth token, which --socket does not skip): a run costs a walk of every process's files.
const cliArgv = (args: string[]) => {
  const bin = tailscaledFor()
  if (!bin) return "no tailscaled here for the panel's node"
  if (!existsSync(sock())) return "the panel's node is not running"
  return [bin, `--socket=${sock()}`, ...args]
}
const CLI = { stdout: 'pipe', stderr: 'pipe', timeout: 10_000 } as const
export function cli(...args: string[]): { ok: boolean; out: string } {
  const a = cliArgv(args)
  if (typeof a === 'string') return { ok: false, out: a }
  const r = Bun.spawnSync(a, { ...CLI, env: { ...process.env, TS_BE_CLI: '1' } })
  return { ok: r.exitCode === 0, out: `${r.stdout.toString()}${r.stderr.toString()}`.trim() }
}
// cli off the event loop: serve --remote's checks. Past its 10 s a SIGTERM, 2 s on a SIGKILL, and a second on it
// answers failed whatever the run does (a child holding its pipes): a hung CLI never holds the next check.
export async function cliAsync(...args: string[]): Promise<{ ok: boolean; out: string }> {
  const a = cliArgv(args)
  if (typeof a === 'string') return { ok: false, out: a }
  const p = Bun.spawn(a, { stdout: 'pipe', stderr: 'pipe', env: { ...process.env, TS_BE_CLI: '1' } })
  const late = Promise.withResolvers<{ ok: boolean; out: string }>()
  const timers = [
    setTimeout(() => p.kill(), cliLimits.ms),
    setTimeout(() => p.kill('SIGKILL'), cliLimits.ms + 2000),
    setTimeout(() => late.resolve({ ok: false, out: `no answer in ${cliLimits.ms / 1000} s` }), cliLimits.ms + 3000),
  ]
  try {
    return await Promise.race([
      Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]).then(
        ([out, err, code]) => ({
          ok: code === 0,
          out: `${out}${err}`.trim(),
        }),
      ),
      late.promise,
    ])
  } finally {
    timers.forEach(clearTimeout)
  }
}
export const cliLimits = { ms: 10_000 } // tests': shorter

// The daemon, started by serve --remote and stopped with it (its pid kept for setRemote's stop).
export function startNode(log: string) {
  const bin = tailscaledFor()
  if (!bin) throw new Error("no tailscaled here for the panel's node (bun run dist, or brew install tailscale)")
  if (cli('status', '--json').ok) return // one already answers: left by a panel that died
  mkdirSync(nodeDir(), { recursive: true, mode: 0o700 })
  rmSync(sock(), { force: true })
  const { TS_BE_CLI: _, ...env } = process.env
  const p = Bun.spawn(
    [bin, '--tun=userspace-networking', `--statedir=${nodeDir()}`, `--socket=${sock()}`, '--port=0'],
    { stdout: Bun.file(log), stderr: Bun.file(log), env },
  )
  writeFileSync(join(nodeDir(), 'pid'), String(p.pid))
  return p
}
export async function stopNode() {
  let pid = 0
  try {
    pid = Number(readFileSync(join(nodeDir(), 'pid'), 'utf8'))
  } catch {
    return
  }
  try {
    process.kill(pid, 'SIGTERM')
  } catch {
    return
  }
  for (let i = 0; i < 40; i++) {
    try {
      process.kill(pid, 0)
    } catch {
      break
    }
    await Bun.sleep(100)
  }
  rmSync(join(nodeDir(), 'pid'), { force: true })
}

// What the node says: its state (Running, NeedsLogin, NeedsMachineAuth, …), the sign-in link while it waits for one.
export const nodeState = () => stateOf(cli('status', '--json').out)
// The same, from a `status --json` already run.
export function stateOf(out: string): { state?: string; url?: string; out: string } {
  try {
    const st = JSON.parse(out)
    return { state: st?.BackendState, url: st?.AuthURL || undefined, out }
  } catch {
    return { out }
  }
}
// Its state file (the keys: who it is), base64, "" none; a stopped node's only (the daemon rewrites it).
export const exportNode = (dir?: string) => {
  try {
    return readFileSync(join(nodeDir(dir), STATE)).toString('base64')
  } catch {
    return ''
  }
}
export function importNode(b64: string, dir?: string) {
  rmSync(nodeDir(dir), { recursive: true, force: true }) // no other node's certs or caches
  if (!b64) return
  mkdirSync(nodeDir(dir), { recursive: true, mode: 0o700 })
  writeFileSync(join(nodeDir(dir), STATE), Buffer.from(b64, 'base64'), { mode: 0o600 })
}
// Gone from this machine once it runs elsewhere: never two daemons with one node's keys.
export const forgetNode = (dir?: string) => rmSync(nodeDir(dir), { recursive: true, force: true })
