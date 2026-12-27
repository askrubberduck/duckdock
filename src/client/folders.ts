import { t, tn } from '../i18n/index.ts'
// The group folders (protocol/folders.ts) as the app's Groups page and the TUI's /groups show and edit them.
// This computer is special in two ways. Its human alone opens a folder here to a hub (folders.allow), so its row may
// wait for a permission. And a hub never counts it into a group: it takes part only where the folder names it in own.
import {
  type FolderState,
  folderOn,
  FOLDERS_FORMAT,
  type GroupFolder,
  type GroupId,
  groupOf,
  HostError,
  type HostGroups,
  type MachineId,
  readsLibrary,
} from '../protocol.ts'
import { readAllowed, readFolders } from './host-domain.ts'
import { hubPlaced, kitSlug, kitSource } from './kit-look.ts'
import { useGroups, useHostGroups, useKitLib } from './kit-reads.ts'
import { FOLDER_ROLE, folderWord, type Role } from './look.ts'
import { readGroups, report, scope, useHostsLoad } from './scope.ts'
import { state } from './store.ts'
import type { Client, HostState } from './types.ts'

const local = () => state.hosts.find((h) => h.name === 'local' && h.connected)
// This computer joins the hub by itself. A hub that calls it (a member) opens the folders here as on any host.
const joins = (src: string, h: HostState | undefined) => !!h && src !== 'local' && !hubPlaced(h)

type Own = NonNullable<GroupFolder['own']>[MachineId]
export type FolderMachine = {
  machine: MachineId
  host: string
  out: boolean // the center counts it in by the folder's own alone: it can be taken out
  away: boolean // its group is another one
  own: string // its own path, '': the common one
  allow: boolean // this computer, and its human must open the folder (again)
  role: Role
  word: string
  pulse: boolean
  hollow: boolean
  notes: string[]
}
// A file in conflict between the center and one machine. sha: that version's, none if it is no plain file.
export type FolderConflict = { path: string; versions: { host: string; sha?: string }[] }
export type FolderProblem = { path: string; host: string; error: string }
export type FolderRow = {
  name: string
  f: GroupFolder
  nOwn: number // machines with a path of their own
  machines: FolderMachine[]
  sum: { role: Role; word: string } | null // null: no machine is known yet
  note: string // what the row tells first: the permission that it waits for, else its conflicts
  conflicts: FolderConflict[]
  problems: FolderProblem[]
  me: MachineId | null // this computer may join it
  copyOn: string // the center, if it keeps a copy without taking part; '': it does not
}
export type Folders = {
  center: { role: Role; word: string; pulse: boolean }
  hub: boolean // the center is another machine than this one
  joins: (id: GroupId) => string // what an add of a folder to the group does with this computer, '': nothing
  of: (id: GroupId) => FolderRow[]
}

const WORST: Role[] = ['err', 'warn', 'accent', 'muted', 'ok']

// Read while on. null: the center's hostd keeps no folders, or its library is not read yet (useKitReads reads it).
export function useFolders(on = true): Folders | null {
  const src = kitSource() ?? '',
    lib = useKitLib(src),
    groups = useGroups(src),
    group = useHostGroups(src),
    shown = on && !!lib && !!groups && readsLibrary(lib.format, FOLDERS_FORMAT),
    loads = useHostsLoad([...new Set([src, 'local'])], 'folders', shown)
  if (!shown) return null
  const st = loads[src]?.folders,
    mine = loads.local?.folders,
    err = loads[src]?.foldersErr || st?.engine.error
  return foldersView(groups, {
    src,
    group,
    rows: st?.rows ?? [],
    center: {
      role: err ? 'err' : st?.engine.installing ? FOLDER_ROLE.installing : st ? 'ok' : 'muted',
      pulse: !err && !!st?.engine.installing,
      word: [
        t('folders.center', { host: src }),
        err || (st?.engine.installing ? t('folders.state.installing') : st && `Mutagen ${st.engine.version}`),
      ]
        .filter(Boolean)
        .join(' · '),
    },
    here: (local() && mine?.here) || null,
    joins: joins(src, local()),
    hubErr: mine?.engine.error ?? '',
  })
}

type Status = NonNullable<ReturnType<typeof useHostsLoad>[string]>['folders'] & {}
function foldersView(
  g: HostGroups,
  o: {
    src: string
    group: Record<string, GroupId>
    rows: Status['rows']
    center: Folders['center']
    here: Status['here'] | null
    joins: boolean
    hubErr: string
  },
): Folders {
  const me = o.here?.machine,
    hub = o.src !== 'local',
    inGroup = (id: GroupId) => !o.joins && o.group.local === id
  const hostOf = (r: Status['rows'][number]) =>
    r.machine === me ? 'local' : r.center ? o.src : (r.host ?? r.name ?? '')
  const row = (id: GroupId, name: string, f: GroupFolder): FolderRow => {
    const all = o.rows.filter((r) => r.group === id && r.folder === name)
    // the hub knows a machine once it has joined it
    if (me && o.joins && f.own?.[me] && !all.some((r) => r.machine === me))
      all.push({ group: id, folder: name, machine: me, name: 'local', state: 'offline', conflicts: 0 })
    const states: FolderState[] = [],
      named = all.some((r) => r.conflictFiles)
    const machines = all.map((r): FolderMachine => {
      const mine = r.machine === me,
        host = hostOf(r),
        path = folderOn(f, r.machine),
        away = !!o.group[host] && o.group[host] !== id,
        open = mine ? o.here?.folders.find((x) => x.group === id && x.folder === name) : undefined,
        waits = mine && o.joins && open?.path !== path,
        error = open?.error ?? r.error,
        is = waits ? 'waiting' : open?.error ? 'error' : open?.installing ? 'installing' : r.state
      states.push(is)
      const notes = {
        conflicts: named ? '' : t('folders.conflictsHint'),
        paused: t('folders.pausedHint'),
        error: error ?? '',
        waiting: mine ? t('folders.allowHint', { path }) : t('folders.allowThere', { host }),
        offline: mine ? o.hubErr : '',
        synced: '',
        syncing: '',
        installing: '',
      }[is]
      return {
        machine: r.machine,
        host,
        out: r.name !== undefined || away,
        away,
        own: f.own?.[r.machine]?.path ?? '',
        allow: waits || (!!open?.error && !hubbed()), // a hub that calls this computer opens its folders
        role: FOLDER_ROLE[is],
        word: waits ? t('folders.waitsYou') : folderWord({ state: is, conflicts: r.conflicts }),
        pulse: is === 'syncing' || is === 'installing',
        hollow: is === 'offline' || is === 'paused' || is === 'waiting',
        notes: [notes, mine && o.joins ? t(waits ? 'folders.hubWill' : 'folders.hubCan') : ''].filter(Boolean),
      }
    })
    const conflicts = Math.max(0, ...all.map((r) => r.conflicts)), // the most of one machine, as centerRow
      waits = machines.find((m) => m.allow && m.role === 'warn')
    return {
      name,
      f,
      nOwn: Object.values(f.own ?? {}).filter((x) => x.path).length,
      machines,
      sum: machines.length
        ? {
            role: WORST.find((x) => machines.some((m) => m.role === x)) ?? 'ok',
            word: tn('folders.synced', machines.length, { synced: states.filter((x) => x === 'synced').length }),
          }
        : null,
      note: waits?.word ?? (conflicts ? folderWord({ state: 'conflicts', conflicts }) : ''),
      conflicts: all.flatMap((r) =>
        (r.conflictFiles ?? []).map((x) => ({
          path: x.path,
          versions: [
            { host: o.src, sha: x.center },
            { host: hostOf(r), sha: x.there },
          ],
        })),
      ),
      // one of the center's shows in the pair of each machine
      problems: all
        .flatMap((r) =>
          (r.problemFiles ?? []).map((x) => ({ path: x.path, error: x.error, host: x.center ? o.src : hostOf(r) })),
        )
        .filter((x, i, xs) => xs.findIndex((y) => y.path === x.path && y.host === x.host) === i),
      me: me && !hubbed() && !f.own?.[me] && !inGroup(id) ? me : null,
      copyOn: all.length && !all.some((r) => r.center) ? o.src : '',
    }
  }
  return {
    center: o.center,
    hub,
    joins: (id) =>
      !me || hubbed() || inGroup(id)
        ? ''
        : [t('folders.joinsHint'), hub && t('folders.hubWill')].filter(Boolean).join(' '),
    of: (id) => Object.entries(g.groups[id]?.folders ?? {}).map(([name, f]) => row(id, name, f)),
  }
}
// A hub that calls this computer opens its folders, and takes it as a host of its group.
const hubbed = () => {
  const h = local()
  return !!h && hubPlaced(h)
}

// What the delete asks.
export const dropAsk = (r: FolderRow) =>
  [t('folders.deleteAsk', { name: r.name }), r.copyOn && t('folders.deleteCopy', { host: r.copyOn })]
    .filter(Boolean)
    .join(' ')
// A path as typed: the / that a shell completes is no part of it.
const cleaned = (path: string) => path.trim().replace(/(?<=[^/])\/+$/, '')
// A machine's own path as typed: none is the common one, and then only own keeps a machine that is out in the folder.
export const ownOf = (m: FolderMachine, typed: string): Own | null => {
  const path = cleaned(typed)
  return path ? { path } : m.out ? {} : null
}

// A file's own pattern for the folder's ignore: from its root, its name taken as it is.
export const ignoreOf = (path: string) => `/${path.replace(/[\\*?[\]{}]/g, '\\$&')}`

export type FolderEdit = { path?: string; ignore?: string[]; own?: Record<MachineId, Own | null> }
const edited = (f: GroupFolder, e: FolderEdit): GroupFolder => {
  const own = Object.entries({ ...f.own, ...e.own }).filter((x): x is [string, Own] => !!x[1]),
    ignore = (e.ignore ?? f.ignore ?? []).map((x) => x.trim()).filter(Boolean)
  return {
    path: e.path === undefined ? f.path : cleaned(e.path),
    ...(ignore.length && { ignore }),
    ...(own.length && { own: Object.fromEntries(own) }),
  }
}

// One act at a time, each over the groups as they are then: a put sets its folder whole.
let last: Promise<unknown> = Promise.resolve()
const inTurn = <T>(f: () => Promise<T>): Promise<T> => {
  const p = last.then(f, f)
  last = p.catch(() => {})
  return p
}

export function folderActs(call: Client['call']) {
  const src = () => kitSource() ?? ''
  const here = async () => (local() ? await readAllowed(call) : undefined)
  // The groups and the states again: the next poll is 5 s away.
  const reread = async () => {
    const look = (host: string) =>
      readFolders(call, host).then(
        (f) => scope.emit('hosts.folders', { host, f }).catch(report),
        () => {},
      )
    await Promise.all([readGroups(call, src()).catch(() => {}), ...[...new Set([src(), 'local'])].map(look)])
  }
  // The folder as edit makes it (null: deleted), then this computer's opening of it. allow: its human lets it in now.
  // Else an opening only follows this very edit: from its path before to the new one, or closed once this computer takes
  // no part. One at another path waits for its human, whatever else is saved.
  const put = (
    id: GroupId,
    name: string | ((taken: string[]) => string),
    edit: (f: GroupFolder | undefined, me: MachineId | undefined, inGroup: boolean) => GroupFolder | null,
    { allow = false, done }: { allow?: boolean; done?: (name: string) => void } = {},
  ) =>
    inTurn(async () => {
      try {
        const s = src(),
          [g, mine] = await Promise.all([call(s, 'group.list', {}), here()]),
          have = g.groups[id]?.folders ?? {},
          folder = typeof name === 'string' ? name : name(Object.keys(have)),
          was = have[folder],
          me = mine?.machine,
          inGroup = !joins(s, local()) && !!mine && groupOf(g, mine.group) === id
        if (typeof name === 'string' && !was) throw new HostError('absent', t('folders.gone', { name }))
        const f = edit(was, me, inGroup)
        if (JSON.stringify(f) !== JSON.stringify(was)) await call(s, 'group.put', { id, folders: { [folder]: f } })
        done?.(folder)
        if (!me || hubbed()) return
        const open = mine.folders.find((x) => x.group === id && x.folder === folder),
          pathIn = (x: GroupFolder | null | undefined) => (x && (x.own?.[me] || inGroup) ? folderOn(x, me) : null),
          path = pathIn(f),
          wasPath = pathIn(was)
        if (path === null ? open : allow || (open?.path === wasPath && path !== wasPath))
          await call('local', 'folders.allow', { group: id, folder, path })
      } finally {
        await reread()
      }
    })
  const save = (id: GroupId, name: string, e: FolderEdit) => put(id, name, (f) => edited(f!, e))
  return {
    // made: the folder is there, even if this computer then refuses to open it
    add: (id: GroupId, path: string, made: (name: string) => void) =>
      put(
        id,
        (taken) => {
          const base = kitSlug(cleaned(path).split('/').at(-1) ?? '') || 'folder'
          let name = base
          for (let n = 2; taken.includes(name); n++) name = `${base}-${n}`
          return name
        },
        (_, me, inGroup) => edited({ path }, { path, ...(me && !hubbed() && !inGroup && { own: { [me]: {} } }) }),
        { allow: true, done: made },
      ),
    save,
    allow: (id: GroupId, name: string) => put(id, name, (f) => f!, { allow: true }),
    join: (id: GroupId, name: string) =>
      put(id, name, (f, me) => edited(f!, me ? { own: { [me]: f!.own?.[me] ?? {} } } : {}), { allow: true }),
    leave: (id: GroupId, name: string, machine: MachineId) => save(id, name, { own: { [machine]: null } }),
    drop: (id: GroupId, name: string) => put(id, name, () => null),
  }
}
