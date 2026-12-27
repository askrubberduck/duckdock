import {
  dropAsk,
  fileFacts,
  type folderActs,
  type FolderConflict,
  type FolderMachine,
  type FolderRow,
  type Folders,
  ignoreOf,
  ownOf,
  versionDiff,
} from '../../client/folders.ts'
import { groupList, groupName, groupRows, toggleGroup } from '../../client/kit-look.ts'
import { t, tn } from '../../i18n/index.ts'
import type { GroupId, HostGroups, LibraryKit, VaultEntry } from '../../protocol.ts'
import { C } from '../views.tsx'
import type { Cell, Item, Pop, Run, SetPop } from './pop.ts'

// A group's key in the pick: 1 to 9, then a letter. ponytail: past 35 groups the rest have no key; page it then.
const PICK_KEYS = '123456789abcdefghijklmnopqrstuvwxyz'
// A kit's or a vault entry's groups by key: each key turns one on or off (g on /kits and /env).
export const groupsPick = (
  g: HostGroups,
  on: readonly GroupId[],
  set: (ids: GroupId[]) => unknown,
  a: { clock: () => number; setPop: SetPop },
) => {
  const list = groupList(g).slice(0, PICK_KEYS.length)
  a.setPop((m) => ({
    k: 'choose',
    at: a.clock(),
    title: t('settings.page.groups'),
    text: list.map((x, i) => `${PICK_KEYS[i]} ${on.includes(x.id) ? '●' : '○'} ${x.name}`).join('\n'),
    up: m ?? undefined,
    opts: Object.fromEntries(list.map((x, i) => [PICK_KEYS[i]!, () => set(toggleGroup(on, x.id))])),
  }))
}

type GroupsModel = {
  groups: HostGroups | null
  group: Record<string, GroupId> // each host's (kit-reads.ts useHostGroups)
  kits: LibraryKit[]
  entries: VaultEntry[]
  folders: Folders | null // null: the source keeps none
  at: { group?: GroupId; folder?: string } // the open group, and its open folder
}
type GroupsActions = {
  put: (p: { id?: GroupId; name: string }) => Promise<unknown>
  remove: (id: GroupId) => Promise<unknown>
  folders: ReturnType<typeof folderActs>
  clock: () => number
  run: Run
  setPop: SetPop
}

// /groups, as the app's Groups: a row a group, its hosts, kits, folders and variables. enter: its folders; n: a new
// group; e: its name; d: delete it (y), never main.
export function groupsItems({ groups, group, kits, entries, folders, at }: GroupsModel, a: GroupsActions): Item[] {
  if (!groups) return [{ left: t('tui.kits.loading'), right: '', fg: C.dim, keep: true }]
  const ask = (text: string, q: string, save: (v: string) => Promise<unknown>) =>
    a.setPop((m) => ({ k: 'rename', text, q, up: m ?? undefined, save }))
  const n = () => ask(t('groups.name'), t('groups.newName'), (v) => a.put({ name: v.trim() || t('groups.newName') }))
  const line = (label: string, xs: string[]): Cell => [`  ${label}: ${xs.join(', ') || '—'}`, C.dim]
  const rows = groupRows(groups, { group, kits, entries }),
    open = folders && rows.find((r) => r.id === at.group)
  if (open) {
    const fs = folders.of(open.id),
      f = fs.find((x) => x.name === at.folder)
    return f ? folderItems(open.id, f, folders, a) : groupItems(open, fs, folders, a)
  }
  return [
    ...rows.map((r): Item => ({
      lines: [
        [[r.name, C.text]],
        [line(t('kits.col.hosts'), r.hosts)],
        [line(t('settings.page.kits'), r.kits)],
        ...(folders ? [[line(t('folders.col'), r.folders)]] : []),
        [line(t('groups.col.vars'), r.vars)],
      ],
      left: r.name,
      right: '',
      keep: true,
      ...(folders && {
        run: () => a.setPop((m) => screen(r.name, { group: r.id }, m)),
      }),
      keys: {
        n,
        e: () =>
          ask(t('groups.name'), r.name, (v) => (v.trim() ? a.put({ id: r.id, name: v.trim() }) : Promise.resolve())),
        ...(r.id !== groups.main && {
          d: () =>
            a.setPop((m) => ({
              k: 'choose',
              at: a.clock(),
              text: t('groups.deleteAsk', { name: r.name, main: groupName(groups, groups.main) }),
              up: m ?? undefined,
              opts: { y: () => void a.run(a.remove(r.id)) },
            })),
        }),
      },
    })),
    {
      left: t('groups.newHost', { name: groupName(groups, groups.main) }),
      right: '',
      fg: C.dim,
      keep: true,
      keys: { n },
    },
  ]
}

const screen = (title: string, at: { group: GroupId; folder?: string }, up: Pop | null): Pop => ({
  k: 'menu',
  kind: 'groups',
  q: '',
  idx: 0,
  title,
  ...at,
  up: up ?? undefined,
})
// The path, then the patterns, as one save: e on a folder.
const COMMA = /,(?![^{]*\})/ // not one inside {a,b}
const editFolder = (id: GroupId, r: FolderRow, a: GroupsActions) => {
  const was = (r.f.ignore ?? []).join(', ')
  a.setPop((m) => ({
    k: 'rename',
    text: t('folders.path'),
    q: r.f.path,
    note: t('folders.pathHint'),
    up: m ?? undefined,
    save: async (path) =>
      a.setPop({
        k: 'rename',
        text: t('tui.folders.ignore'),
        q: was,
        up: m ?? undefined,
        save: (v) =>
          a.folders.save(id, r.name, {
            ...(path !== r.f.path && { path }),
            ...(v !== was && { ignore: v.split(COMMA) }),
          }),
      }),
  }))
}
// back: its own screen closes with it.
const dropFolder = (id: GroupId, r: FolderRow, a: GroupsActions, back: boolean) =>
  a.setPop((m) => ({
    k: 'choose',
    at: a.clock(),
    text: dropAsk(r),
    up: m ?? undefined,
    opts: { y: () => (back && a.setPop((p) => p?.up?.up ?? null), void a.run(a.folders.drop(id, r.name))) },
  }))

// A group's screen: its hosts and kits, a row a folder, the center. a: a new folder by its path.
function groupItems(
  g: ReturnType<typeof groupRows>[number],
  fs: FolderRow[],
  { center, joins }: Folders,
  a: GroupsActions,
): Item[] {
  const keys = {
    a: () =>
      a.setPop((m) => ({
        k: 'rename',
        text: t('folders.path'),
        q: '~/',
        note: joins(g.id) || undefined,
        up: m ?? undefined,
        // the folder is there once made runs; what this computer refuses after it shows as any act's error
        save: (path) =>
          new Promise<void>((done, fail) => {
            const p = a.folders.add(g.id, path, () => (done(), void a.run(p)))
            p.catch(fail)
          }),
      })),
  }
  const line = (label: string, xs: string[]): Item => ({
    left: `${label}: ${xs.join(', ') || '—'}`,
    right: '',
    fg: C.dim,
    keep: true,
    keys,
  })
  return [
    ...fs.map((r): Item => ({
      lines: [
        [
          [`${r.name.padEnd(12)} `, C.text],
          [`${r.f.path}${r.nOwn ? ` ${tn('folders.nOwn', r.nOwn)}` : ''}  `, C.dim],
          ...(r.sum ? [[`● ${r.sum.word}`, C[r.sum.role]] as Cell] : []),
        ],
        ...(r.note ? [[[`  ${r.note}`, C.warn] as Cell]] : []),
      ],
      left: r.name,
      right: '',
      id: r.name,
      keep: true,
      run: () => a.setPop((m) => screen(r.name, { group: g.id, folder: r.name }, m)),
      keys: { ...keys, e: () => editFolder(g.id, r, a), d: () => dropFolder(g.id, r, a, false) },
    })),
    { left: `${t('folders.sync')} · ${t('settings.beta')}`, right: '', fg: C.dim, keep: true, keys },
    line(t('kits.col.hosts'), g.hosts),
    line(t('settings.page.kits'), g.kits),
    { left: center.word, right: '', fg: center.role === 'err' ? C.err : C.dim, keep: true, keys },
  ]
}

// A file in conflict: both versions, what differs, and a key for the one to keep.
async function settle(id: GroupId, r: FolderRow, x: FolderConflict, a: GroupsActions) {
  const files = await a.folders.versions(id, r.name, x),
    keep = x.versions.flatMap((v, i) => (v.goes.length ? [[`${i + 1}`, v] as const] : []))
  a.setPop((m) => ({
    k: 'choose',
    at: a.clock(),
    title: x.path,
    text: x.versions
      .map((v, i) => `${v.goes.length ? i + 1 : ' '} ${v.host}${files[i] ? ` · ${fileFacts(files[i])}` : ''}`)
      .join('\n'),
    note: t('folders.keepHint'),
    doc: `- ${x.versions[0].host}  + ${x.versions[1].host}\n\n${fenced(versionDiff(files)?.join('\n') ?? t('folders.noDiff'))}`,
    hint: t('tui.folders.keepKeys', { keys: keep.map(([k]) => k).join('/') }),
    up: m ?? undefined,
    opts: Object.fromEntries(keep.map(([k, v]) => [k, () => void a.run(a.folders.keep(id, r.name, x.path, v))])),
  }))
}
// As a block of code, whatever fences the text has itself.
const fenced = (s: string) => {
  const f = '`'.repeat(Math.max(3, ...(s.match(/`+/g) ?? []).map((x) => x.length + 1)))
  return `${f}diff\n${s}\n${f}`
}

// A folder's screen: a row a machine. p: its own path; x: out of the folder; y: this computer's permission.
function folderItems(id: GroupId, r: FolderRow, { hub }: Folders, a: GroupsActions): Item[] {
  const keys = { e: () => editFolder(id, r, a), d: () => dropFolder(id, r, a, true) }
  const info = (label: string, v: string): Item => ({ left: `${label}: ${v}`, right: '', fg: C.dim, keep: true, keys })
  const own = (m: FolderMachine) =>
    a.setPop((was) => ({
      k: 'rename',
      text: t('tui.folders.own', { host: m.host, path: r.f.path }),
      q: m.own,
      up: was ?? undefined,
      save: (v) => a.folders.save(id, r.name, { own: { [m.machine]: ownOf(m, v) } }),
    }))
  return [
    ...r.machines.map((m): Item => ({
      lines: [
        [
          [`${m.host.padEnd(14)} `, C.text],
          [`${m.hollow ? '○' : '●'} ${m.word}`, C[m.role]],
          ...(m.own ? [[`  ${m.own}`, C.dim] as Cell] : []),
          ...(m.away ? [[`  ${t('folders.out')}`, C.dim] as Cell] : []),
          ...(m.allow ? [[`  ${t('tui.folders.allow')}`, C.accent] as Cell] : []),
        ],
        ...m.notes.map((x): Cell[] => [[`  ${x}`, C.dim]]),
      ],
      left: m.host,
      right: '',
      id: m.host,
      keep: true,
      keys: {
        ...keys,
        p: () => own(m),
        ...(m.out && { x: () => void a.run(a.folders.leave(id, r.name, m.machine)) }),
        ...(m.allow && { y: () => void a.run(a.folders.allow(id, r.name)) }),
      },
    })),
    ...r.conflicts.map((x): Item => ({
      lines: [
        [[x.path, C.text]],
        [[`  ${t('folders.conflict')} · ${x.versions.map((v) => v.host).join(' · ')}`, C.warn]],
        [[`  ${t(x.versions.some((v) => v.goes.length) ? 'tui.folders.settle' : 'folders.conflictsHint')}`, C.dim]],
      ],
      left: x.path,
      right: '',
      id: x.id,
      keep: true,
      ...(x.versions.some((v) => v.goes.length) && { run: () => void a.run(settle(id, r, x, a)) }),
      keys,
    })),
    ...r.problems.map((x): Item => ({
      lines: [
        [
          [x.path, C.text],
          [`  ${t('tui.folders.exclude')}`, C.accent],
        ],
        [[`  ${x.host}: ${x.error}`, C.err]],
      ],
      left: x.path,
      right: '',
      id: `problem ${x.host} ${x.path}`,
      keep: true,
      keys: {
        ...keys,
        i: () => void a.run(a.folders.save(id, r.name, { ignore: [...(r.f.ignore ?? []), ignoreOf(x.path)] })),
      },
    })),
    ...(r.me
      ? [
          {
            lines: [
              [[t('folders.join'), C.text] as Cell],
              ...(hub ? [[[`  ${t('folders.hubWill')}`, C.dim] as Cell]] : []),
            ],
            left: t('folders.join'),
            right: '',
            keep: true,
            run: () => void a.run(a.folders.join(id, r.name)),
            keys,
          },
        ]
      : []),
    info(t('folders.path'), r.f.path),
    info(t('folders.ignore'), r.f.ignore?.join(', ') || '—'),
    ...(r.copyOn ? [{ left: t('folders.copy', { host: r.copyOn }), right: '', fg: C.dim, keep: true, keys }] : []),
  ]
}
