import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import type { Subprocess } from 'bun'

import { exitOf } from '../hostd/proc.ts'

// What the client holds outside its hosts' connections (logins, browsers through a host, keepers, forwards): one
// registry that a client exiting ends, and the small helpers they share.
export function freePort() {
  const s = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } })
  const port = s.port
  s.stop(true)
  return port
}

export const alive = (pid: number) => {
  try {
    return process.kill(pid, 0)
  } catch (e) {
    return (e as { code?: string }).code === 'EPERM'
  }
}
export const commandOf = (pid: number) =>
  Bun.spawnSync(['ps', '-ww', '-o', 'command=', '-p', String(pid)])
    .stdout.toString()
    .trimEnd()

// Logins in progress, for a client exiting mid-login: its browser and profile must not outlive it. A login is
// registered before anything is spawned; once endLogins is called none can start (the caller is exiting), and it
// loops until none is left.
export const logins = new Set<{ close(): Promise<void>; kill?: () => void }>()
let over = false
export const ending = () => over
export async function endLogins() {
  over = true
  while (logins.size) await Promise.all([...logins].map((r) => (r.kill?.(), r.close())))
}
export const resetLoginsForTests = () => void (over = false)

// The client's side of a login, one line per event, for a login that doesn't open its page (the host keeps its own
// in ~/.duckdock/login.log): ~/.config/duckdock/login.log, private, its last 200 lines kept. serve and the TUI pass it.
export function loginLog(line: string) {
  const f = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'duckdock', 'login.log')
  try {
    mkdirSync(dirname(f), { recursive: true, mode: 0o700 }) // the mode applies to dirs it makes
    const old = existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).slice(-199) : []
    writeFileSync(f, [...old, `${new Date().toISOString()} ${line}`, ''].join('\n'), { mode: 0o600 })
    chmodSync(f, 0o600) // a file from before keeps its mode on write
  } catch {}
}
// A URL as logged: scheme, host and path; of the query only redirect_uri's origin (it tells the localhost callback
// from the manual-code page). No user info, other parameters or fragment.
export function logUrl(u: string) {
  try {
    const x = new URL(u)
    let r = ''
    try {
      r = ` redirect=${new URL(x.searchParams.get('redirect_uri') ?? '').origin}`
    } catch {}
    return `${x.protocol}//${x.host}${x.pathname}${r}`
  } catch {
    return '(not a URL)'
  }
}

export const connects = (port: number) =>
  Bun.connect({ hostname: '127.0.0.1', port, socket: { data() {} } }).then(
    (s) => (s.end(), true),
    () => false,
  )

// A process's stderr read to its end, its last line kept for an error: Bun would hold all a long-lived ssh writes.
export async function lastLine(s: ReadableStream<Uint8Array>) {
  let last = '',
    rest = ''
  const d = new TextDecoder()
  for await (const c of s) {
    const lines = (rest + d.decode(c, { stream: true })).split('\n')
    rest = lines.pop()!
    last = lines.findLast((l) => l.trim()) ?? last
  }
  return (rest.trim() || last).trim()
}

// A process stopped: TERM, then KILL if it is still there in 3 s.
export const stop = (p: Subprocess) => (
  p.kill(),
  Promise.race([exitOf(p), Bun.sleep(3000).then(() => (p.kill('SIGKILL'), exitOf(p)))])
)
