import { spawn } from 'node:child_process'
import { openSync, readFileSync, statSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { join } from 'node:path'

import { lineBuffer, rpcLine } from '../lib/lines.ts'
import { duckdockHome, ensureHome } from './home.ts'
import { loginPath, PATH_STALE, userScope, withUserBin } from './proc.ts'

// Compiled binary: execPath is duckdock itself. From source: bun + src/main.ts (not Bun.main:
// a script importing this would respawn itself and fork-bomb). Linux adds " (deleted)" once an update replaces the binary.
export const self = () => {
  const exe = process.execPath.replace(/ \(deleted\)$/, '')
  return Bun.main.includes('$bunfs') ? [exe] : [exe, join(import.meta.dir, '../main.ts')]
}

const tryConnect = (path: string) =>
  new Promise<Socket | null>((res) => {
    const s = connect(path)
    s.once('connect', () => res(s))
    s.on('error', () => res(null)) // stays attached: later errors surface as "close"
  })

// Connects to hostd, starting it detached (own session, log file) when nothing listens.
export async function connectHostd(): Promise<Socket> {
  const home = duckdockHome()
  const path = join(home, 'hostd.sock')
  let s = await tryConnect(path)
  if (s) return s
  ensureHome(home)
  const logPath = join(home, 'hostd.log')
  const log = openSync(logPath, 'a', 0o600)
  const from = statSync(logPath).size
  // In a user scope (userScope): systemd's KillUserProcesses would end hostd and its tmux with the last ssh session.
  const [cmd, ...args] = userScope([...self(), 'hostd'])
  // Bun resolves executables (Bun.which, spawn without env) against the PATH a process started with, not later
  // changes to process.env, so hostd starts with the login shell's PATH rather than fixing its own.
  const env: Record<string, string | undefined> = { ...process.env }
  env.PATH = withUserBin(await loginPath(undefined, undefined, () => (env[PATH_STALE] = '1')))
  // Exit 0 before it listens: another hostd holds the lock, one that starts, or one that stops with its socket gone.
  let lost = false
  const start = () => {
    lost = false
    const p = spawn(cmd!, args, { detached: true, stdio: ['ignore', log, log], env })
    p.once('exit', (code) => (lost = code === 0)).unref()
  }
  start()
  for (let i = 0; i < 50; i++) {
    await Bun.sleep(100)
    if ((s = await tryConnect(path))) return s
    if (lost) start()
  }
  // What this start wrote: its error line (a throw's stack ends in "at …" lines), else its last line.
  const lines = readFileSync(logPath)
    .subarray(from)
    .toString()
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  const why = lines.findLast((l) => /error/i.test(l)) ?? lines.at(-1)
  throw new Error(`hostd did not start; see ${logPath}${why ? `: ${why.slice(0, 200)}` : ''}`)
}

// Local turned off (client/prefs.ts setHostOn): the hostd answering here, if any, stopped with host.shutdown's hold. One
// raw call: a client's connect would replace an outdated hostd first. False: none answered.
export async function shutdownHeld(): Promise<boolean> {
  const s = await tryConnect(join(duckdockHome(), 'hostd.sock'))
  if (!s) return false
  s.setEncoding('utf8')
  s.write(rpcLine({ id: 1, method: 'host.shutdown', params: { force: true, hold: true } }))
  const buf = lineBuffer()
  const m = await new Promise<{ error?: { message?: string } } | null>((res) => {
    s.on('data', (c: string) => {
      for (const l of buf.push(c)) {
        const x = JSON.parse(l)
        if (x?.id === 1) res(x) // a ping or a notification: not the reply
      }
    })
    s.on('close', () => res(null))
  })
  s.destroy()
  if (!m) throw new Error('local hostd closed the connection before it stopped')
  if (m.error) throw new Error(`local hostd did not stop: ${m.error.message}`)
  return true
}

// `duckdock hostd --bridge`: stdio <-> hostd socket, byte for byte.
export async function bridge() {
  const s = await connectHostd()
  process.stdin.pipe(s)
  process.stdin.on('end', () => s.end())
  process.stdout.on('error', () => process.exit(0)) // nobody reads any more
  // Read to its end, not to its close: that comes while a slow reader still owes the last bytes, and they are lost then.
  try {
    for await (const b of s)
      if (!process.stdout.write(b)) await new Promise<void>((r) => process.stdout.once('drain', r))
  } catch {} // cut: what came before it still goes
  process.stdout.write('', () => process.exit(0))
}
