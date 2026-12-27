// A host group's folders (groups.json, HostGroup.folders): each is the same on every machine that takes part. Free of
// zod and node imports: the app bundles it.
import { asMachineId } from '../ids.ts'
import type { GroupFolder } from '../kit-schema.ts'
import type { MachineId } from '../settings-schema.ts'
import type { GroupId } from '../settings-schema.ts'
import type { HostGroups } from './groups.ts'

// MachineId: a hostd's lasting id, LibraryState.id (a host's name is each computer's own: "local").
export type { GroupFolder, MachineId }

// A folder open to the sync on a machine (folders.allow): path is that machine's own, real the place it led to then.
// id names this very opening: a folder opened anew, or that leads to another place, gets another. A sync keeps its
// history for one opening only: with an older history, what is not in the new place would count as deleted.
// dir tells the directory itself from another one at the same place (a disk of the same name), disk where it is, if it is
// not away: see folder-place.ts in hostd. One that was away gets another id too.
export type AllowedFolder = {
  group: GroupId
  folder: string
  path: string
  id: string
  real: string
  dir: string
  disk?: string
}
// The same as its machine tells it (folders.allowed).
export type OpenFolder = AllowedFolder & { error?: string; installing?: true }

// A folder on one machine that takes part in its sync (folders.status). host: the center's alias for it; name: what a
// machine that joined the hub calls itself; center: the center's own.
// installing: Mutagen installs on that machine, or on the center, now.
export type FolderState = 'error' | 'installing' | 'paused' | 'waiting' | 'offline' | 'conflicts' | 'synced' | 'syncing'
// A file that both the center and this machine changed: each keeps its own. center, there: the SHA-1 of each one's
// version, both only if both are plain files.
export type ConflictFile = { path: string; center?: string; there?: string }
// A file that cannot sync, and why. center: the one on the center.
export type ProblemFile = { path: string; error: string; center?: true }
export const MAX_FOLDER_FILES = 20 // that a row names of each kind; the counts tell of all
export type FolderSync = {
  group: GroupId
  folder: string
  machine: MachineId
  host?: string
  name?: string
  center?: true
  state: FolderState
  conflicts: number
  error?: string
  conflictFiles?: ConflictFile[] // before 0.15.0 a center names no files
  problemFiles?: ProblemFile[]
}

// The center's own row, unless it has an error itself, from its folder's other rows. It tells of the machines that sync
// with it now; only if there is none, of the others. So the error of one machine does not show in it while another one
// syncs: that machine's row tells it, and the center's folder is good. Conflicts: the most of any one machine, as each
// may have the same ones.
export function centerRow(others: FolderSync[]): Pick<FolderSync, 'state' | 'conflicts' | 'error'> {
  const first = (...states: FolderState[]) => states.map((s) => others.find((x) => x.state === s)).find(Boolean),
    { state, error } = first('conflicts', 'syncing', 'synced')
      ?? first('error', 'installing', 'paused', 'waiting', 'offline') ?? { state: 'synced' as const, error: undefined },
    conflicts = state === 'conflicts' ? Math.max(...others.map((x) => x.conflicts)) : 0
  return { state, conflicts, ...(error && { error }) }
}

// Names as a disk compares them: macOS's ignores case by Unicode's full folding (ſ is s, ß is ss) and how an accent is
// written, HFS+ also characters that show nothing. Only to compare, never to store.
export const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .toLowerCase()
    .toUpperCase()
    .toLowerCase()

// A folder's path (GroupFolder's path and own; kit-schema.ts checks it). A two-way sync spreads what is there to every
// machine and takes their changes back, and no machine reads another's disk, so the rule is textual, and closed: a path
// under ~ or one of ROOTS, and any other is refused. Programs keep keys, settings and autostart in a home's hidden
// folders and its Library: none at the first level under ~. Elsewhere the text does not tell where a home starts, so
// none at any depth; and outside a home no system folder or home at any depth, as a disk may hold a whole system.
// Each machine still has to check its own real path before it syncs, one in its real home as ~.
// The parts that a path under each root has at least: a home, a disk or a root itself is no folder.
const ROOTS = new Map([
  ['root', 2],
  ['home', 3],
  ['users', 3],
  ['data', 2],
  ['opt', 2],
  ['srv', 2],
  ['mnt', 3],
  ['volumes', 3],
  ['media', 4], // /media/<user>/<disk>
])
const HOMES = new Set(['root', 'home', 'users'])
const SYSTEM = new Set([
  ...HOMES,
  'bin',
  'boot',
  'dev',
  'etc',
  'lib',
  'lib32',
  'lib64',
  'libx32',
  'proc',
  'run',
  'sbin',
  'sys',
  'tmp',
  'usr',
  'var',
  'private',
  'system',
  'applications',
  'volumes',
  'cores',
  'snap',
  'nix',
  'sysroot',
  'ostree',
  'windows',
])
const secret = (x: string) => x.startsWith('.') || x === 'library'
export function folderPathOk(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 1024 || /[\x00-\x1f\x7f-\x9f]/.test(v)) return false
  const m = /^(~?)\/(.+)$/.exec(v)
  if (!m) return false
  const parts = fold(m[2]!).split('/'),
    [top = '', ...rest] = parts
  if (parts.some((x) => !x.trim() || ['.', '..', '.ssh', '.duckdock'].includes(x))) return false
  if (m[1]) return !secret(top)
  if (parts.length < (ROOTS.get(top) ?? Infinity) || rest.some(secret)) return false
  return HOMES.has(top) || !rest.some((x) => SYSTEM.has(x))
}
export const MAX_FOLDERS = 50 // in a group: each is a pair to sync with every machine of it

export const folderOn = (f: GroupFolder, machine: MachineId) => f.own?.[machine]?.path ?? f.path

// Two folders on one machine never coincide or nest: one group's files would get into another's. Throws on a clash that
// the text shows: the common paths in one group, and the paths of a machine that both folders name in own. Which group
// a machine is in, and where a link or ~ leads, the text does not tell: the center and the machine check that.
export function noFolderClash({ groups }: HostGroups) {
  const all = Object.values(groups).flatMap((g) =>
    Object.entries(g.folders ?? {}).map(([name, f]) => ({ g, f, name: `${name} (${g.name})` })),
  )
  all.forEach((a, i) => {
    for (const b of all.slice(i + 1)) {
      const both = Object.keys(a.f.own ?? {})
        .map(asMachineId)
        .filter((m) => b.f.own?.[m])
      const pairs = both.map((m) => [folderOn(a.f, m), folderOn(b.f, m)] as const)
      if (a.g === b.g) pairs.push([a.f.path, b.f.path])
      const hit = pairs.find(([x, y]) => nested(x, y))
      if (hit)
        throw new Error(
          `folders ${a.name} and ${b.name} meet on one machine: ${hit[0]} and ${hit[1]}. Choose paths that are not the same and not one inside the other`,
        )
    }
  })
}
// The same folder, or one inside the other.
export const nested = (a: string, b: string) => {
  const [x, y] = [a, b].map((p) => `${fold(p).replace(/\/$/, '')}/`) as [string, string]
  return x.startsWith(y) || y.startsWith(x)
}
