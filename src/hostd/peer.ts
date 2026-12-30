// Whether a hostd.sock client is a process this hostd started (an agent, its shell, a script) or runs in a terminal
// that an agent had, by the peer's pid and its parents. ponytail: a same-user process that detaches (setsid + double fork, launchd, cron, ssh localhost)
// is no longer under us and passes; only a separate user or an OS sandbox for agents closes that.
import { dlopen, FFIType, ptr } from 'bun:ffi'
import { readFileSync } from 'node:fs'

import { noTerms, tmuxPanes } from '../lib/tmux.ts'

const linux = process.platform === 'linux'
const libc = (() => {
  try {
    return dlopen(linux ? 'libc.so.6' : 'libc.dylib', {
      getsockopt: { args: [FFIType.i32, FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    }).symbols
  } catch {
    console.warn("duckdock hostd: no libc to ask a client's pid; every client gets only an agent's methods")
    return null
  }
})()

// SO_PEERCRED (struct ucred, pid first) on Linux, LOCAL_PEERPID on macOS.
function peerPid(fd: number) {
  const buf = new Int32Array(3),
    len = new Uint32Array([linux ? 12 : 4])
  return libc!.getsockopt(fd, linux ? 1 : 0, linux ? 17 : 2, ptr(buf), ptr(len)) === 0 && buf[0]! > 0 ? buf[0]! : null
}

function parents(): (pid: number) => number {
  if (linux)
    return (pid) => {
      const [, up, group] = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1)!.split(' ')
      // Linux shows one that ends just now with parent 0, as it does the top of a container, but with no group.
      if (group === '-1') throw new Error(`no process ${pid}`)
      return Number(up)
    }
  const map = new Map<number, number>()
  for (const l of Bun.spawnSync(['ps', '-A', '-o', 'pid=,ppid=']).stdout.toString().split('\n')) {
    const [a, b] = l.trim().split(/\s+/).map(Number)
    if (a) map.set(a, b!)
  }
  return (pid) => {
    const up = map.get(pid)
    if (up === undefined) throw new Error(`no process ${pid}`) // gone before ps ran: unknown, not trusted
    return up
  }
}

// A terminal is tmux's process, not ours: what an agent typed in one (server/term.ts) would pass as the human's.
export function inAgentTerm(pids: number[]) {
  if (!Bun.which('tmux')) return false
  const r = Bun.spawnSync(tmuxPanes, { timeout: 2000, env: process.env })
  if (r.exitCode !== 0) return !noTerms(r.exitCode, r.stderr.toString())
  const theirs = r.stdout
    .toString()
    .split('\n')
    .filter((l) => l.endsWith(' 1'))
  return theirs.some((l) => pids.includes(Number.parseInt(l)))
}

// Unknown (no libc to ask, the peer or a parent gone mid-walk) counts as ours: refused rather than trusted.
export function startedByUs(fd: number): boolean {
  if (!libc) return true
  const pid = peerPid(fd)
  if (pid === null) return true
  if (pid === process.pid) return false // in-process: tests
  try {
    const up = parents(),
      chain = [pid]
    for (let p = up(pid); p > 0; p = up(p)) if (p === process.pid || chain.push(p) > 4096) return true // a chain that long: refused
    return inAgentTerm(chain)
  } catch {
    return true
  }
}
