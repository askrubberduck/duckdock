import { t } from '../i18n/index.ts'
import type { HostProc, HostProcs, SessionId, WorkspaceId } from '../protocol.ts'

// host.procs as the resources popover's rows. view: hostd's process tree, or its processes by what started them (a
// chat's agent, a workspace script, hostd's own). sort: each level's order. closed: the folded rows' keys; a folded
// row shows its subtree's sums, an open one its own.
export type ProcView = 'tree' | 'chats'
export type ProcSort = 'cpu' | 'mem'
export type ProcRow = {
  key: string
  depth: number
  label: string
  cpu: number
  rss: number
  kids: boolean
  open: boolean
}
type Names = { chat: (s: SessionId) => string | undefined; workspace: (w: WorkspaceId) => string | undefined }

// a figure and its unit, apart: the app sets the unit in a lighter face
export const cpuParts = (n: number): [string, string] => [n.toFixed(1), '%']
export const memParts = (b: number): [string, string] =>
  b >= 2 ** 30 ? [(b / 2 ** 30).toFixed(2), 'GB'] : [(b / 2 ** 20).toFixed(1), 'MB']
export const cpuText = (n: number) => cpuParts(n).join('')
export const memText = (b: number) => memParts(b).join(' ')

// share: duckdock's part of the host, 0..1 (cpu of all its cores, rss of all its memory)
export const loadLevel = (share: number) => (share >= 0.8 ? 'err' : share >= 0.5 ? 'warn' : 'ok')

export function procTotals(p: HostProcs) {
  return { cpu: p.procs.reduce((n, x) => n + x.cpu, 0), rss: p.procs.reduce((n, x) => n + x.rss, 0) }
}

type Node = { key: string; label: string; cpu: number; rss: number; kids: Node[]; group?: true } // a group: its sums always
const sum = (n: Node): { cpu: number; rss: number } =>
  n.kids.map(sum).reduce((a, b) => ({ cpu: a.cpu + b.cpu, rss: a.rss + b.rss }), { cpu: n.cpu, rss: n.rss })

function rows(nodes: Node[], sort: ProcSort, closed: ReadonlySet<string>, depth = 0): ProcRow[] {
  return nodes
    .map((n) => ({ n, s: sum(n) }))
    .sort((a, b) => (sort === 'cpu' ? b.s.cpu - a.s.cpu : b.s.rss - a.s.rss))
    .flatMap(({ n, s }) => {
      const open = !closed.has(n.key),
        kids = n.kids.length > 0,
        v = n.group || (kids && !open) ? s : n
      return [
        { key: n.key, depth, label: n.label, cpu: v.cpu, rss: v.rss, kids, open },
        ...(kids && open ? rows(n.kids, sort, closed, depth + 1) : []),
      ]
    })
}

// a process and its descendants, as nodes
function treeNode(x: HostProc, kids: Map<number, HostProc[]>): Node {
  return {
    key: `p${x.pid}`,
    label: x.name,
    cpu: x.cpu,
    rss: x.rss,
    kids: (kids.get(x.pid) ?? []).map((k) => treeNode(k, kids)),
  }
}

export function procRows(
  p: HostProcs,
  view: ProcView,
  sort: ProcSort,
  closed: ReadonlySet<string>,
  names: Names,
): ProcRow[] {
  const root = p.procs[0]
  if (!root) return []
  const kids = Map.groupBy(p.procs.slice(1), (x) => x.ppid)
  if (view === 'tree') return rows([treeNode(root, kids)], sort, closed)
  // by what started it: the topmost process with a chat or a script heads a group of its subtree; the rest is hostd's
  const groups: Node[] = []
  const own: Node[] = [{ key: 'hostd', label: 'hostd', cpu: root.cpu, rss: root.rss, kids: [] }]
  const walk = (x: HostProc) => {
    const n = treeNode(x, kids)
    if (x.session)
      groups.push({
        key: `chat:${x.session}`,
        label: names.chat(x.session) ?? x.session,
        cpu: 0,
        rss: 0,
        kids: [n],
        group: true,
      })
    else if (x.script) {
      const ws = names.workspace(x.script.workspace) ?? x.script.workspace
      groups.push({
        key: `script:${x.script.workspace}/${x.script.name}`,
        label: `${ws} · ${x.script.name}`,
        cpu: 0,
        rss: 0,
        kids: [n],
        group: true,
      })
    } else {
      own.push({ ...n, kids: [] })
      for (const k of kids.get(x.pid) ?? []) walk(k)
    }
  }
  for (const k of kids.get(root.pid) ?? []) walk(k)
  return rows([...groups, { key: 'own', label: t('procs.own'), cpu: 0, rss: 0, kids: own, group: true }], sort, closed)
}
