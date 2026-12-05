import { groupList, groupName, groupRows, toggleGroup } from '../../client/kit-look.ts'
import { t } from '../../i18n/index.ts'
import type { GroupId, HostGroups, LibraryKit, VaultEntry } from '../../protocol.ts'
import { C } from '../views.tsx'
import type { Cell, Item, Run, SetPop } from './pop.ts'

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
}
type GroupsActions = {
  put: (p: { id?: GroupId; name: string }) => Promise<unknown>
  remove: (id: GroupId) => Promise<unknown>
  clock: () => number
  run: Run
  setPop: SetPop
}

// /groups, as the app's Groups: a row a group, its hosts, kits and variables. n: a new group; e: its name; d: delete
// it (y), never main.
export function groupsItems({ groups, group, kits, entries }: GroupsModel, a: GroupsActions): Item[] {
  if (!groups) return [{ left: t('tui.kits.loading'), right: '', fg: C.dim, keep: true }]
  const ask = (text: string, q: string, save: (v: string) => Promise<unknown>) =>
    a.setPop((m) => ({ k: 'rename', text, q, up: m ?? undefined, save }))
  const n = () => ask(t('groups.name'), t('groups.newName'), (v) => a.put({ name: v.trim() || t('groups.newName') }))
  const line = (label: string, xs: string[]): Cell => [`  ${label}: ${xs.join(', ') || '—'}`, C.dim]
  return [
    ...groupRows(groups, { group, kits, entries }).map((r): Item => ({
      lines: [
        [[r.name, C.text]],
        [line(t('kits.col.hosts'), r.hosts)],
        [line(t('settings.page.kits'), r.kits)],
        [line(t('groups.col.vars'), r.vars)],
      ],
      left: r.name,
      right: '',
      keep: true,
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
