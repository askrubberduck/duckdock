// host.ports: the TCP ports that the processes of a workspace listen on. A process belongs to the workspace whose
// dir holds its cwd (the deepest one), so a server the human started in a terminal shows too: its ssh shell is no
// child of hostd. Its ancestors tell a script's or an agent's from the human's own.
import { readFile, readlink, realpath } from 'node:fs/promises'

import { ttlCache } from '../lib/cache.ts'
import { runFile } from '../node/proc.ts'
import type { SessionId, WorkspaceId, WorkspacePort } from '../protocol.ts'
import { inside } from './path.ts'

type Listener = { pid: number; port: number; name: string; v6: boolean }
const port = (addr: string) => Number(addr.slice(addr.lastIndexOf(':') + 1))
// on ::1 or every IPv6 address: 127.0.0.1 may not reach it, ::1 does (an IPv4 listener on the port clears it below)
const v6 = (addr: string) => /^\[::1?\]:/.test(addr)
// Reached on the host's loopback (its link, a forward): a loopback or every-address bind, not a LAN or tailnet one.
const LOOPBACK = /^(127\.0\.0\.1|\[::1\]|0\.0\.0\.0|\*|\[::\]|\[::ffff:127\.0\.0\.1\])(%\w+)?:\d+$/
const reached = (addr: string) => LOOPBACK.test(addr)

// ss's lines: `LISTEN 0 511 127.0.0.1:5173 0.0.0.0:* users:(("node",pid=1234,fd=21))`.
function parseSs(out: string): Listener[] {
  return out.split('\n').flatMap((l) => {
    const f = l.trim().split(/\s+/)
    const p = port(f[3] ?? '')
    if (!p || !reached(f[3]!)) return []
    return [...l.matchAll(/\("([^"]*)",pid=(\d+)/g)].map((m) => ({
      pid: Number(m[2]),
      port: p,
      name: m[1]!,
      v6: v6(f[3]!),
    }))
  })
}
// lsof -F's fields, a line each: p<pid>, c<command>, then each fd's f<fd>, t<type: IPv4, IPv6> and n<address or path>.
function parseLsof(out: string): { pid: number; name: string; n: string; t: string }[] {
  const rows: { pid: number; name: string; n: string; t: string }[] = []
  let pid = 0,
    name = '',
    t = ''
  for (const l of out.split('\n'))
    if (l[0] === 'p') ((pid = Number(l.slice(1))), (name = ''), (t = ''))
    else if (l[0] === 'c') name = l.slice(1)
    else if (l[0] === 'f') t = ''
    else if (l[0] === 't') t = l.slice(1)
    else if (l[0] === 'n' && pid) rows.push({ pid, name, n: l.slice(1), t })
  return rows
}

// stdout whatever the exit: lsof exits 1 when nothing listens, or when one of -p's pids is gone, and still lists the rest
const run = (argv: string[]) =>
  runFile(argv, { env: { LC_ALL: 'C' }, timeoutMs: 5000 }).then(
    (r) => r.stdout,
    () => '',
  )

// ponytail: Linux needs ss (iproute2); without it no ports. /proc/net/tcp with the fds' inodes if a host lacks it.
async function listeners(): Promise<Listener[]> {
  if (process.platform === 'linux') return parseSs(await run(['ss', '-Htlnp']))
  // lsof writes every address as *:port, IPv4's and IPv6's alike: its fd's type tells them apart
  return parseLsof(await run(['lsof', '-nP', '-iTCP', '-sTCP:LISTEN', '-Fpctn']))
    .filter((r) => reached(r.n))
    .map((r) => ({ pid: r.pid, name: r.name, port: port(r.n), v6: v6(r.n) || (r.t === 'IPv6' && r.n[0] === '*') }))
}
// The ports that something listens on at this machine's localhost, whoever runs it.
export async function loopbackPorts() {
  const at =
    process.platform === 'linux'
      ? (await run(['ss', '-Htln'])).split('\n').map((l) => l.trim().split(/\s+/)[3] ?? '')
      : parseLsof(await run(['lsof', '-nP', '-iTCP', '-sTCP:LISTEN', '-Fpctn'])).map((r) => r.n)
  return [...new Set(at.filter(reached).map(port))].slice(0, 1000)
}
async function cwds(pids: number[]): Promise<Map<number, string>> {
  if (process.platform === 'linux')
    return new Map(
      (await Promise.all(pids.map(async (p) => [p, await readlink(`/proc/${p}/cwd`).catch(() => '')] as const))).filter(
        ([, d]) => d,
      ),
    )
  const out = await run(['lsof', '-a', '-d', 'cwd', '-p', pids.join(','), '-Fn'])
  return new Map(parseLsof(out).map((r) => [r.pid, r.n]))
}
function parents(): (pid: number) => Promise<number> {
  if (process.platform === 'linux')
    return async (pid) =>
      Number((await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '')).split(') ').at(-1)?.split(' ')[1] ?? 0) || 0
  // ps once a read, and only when a walk needs it
  let m: Promise<Map<number, number>> | undefined
  const read = async () =>
    new Map(
      (await run(['ps', '-A', '-o', 'pid=,ppid='])).split('\n').flatMap((l) => {
        const [a, b] = l.trim().split(/\s+/).map(Number)
        return a ? [[a, b ?? 0] as const] : []
      }),
    )
  return async (pid) => (await (m ??= read())).get(pid) ?? 0
}

type PortsFrom = {
  workspaces: { id: WorkspaceId; dir: string }[]
  agents: ReadonlyMap<number, SessionId> // host.procs' agentPids
  scripts: ReadonlyMap<number, { workspace: WorkspaceId; name: string }> // host.procs' scripts' pids
}
async function read(from: PortsFrom): Promise<WorkspacePort[]> {
  const ls = (await listeners()).filter((l) => l.port && l.pid !== process.pid && !from.agents.has(l.pid))
  if (!ls.length) return []
  const up = parents()
  const [dirs, cwd] = await Promise.all([
    Promise.all(from.workspaces.map(async (w) => ({ id: w.id, dir: await realpath(w.dir).catch(() => w.dir) }))),
    cwds([...new Set(ls.map((l) => l.pid))]),
  ])
  dirs.sort((a, b) => b.dir.length - a.dir.length) // the deepest dir first: a workspace inside another's
  const seen = new Map<string, WorkspacePort>()
  for (const l of ls) {
    // a script's process is its workspace's wherever its cwd is; another's, the workspace its cwd is in. The ancestors
    // are read only where they can tell: a process in a workspace, or any while a script runs (it may cd elsewhere).
    const d = cwd.get(l.pid)
    const inWs = d ? dirs.find((x) => inside(x.dir, d))?.id : undefined
    let script: { workspace: WorkspaceId; name: string } | undefined, session: SessionId | undefined
    if (inWs || from.scripts.size)
      for (let p = l.pid, n = 0; p > 1 && n < 64 && !script && !session; p = await up(p), n++) {
        script = from.scripts.get(p)
        session = from.agents.get(p)
      }
    const ws = script?.workspace ?? inWs
    if (!ws) continue
    // one row a port: a server on both 127.0.0.1 and ::1 is reached on 127.0.0.1
    const was = seen.get(`${ws} ${l.port}`)
    if (was) {
      if (!l.v6) delete was.v6
      continue
    }
    seen.set(`${ws} ${l.port}`, {
      workspace: ws,
      port: l.port,
      name: l.name,
      pid: l.pid,
      ...(l.v6 && { v6: true }),
      ...(script && { script: script.name }),
      ...(session && { session }),
    })
  }
  return [...seen.values()].sort((a, b) => a.port - b.port)
}

// One read every 3 s at most: each client of the host polls it.
const reads = ttlCache<Promise<WorkspacePort[]>>(3000, 1)
export const workspacePorts = (from: PortsFrom) => reads.once('ports', false, () => read(from))
