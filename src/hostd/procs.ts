// The processes of this host: read, summed into trees, and matched to the chats that started them.
import { dlopen, FFIType } from 'bun:ffi'
import { readdir, readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'

import { tmuxVerb } from '../lib/tmux.ts'
import { runFile } from '../node/proc.ts'
import type { HostProc } from '../protocol.ts'

export type ProcRow = { pid: number; ppid: number; name: string; cpu: number; rss: number }

// ponytail: CLK_TCK 100 and 4 KiB pages assumed; read getconf if a host differs.
const TICK = 100,
  PAGE = 4096
// Linux: the cpu ticks each pid had at the last sample, and when.
let prev = { at: 0, ticks: new Map<number, number>() }

async function linux(): Promise<ProcRow[]> {
  const at = performance.now(),
    ticks = new Map<number, number>()
  // async reads: the whole system's pids, a sync read each would stall hostd's event loop
  const rows = (
    await Promise.all(
      (await readdir('/proc')).map(async (d) => {
        if (!/^\d+$/.test(d)) return []
        const s = await readFile(`/proc/${d}/stat`, 'utf8').catch(() => null)
        if (!s) return []
        const end = s.lastIndexOf(') '),
          f = s.slice(end + 2).split(' '), // the fields after the command, from the state on
          pid = Number(d)
        ticks.set(pid, Number(f[11]) + Number(f[12])) // utime + stime
        return [{ pid, ppid: Number(f[1]), name: s.slice(s.indexOf('(') + 1, end), cpu: 0, rss: Number(f[21]) * PAGE }]
      }),
    )
  ).flat()
  const s = (at - prev.at) / 1000
  // a reused pid can have fewer ticks than the one before it
  for (const r of rows) r.cpu = Math.max(0, ((ticks.get(r.pid)! - (prev.ticks.get(r.pid) ?? 0)) / TICK / s) * 100)
  prev = { at, ticks }
  return rows
}

// macOS: ps's %cpu is the kernel's recent average, rss in KiB; comm is the full path, the last column.
async function darwin(): Promise<ProcRow[]> {
  // LC_ALL=C: a locale's decimal comma would break the %cpu column
  const r = await runFile(['ps', '-A', '-o', 'pid=,ppid=,rss=,%cpu=,comm='], {
    env: { LC_ALL: 'C' },
    timeoutMs: 10_000,
  })
  if (r.code !== 0) throw new Error(`ps failed: ${r.stderr.trim()}`)
  return r.stdout.split('\n').flatMap((l) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(.*\S)/.exec(l)
    return m ? [{ pid: +m[1]!, ppid: +m[2]!, rss: +m[3]! * 1024, cpu: +m[4]!, name: basename(m[5]!) }] : []
  })
}

// root and its descendants by ppid, root first, each parent before its children, each once: a debugger on macOS becomes
// the parent of the process it attaches to, so an agent's `lldb -p` on the app above hostd closes a ppid loop.
export function treeOf<R extends { pid: number; ppid: number }>(rows: R[], root: number): R[] {
  const kids = Map.groupBy(rows, (r) => r.ppid)
  const out = new Set(rows.filter((r) => r.pid === root))
  for (const r of out) for (const k of kids.get(r.pid) ?? []) out.add(k) // the walk reaches what it adds
  return [...out]
}

// The topmost duckdock process above hostd: on a local host serve and the app, so the own load counts them too; a
// remote hostd's parent (sshd, systemd) is not one, and the tree stays hostd's.
async function rootOf(rows: ProcRow[], name: (r: ProcRow) => string | Promise<string>): Promise<number> {
  const by = new Map(rows.map((r) => [r.pid, r]))
  let root = process.pid
  // a pid seen leaves the map: Linux's /proc walk is not atomic, and a reused pid can close a ppid loop
  for (let r = by.get(by.get(root)?.ppid ?? 0); r && (await name(r)).startsWith('duckdock'); r = by.get(r.ppid)) {
    by.delete(root)
    root = r.pid
  }
  return root
}

// duckdock's tmux servers leave the tree: tmux detaches each, and its parent is launchd or init. Each hangs under root
// with the terminals in it, except one that root itself runs in. Known by their command line, not their socket: a test
// run's server may have a socket dir of its own. A client outside the tree (a host's, under sshd) counts too.
async function withTmux(rows: ProcRow[], root: number): Promise<ProcRow[]> {
  const mine = new Set(treeOf(rows, root).map((r) => r.pid)),
    by = new Map(rows.map((r) => [r.pid, r]))
  for (let r = by.get(root); r && !mine.has(r.ppid); r = by.get(r.ppid)) mine.add(r.ppid) // root's ancestors
  const tmux = rows.filter((r) => r.name.startsWith('tmux') && !mine.has(r.pid))
  if (!tmux.length) return rows
  const args = await argsOf(tmux.map((r) => r.pid))
  const ours = new Set(tmux.filter((r) => tmuxVerb(args.get(r.pid) ?? [])).map((r) => r.pid))
  // a pane just forked, its program not yet run, looks like its server: it stays under it
  return rows.map((r) => (ours.has(r.pid) && !ours.has(r.ppid) ? { ...r, ppid: root } : r))
}

// macOS: launchd's children that root answers for: the app window's WebKit processes, and a daemon that a chat started.
// Each hangs under root. The call is private (Activity Monitor's): without it they stay out of the tree. They stay out too
// when a terminal started the app (the terminal answers for all), and a daemon that outlives the app does.
const responsible = (() => {
  if (process.platform !== 'darwin') return undefined
  try {
    return dlopen('/usr/lib/libSystem.B.dylib', {
      responsibility_get_pid_responsible_for_pid: { args: [FFIType.i32], returns: FFIType.i32 },
    }).symbols.responsibility_get_pid_responsible_for_pid
  } catch {
    return undefined
  }
})()
const withApp = (rows: ProcRow[], root: number): ProcRow[] =>
  responsible
    ? rows.map((r) => (r.ppid === 1 && r.pid !== root && responsible(r.pid) === root ? { ...r, ppid: root } : r))
    : rows

// Each pid's command line, for this user's processes alone; a pid gone meanwhile has none. macOS: split at each space, so
// only its plain first words count.
async function argsOf(pids: number[]): Promise<Map<number, string[]>> {
  const me = process.getuid!()
  if (process.platform !== 'darwin') {
    const read = async (p: number): Promise<[number, string[]]> => {
      const uid = await stat(`/proc/${p}`).then(
        (x) => x.uid,
        () => -1,
      )
      const line = uid === me ? await readFile(`/proc/${p}/cmdline`, 'utf8').catch(() => '') : ''
      return [p, line.split('\0')]
    }
    return new Map(await Promise.all(pids.map(read)))
  }
  const r = await runFile(['ps', '-ww', '-o', 'pid=,uid=,args=', '-p', pids.join(',')], { timeoutMs: 10_000 })
  if (r.code === null) throw new Error('ps timed out') // any other failure: every pid is gone
  return new Map(
    r.stdout.split('\n').flatMap((l): [number, string[]][] => {
      const [pid, uid, ...args] = l.trim().split(/\s+/)
      return Number(uid) === me ? [[Number(pid), args]] : []
    }),
  )
}

// comm is cut at 15 chars: the name is argv[0]'s basename
const cmdName = async (r: ProcRow) =>
  basename((await readFile(`/proc/${r.pid}/cmdline`, 'utf8').catch(() => '')).split('\0')[0] || '?')

export async function sampleProcs(): Promise<ProcRow[]> {
  if (process.platform === 'darwin') {
    const rows = await darwin(),
      root = await rootOf(rows, (r) => r.name)
    return treeOf(withApp(await withTmux(rows, root), root), root)
  }
  if (performance.now() - prev.at > 5000) {
    await linux() // no recent sample: the cpu takes a short one first
    await Bun.sleep(250)
  }
  const all = await linux(),
    root = await rootOf(all, cmdName),
    rows = treeOf(await withTmux(all, root), root)
  for (const r of rows) r.name = await cmdName(r)
  return rows
}

export function ownTotals(rows: ProcRow[], cores: number) {
  const cpuSum = rows.reduce((n, r) => n + r.cpu, 0)
  return {
    ownCpu: Math.min(1, Math.max(0, cpuSum / (cores * 100))),
    ownMem: rows.reduce((n, r) => n + r.rss, 0),
  }
}

export function buildProcs(
  rows: ProcRow[],
  cores: number,
  sessions: ReadonlyMap<number, NonNullable<HostProc['session']>>,
  scripts: ReadonlyMap<number, NonNullable<HostProc['script']>>,
): HostProc[] {
  return rows.map((r) => {
    const session = sessions.get(r.pid),
      script = scripts.get(r.pid)
    return {
      ...r,
      cpu: Math.min(100, r.cpu / cores),
      ...(session && { session }),
      ...(script && { script }),
    }
  })
}
