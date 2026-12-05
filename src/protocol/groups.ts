// Host groups on the kits' source (groups.json beside kits.json, hostd/kit-library.ts). Kits, vault entries, and the
// shared env and MCP servers go to a group; a host takes its group's (HostSettings.group). Free of zod and node
// imports: the app bundles it.
import type { DockSettings, GroupId, HostSettings } from '../settings-schema.ts'

// A group: its name (not its key: a rename moves nothing), its env and MCP servers for its hosts (settings.group).
export type HostGroup = {
  name: string
  env: NonNullable<DockSettings['env']>
  mcp: NonNullable<HostSettings['mcp']>
  at: number
}
// groups.json: main, the group of a host that names none; it is never deleted.
export type HostGroups = { main: GroupId; groups: Record<GroupId, HostGroup> }

// A host's group (HostSettings.group, kit.status's): none, or one gone, is main.
export const groupOf = (g: HostGroups, id: GroupId | undefined): GroupId =>
  id && Object.hasOwn(g.groups, id) ? id : g.main
// A kit or a vault entry for a group's hosts. hostd, the client and the mock follow it.
export const onGroup = (groups: readonly GroupId[] | undefined, group: GroupId) => !!groups?.includes(group)
// The name main gets when groups.json is made; a page shows it in the human's language till the human renames it.
export const MAIN_NAME = 'Main'
// groups.json as its first read makes it (hostd and the mock): main alone.
export const firstGroups = (main: GroupId): HostGroups => ({
  main,
  groups: { [main]: { name: MAIN_NAME, env: {}, mcp: {}, at: Date.now() } },
})
// group.put over a group (was: none for a new one): its name, else the old one, else Group; its env and MCP servers
// patched by name (hostd and the mock).
export const putGroup = (
  was: HostGroup | undefined,
  p: {
    name?: string
    env?: Readonly<Record<string, string | null>>
    mcp?: Readonly<Record<string, HostGroup['mcp'][string] | null>>
  },
): HostGroup => ({
  name: p.name ?? was?.name ?? 'Group',
  env: patched(was?.env ?? {}, p.env),
  mcp: patched(was?.mcp ?? {}, p.mcp),
  at: Date.now(),
})
// An env or mcp patch over a group's: a value sets its name, null takes it out.
export function patched<T>(was: Readonly<Record<string, T>>, p: Readonly<Record<string, T | null>> | undefined) {
  const r = { ...was }
  for (const [k, v] of Object.entries(p ?? {}))
    if (v === null) delete r[k]
    else r[k] = v
  return r
}
