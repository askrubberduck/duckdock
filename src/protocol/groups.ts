// Host groups on the kits' source (groups.json beside kits.json, hostd/kit-library.ts). Kits, vault entries, and the
// shared env and MCP servers go to a group; a host takes its group's (HostSettings.group). Free of zod and node
// imports: the app bundles it.
import { asGroupId } from '../ids.ts'
import type { AutoUpdate, DockSettings, GroupId, HostSettings } from '../settings-schema.ts'
import { folderOn, type GroupFolder, type MachineId, MAX_FOLDERS, noFolderClash } from './folders.ts'
import { AUTO_UPDATE_FORMAT, FOLDERS_FORMAT } from './hub.ts'

// A group: its name (not its key: a rename moves nothing), its env and MCP servers for its hosts (settings.group), the
// folders its hosts share (protocol/folders.ts) by their names.
export type HostGroup = {
  name: string
  env: NonNullable<DockSettings['env']>
  mcp: NonNullable<HostSettings['mcp']>
  folders?: Record<string, GroupFolder> // none: no key, a 0.10 hostd reads groups.json strictly
  autoUpdate?: AutoUpdate // over every host's, under a host's own; none: every host's
  at: number
}
// groups.json: main, the group of a host that names none; it is never deleted.
export type HostGroups = { main: GroupId; groups: Record<GroupId, HostGroup> }

// A host's group (HostSettings.group, kit.status's): none, or one gone, is main.
export const groupOf = (g: HostGroups, id: GroupId | undefined): GroupId =>
  id && Object.hasOwn(g.groups, id) ? id : g.main
// The folders that a machine takes part in, and its path for each: its group's, and those that name it in own. group
// null: it has none here (a machine that joined a hub by itself).
export const foldersOn = (g: HostGroups, machine: MachineId, group: GroupId | undefined | null) =>
  groupFolders(g).flatMap(({ f, ...x }) =>
    (group !== null && groupOf(g, group) === x.group) || f.own?.[machine] ? [{ ...x, path: folderOn(f, machine) }] : [],
  )
export const groupFolders = (g: HostGroups) =>
  Object.entries(g.groups).flatMap(([id, x]) =>
    Object.entries(x.folders ?? {}).map(([folder, f]) => ({ group: asGroupId(id), folder, f })),
  )
// A kit or a vault entry for a group's hosts. hostd, the client and the mock follow it.
export const onGroup = (groups: readonly GroupId[] | undefined, group: GroupId) => !!groups?.includes(group)
// The name main gets when groups.json is made; a page shows it in the human's language till the human renames it.
export const MAIN_NAME = 'Main'
// groups.json as its first read makes it (hostd and the mock): main alone.
export const firstGroups = (main: GroupId): HostGroups => ({
  main,
  groups: { [main]: { name: MAIN_NAME, env: {}, mcp: {}, at: Date.now() } },
})
// group.put on group id (a new one too): its name, else the old one, else Group; its env, MCP servers and folders
// patched by name, its update rule set or (null) taken out (hostd and the mock). Folders that are too many or that clash are refused.
export function putGroup(
  g: HostGroups,
  id: GroupId,
  p: {
    name?: string
    env?: Readonly<Record<string, string | null>>
    mcp?: Readonly<Record<string, HostGroup['mcp'][string] | null>>
    folders?: Readonly<Record<string, GroupFolder | null>>
    autoUpdate?: AutoUpdate | null
  },
): HostGroups {
  const was = g.groups[id],
    folders = patched(was?.folders ?? {}, p.folders),
    autoUpdate = p.autoUpdate === undefined ? was?.autoUpdate : p.autoUpdate
  if (Object.keys(folders).length > MAX_FOLDERS) throw new Error(`a group holds at most ${MAX_FOLDERS} folders`)
  const now: HostGroup = {
    name: p.name ?? was?.name ?? 'Group',
    env: patched(was?.env ?? {}, p.env),
    mcp: patched(was?.mcp ?? {}, p.mcp),
    ...(Object.keys(folders).length && { folders }),
    ...(autoUpdate && { autoUpdate }),
    at: Date.now(),
  }
  const next = { ...g, groups: { ...g.groups, [id]: now } }
  if (p.folders) noFolderClash(next)
  return next
}
// The library format that groups.json takes (LibraryState.needs): none, any hostd reads it.
export const groupsNeed = (g: HostGroups) =>
  Object.values(g.groups).some((x) => x.autoUpdate) ? AUTO_UPDATE_FORMAT : groupsHold(g) ? FOLDERS_FORMAT : undefined
// What counts as kept in a library (LibraryState.holds): folders. An update rule stays with the groups, as their env.
export const groupsHold = (g: HostGroups) => Object.values(g.groups).some((x) => x.folders)
// A library started again empty, or one a copy with no groups lands on: its groups stay, their folders go (hostd and
// the mock). Left there, they would count as kept (holds) and sync on. The files on disk stay.
export const withoutFolders = (g: HostGroups): HostGroups => ({
  ...g,
  groups: Object.fromEntries(Object.entries(g.groups).map(([id, { folders: _, ...x }]) => [id, x])),
})
// An env, mcp or folders patch over a group's: a value sets its name, null takes it out.
function patched<T>(was: Readonly<Record<string, T>>, p: Readonly<Record<string, T | null>> | undefined) {
  const r = { ...was }
  for (const [k, v] of Object.entries(p ?? {}))
    if (v === null) delete r[k]
    else r[k] = v
  return r
}
