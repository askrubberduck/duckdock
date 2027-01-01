// Settings › Environment's shared list, for the app and the TUI: the host groups' variables (HostGroup.env) and the
// vault's secrets, each on its groups' hosts, and each one's state on each host. A host's own value of a name acts over
// the shared one. A group's line NAME=${secret:NAME} of a vault secret is that secret's «Into all chats», not a row of
// its own.
import { AGENT_TRAITS } from '../../agents.ts'
import { t } from '../../i18n/index.ts'
import {
  AGENTS,
  type FoundMcp,
  type GroupId,
  groupOf,
  type HostGroups,
  type KitRef,
  secretRef,
  type SettingsView,
  TYPESAFE_KEY,
  type VaultEntry,
  type VaultHostState,
} from '../../protocol.ts'
import { groupList, kitSource, vaultLook, type VaultLook } from '../kits/look.ts'
import { AGENT_NAME, TYPESAFE_NAME } from '../look.ts'
import type { Call } from '../move.ts'
import { readSettings } from '../scope.ts'
import type { Client, ClientUpdate, HostState } from '../types.ts'
import { lacking } from './rules-edit.ts'

// A host's side of the list: its own variables (its layer's env) and the secrets that the shared variables name and it
// lacks (SettingsView.sharedMissing), with the shared variables as it has them (its app layer's env).
export type HostEnv = { env?: Record<string, string>; app?: Record<string, string>; missing?: string[] }
export const hostEnv = (call: Client['call'], host: string): Promise<HostEnv> =>
  readSettings(call, host).then((x) => ({ env: x.host.env, app: x.app?.env, missing: x.sharedMissing }))
type EnvLook = { host: string; l: VaultLook; lacks?: string[] } // lacks: the secrets it misses there
// groups: the groups whose hosts get it (a secret's vault entry's; a variable's, the groups whose env holds it so)
export type EnvRow = {
  name: string
  groups: GroupId[]
  looks: EnvLook[]
}
  // agent: whose key it is, by its name; held: an entry on no group, not sent till the human sends it; taken: a group of
  // the secret holds a variable of its own by the name, so «Into all chats» would replace it; allChats: each of its
  // groups holds its line
  & (
    | { kind: 'secret'; e: VaultEntry; allChats: boolean; agent?: string; held?: true; taken?: true }
    | { kind: 'var'; value: string }
  )

const KEY_OF: Record<string, string> = {
  ...Object.fromEntries(
    AGENTS.flatMap((a) => (AGENT_TRAITS[a].key ? [[AGENT_TRAITS[a].key.secret, AGENT_NAME[a]]] : [])),
  ),
  [TYPESAFE_KEY]: TYPESAFE_NAME,
}

// A variable on a host (group: the host's): off line; not read yet; not its groups'; a secret it names missing there;
// the host's own over it; else as shared.
function varLook(
  name: string,
  h: HostState,
  x: HostEnv | undefined,
  group: GroupId | undefined,
  groups: readonly GroupId[],
): VaultLook {
  if (!h.connected) return { k: 'off' }
  if (!x || !group) return { k: 'pending' }
  if (!groups.includes(group)) return { k: 'none' }
  if (lacking(x.app, x.missing).includes(name)) return { k: 'missing' }
  return { k: x.env && Object.hasOwn(x.env, name) ? 'own' : 'ok' }
}

// groups: group.list of the kits' source; null: not read yet (no variables then). group: each host's (kits/reads.ts
// useHostGroups), none while not read. hosts: the hosts each row's looks cover, none by default.
export function envList({
  group = {},
  hosts = [],
  st = {},
  views = {},
  ...o
}: {
  entries: VaultEntry[]
  groups: HostGroups | null
  group?: Record<string, GroupId>
  hosts?: HostState[]
  st?: Record<string, VaultHostState>
  views?: Record<string, HostEnv>
}): EnvRow[] {
  const g = o.groups
  const env = (id: GroupId) => g?.groups[id]?.env ?? {}
  const secrets = o.entries.filter((e) => e.kind === 'secret')
  const names = new Set(secrets.map((e) => e.name))
  // a variable a name and value, main's first: one row for the groups that hold it so
  const vars = new Map<string, { name: string; value: string; groups: GroupId[] }>()
  for (const { id } of g ? groupList(g) : [])
    for (const [name, value] of Object.entries(env(id))) {
      if (names.has(name) && value === secretRef(name)) continue
      const k = `${name}\0${value}`
      vars.set(k, { name, value, groups: [...(vars.get(k)?.groups ?? []), id] })
    }
  return [
    ...secrets.map((e): EnvRow => {
      const looks = hosts.map((h) => ({ host: h.name, l: vaultLook(e, h, st[h.name], group[h.name]) })),
        // a held one's (on no group): main's, where its «Into all chats» would go
        mine = (e.groups.length || !g ? e.groups : [g.main]).map((id) => env(id)[e.name])
      return {
        kind: 'secret',
        name: e.name,
        groups: e.groups,
        e,
        allChats: mine.length > 0 && mine.every((v) => v === secretRef(e.name)),
        ...(KEY_OF[e.name] && { agent: KEY_OF[e.name] }),
        ...(mine.some((v) => v !== undefined && v !== secretRef(e.name)) && { taken: true as const }),
        looks,
        ...(!e.groups.length && { held: true as const }),
      }
    }),
    ...[...vars.values()].map(({ name, value, groups }): EnvRow => {
      const looks = hosts.map((h): EnvLook => {
        const x = views[h.name],
          l = varLook(name, h, x, group[h.name], groups)
        return l.k === 'missing'
          ? { host: h.name, l, lacks: x!.missing!.filter((n) => value.includes(secretRef(n))) }
          : { host: h.name, l }
      })
      return { kind: 'var', name, value, groups, looks }
    }),
  ]
}

// A host's row in one line: how many shared names it holds its own value of, how many secrets it lacks.
export function hostSum(rows: EnvRow[], host: string) {
  const n = (k: VaultLook['k']) => rows.filter((r) => r.looks.some((x) => x.host === host && x.l.k === k)).length
  return (
    [n('own') && t('env.ownCount', { n: n('own') }), n('missing') && t('env.missingCount', { n: n('missing') })]
      .filter(Boolean)
      .join(' · ') || null
  )
}

// What a frontend may change of the shared list. copy: dock.json here is a moved panel's copy (all of it read-only,
// hosts/conn.ts refuses the vault's and the groups' writes too); remote: a paired device, which replaces a secret's value
// and no more (serve denies it dock.json and the vault's values).
export const envCan = (o: { copy: boolean; remote: boolean }) => ({
  vars: !o.copy && !o.remote, // a group's env: a variable, «Into all chats»
  secrets: !o.copy, // add a secret, replace its value
  remove: !o.copy && !o.remote,
})
// What a shared row takes beside envCan's (and its delete). A held secret is on no host: only its send, no new value,
// no host's own value of it, no «Into all chats».
export const rowCan = (r: EnvRow) => {
  const held = r.kind === 'secret' && !!r.held
  return { send: held, replace: !held, own: !held, allChats: r.kind === 'secret' && !held && !r.taken }
}

// A host's tab's one list: each shared name of its group (from 'group': the group's value; 'over': the host's own value
// over it), then the host's own names. A kind and a name are one row, as envList's: a secret and a variable of one name
// (GH_TOKEN=${secret:GH_TOKEN}) are two. A held secret is on no host; a vault copy (secret.list's from 'vault') is the
// shared one, not an own row. value: a variable's, as it acts. group: none while it is not known (its own names alone
// then; its group's join once it is).
export type HostRow = { name: string; kind: 'var' | 'secret'; from: 'group' | 'over' | 'own'; value?: string }
export const hostRowId = (r: Pick<HostRow, 'kind' | 'name'>) => `${r.kind}/${r.name}`
export function hostRows(
  shared: EnvRow[],
  group: GroupId | undefined,
  env: Record<string, string>,
  secrets: readonly { name: string; from?: 'vault' }[],
): HostRow[] {
  const own = new Set(secrets.filter((x) => x.from !== 'vault').map((x) => x.name))
  const rows = new Map<string, HostRow>()
  const put = (r: HostRow) => rows.has(hostRowId(r)) || rows.set(hostRowId(r), r)
  for (const r of shared) {
    if (!rowCan(r).own || !group || !r.groups.includes(group)) continue
    const over = r.kind === 'var' ? Object.hasOwn(env, r.name) : own.has(r.name)
    put({
      name: r.name,
      kind: r.kind,
      from: over ? 'over' : 'group',
      ...(r.kind === 'var' && { value: over ? env[r.name] : r.value }),
    })
  }
  for (const [name, value] of Object.entries(env)) put({ name, kind: 'var', from: 'own', value })
  for (const name of own) put({ name, kind: 'secret', from: 'own' })
  return [...rows.values()]
}

// The kits' source does not answer, and a host is its member.
export const sourceDown = (hosts: HostState[]) => {
  const src = kitSource(hosts)
  return !!src && hosts.some((h) => h.member?.name === src) && !hosts.some((x) => x.name === src && x.connected)
}
// The source is down, and host is its member with the shared copy: only then may the host's copy go (hostd refuses it
// otherwise; the source sends it again when it answers).
export const canDropCopy = (h: HostState, l: VaultLook, hosts: HostState[]) =>
  sourceDown(hosts) && h.connected && h.member?.name === kitSource(hosts) && l.k === 'ok'

// The writes, one place for both frontends. A variable goes to a group's env (group.put, by name), main's by default.
const src = () => {
  const s = kitSource()
  if (!s) throw new Error(t('kits.sourceUnknown'))
  return s
}
// name's line in each group's env (null: out); groups: main when none is named
async function putEnv(call: Call, name: string, value: string | null, groups?: readonly GroupId[]) {
  const ids = groups?.length ? groups : [(await call(src(), 'group.list', {})).main]
  for (const id of ids) await call(src(), 'group.put', { id, env: { [name]: value } })
}
export const envWrite = (call: Call) => ({
  setVar: (name: string, value: string | null, groups?: readonly GroupId[]) => putEnv(call, name, value, groups),
  // a secret's line into the groups that get it (r.groups; main for a held one)
  allChats: (name: string, on: boolean, groups?: readonly GroupId[]) =>
    putEnv(call, name, on ? secretRef(name) : null, groups),
  setSecret: (name: string, value: string) => call(src(), 'vault.set', { kind: 'secret', name, value }), // a held one stays held
  send: async (name: string) =>
    call(src(), 'vault.set', { kind: 'secret', name, groups: [(await call(src(), 'group.list', {})).main] }),
  // a row into the groups named: a variable's line moves, a secret's entry and its «Into all chats» lines go along
  setGroups: async (r: EnvRow, groups: GroupId[]) => {
    const add = groups.filter((x) => !r.groups.includes(x)),
      out = r.groups.filter((x) => !groups.includes(x))
    if (r.kind === 'secret') await call(src(), 'vault.set', { kind: 'secret', name: r.name, groups })
    const line = r.kind === 'var' ? r.value : r.allChats ? secretRef(r.name) : null
    if (line === null) return
    if (add.length) await putEnv(call, r.name, line, add)
    if (out.length) await putEnv(call, r.name, null, out)
  },
  // its «Into all chats» lines go with it, if the groups may be changed here (vars: envCan's)
  removeSecret: async (r: EnvRow & { kind: 'secret' }, vars: boolean) => {
    await call(src(), 'vault.delete', { id: r.e.id })
    if (vars && r.allChats) await putEnv(call, r.name, null, r.groups)
  },
  dropCopy: (host: string, name: string) => call(host, 'secret.delete', { name }),
})

// Settings › MCP Relay's groups' servers (HostGroup.mcp), one row a name with the groups that hold it, its server
// main's, else the first group's. ponytail: a name with two servers in two groups shows one; the group pages hold the
// rest.
type McpServer = HostGroups['groups'][GroupId]['mcp'][string]
export function groupMcp(g: HostGroups) {
  const rows = new Map<string, { def: McpServer; groups: GroupId[] }>()
  for (const { id } of groupList(g))
    for (const [n, def] of Object.entries(g.groups[id]!.mcp)) {
      const r = rows.get(n)
      if (r) r.groups.push(id)
      else rows.set(n, { def, groups: [id] })
    }
  return rows
}
// Many hosts' lists as one: a row a key, its first item, all its items, and the hosts that have one, in their order.
function mergeHosts<T>(perHost: readonly (readonly [string, readonly T[]])[], key: (x: T) => string) {
  const rows = new Map<string, { x: T; all: T[]; hosts: string[] }>()
  for (const [host, xs] of perHost)
    for (const x of xs) {
      const r = rows.get(key(x))
      if (!r) rows.set(key(x), { x, all: [x], hosts: [host] })
      else (r.all.push(x), r.hosts.includes(host) || r.hosts.push(host))
    }
  return [...rows.values()]
}

// Where a relay server is set: its groups (group.put), a host's own layer (settings.setHost), a kit (read-only here).
// A group's with no groups known (group.list not read yet) is read-only too: a save would reach no group.
export type McpFrom = { k: 'group'; groups: GroupId[] } | { k: 'host'; host: string } | { k: 'kit'; kit: KitRef }
export const mcpEditable = (f: McpFrom, groups: boolean): f is Exclude<McpFrom, { k: 'kit' }> =>
  f.k === 'host' || (f.k === 'group' && groups && f.groups.length > 0)
// Settings › MCP Relay's table: a row a name and definition, as an agent sees it: one name on several hosts is one
// server; a host's own other definition of it is its own row. hosts: those that run it; via: a hub's members, whose
// chats the hub serves it to (mcp.offer); missing: each host's secrets that it lacks there (SettingsView.mcpMissing).
// A group's server no connected host has yet still has its row.
export type RelayRow = {
  name: string
  def: McpServer
  from: McpFrom[]
  hosts: string[]
  via: { host: string; hub: string }[]
  missing: { host: string; names: string[] }[]
}
export function relayRows(
  g: HostGroups | null,
  views: readonly (readonly [string, SettingsView])[],
  hubs: Readonly<Record<string, readonly string[]>> = {}, // a hub's members, by hub (HostState.hub)
): RelayRow[] {
  const gs = g ? groupMcp(g) : new Map<string, { def: McpServer; groups: GroupId[] }>()
  type It = { name: string; def: McpServer; from: McpFrom }
  const of = (name: string): McpFrom => ({ k: 'group', groups: gs.get(name)?.groups ?? [] })
  const key = (x: It) =>
    JSON.stringify([x.name, x.def.command, x.def.args ?? [], Object.entries(x.def.env ?? {}).sort(), x.def.repos])
  const rows = mergeHosts<It>(
    [
      ['', [...gs].map(([name, r]) => ({ name, def: r.def, from: of(name) }))],
      ...views.map(([host, v]): [string, It[]] => [
        host,
        [
          ...Object.entries(v.app?.mcp ?? {}).map(([name, def]) => ({ name, def, from: of(name) })),
          ...Object.entries(v.host.mcp ?? {}).map(([name, def]): It => ({ name, def, from: { k: 'host', host } })),
          ...Object.entries(v.kitMcp ?? {}).map(([name, { kit, ...def }]): It => ({
            name,
            def,
            from: { k: 'kit', kit },
          })),
        ],
      ]),
    ],
    key,
  )
  const fromKey = (f: McpFrom) => (f.k === 'group' ? 'group' : f.k === 'host' ? `host/${f.host}` : `kit/${f.kit.name}`)
  return rows.map((r) => {
    const hosts = r.hosts.filter(Boolean) // '': the groups' own list, no host
    return {
      name: r.x.name,
      def: r.x.def,
      from: [...new Map(r.all.map((x) => [fromKey(x.from), x.from])).values()],
      hosts,
      via: hosts.flatMap((hub) => (hubs[hub] ?? []).filter((m) => !hosts.includes(m)).map((host) => ({ host, hub }))),
      missing: views.flatMap(([host, v]) => {
        const names = hosts.includes(host) && v.mcpMissing?.[r.x.name]
        return names ? [{ host, names }] : []
      }),
    }
  })
}
// The agents' own servers on every host (mcp.found, redacted there), a row a server: one server on two hosts is one
// row; one command under two names (two accounts), or with other env, two.
export const foundRows = (perHost: readonly (readonly [string, readonly FoundMcp[]])[]) =>
  mergeHosts(perHost, (x) => JSON.stringify([x.name, x.command, x.args ?? [], Object.entries(x.env ?? {}).sort()])).map(
    (r) => ({
      ...r.x,
      hosts: r.hosts,
      agents: [...new Set(r.all.map((x) => x.agent))],
    }),
  )

// The agents' own servers as their switches show them. on: it starts in a chat of one of its hosts at least; relayed: the
// relay gives each chat on its hosts a server of the name, which takes its place (no switch).
export const ownRows = (
  found: ReturnType<typeof foundRows>,
  offOn: (host: string) => readonly string[] | undefined,
  relayed: (host: string, name: string) => boolean,
) =>
  found.map((r) => ({
    ...r,
    on: r.hosts.some((h) => !offOn(h)?.includes(r.name)),
    relayed: r.hosts.every((h) => relayed(h, r.name)),
  }))
// A server's switch on one host, as settings.setHost's patch.
export const mcpOffPatch = (off: readonly string[] | undefined, name: string, on: boolean) => {
  const rest = (off ?? []).filter((n) => n !== name)
  const next = on ? rest : [...rest, name]
  return { mcpOff: next.length ? next : null }
}

// A server into its groups, by name (group.put patches), and out of the groups it left; was: its name and groups before
// (a rename takes the old name out). def null: out of was's groups.
export async function putMcp(
  call: Call,
  name: string,
  def: McpServer | null,
  groups: readonly GroupId[],
  was?: { name: string; groups: readonly GroupId[] },
) {
  const ids = new Set([...(was?.groups ?? []), ...groups])
  if (!ids.size || (def && !groups.length)) throw new Error(t('mcp.noGroup')) // never a save that reaches none
  for (const id of ids) {
    const on = def !== null && groups.includes(id)
    const mcp: Record<string, McpServer | null> = {
      ...(was && (was.name !== name || !on) && { [was.name]: null }),
      ...(on && { [name]: def }),
    }
    if (Object.keys(mcp).length) await call(src(), 'group.put', { id, mcp })
  }
}

// An agent's key (and TypeSafe's): for all hosts into the vault, over which this host's own one would act, so the own
// one goes, but only once the host holds the shared copy (vault.state): till then it is checked on each of the host's
// kits notifications. An own value saved since, or a shared value from another save, keeps it; a later save for all hosts
// takes the wait over (one for each host and name). For this host, the host's own secret.
const pending = new Map<string, () => unknown>()
export async function saveKey(
  call: Call,
  on: (fn: (u: ClientUpdate) => void) => () => unknown,
  host: string,
  name: string,
  value: string,
  all: boolean,
) {
  const key = `${host}/${name}`
  pending.get(key)?.()
  if (!all) return call(host, 'secret.set', { name, value })
  const shared = async () => (await call(host, 'vault.state', { secrets: [name], files: [] })).secrets[name]?.sha256
  const ownAt = async () =>
    (await call(host, 'secret.list', {})).find((x) => x.name === name && x.from !== 'vault')?.updatedAt
  const was = await shared() // '': none there yet
  // an entry there keeps its groups (none sent); a new one goes to the host's group
  const there = (await call(src(), 'vault.list', {})).entries.some((e) => e.kind === 'secret' && e.name === name)
  const e = await call(src(), 'vault.set', {
    kind: 'secret',
    name,
    value,
    ...(!there && {
      groups: [groupOf(await call(src(), 'group.list', {}), (await call(host, 'kit.status', {})).group)],
    }),
  })
  const at = await ownAt()
  if (at === undefined) return
  let done = false
  const stop = () => {
    done = true
    off()
    if (pending.get(key) === stop) pending.delete(key)
  }
  const drop = async () => {
    if (done) return
    const sha = await shared(),
      now = await ownAt()
    if (done || (sha !== e.sha256 && sha === was && now === at)) return // the copy from before the save still there
    stop()
    if (sha === e.sha256 && now === at) await call(host, 'secret.delete', { name })
  }
  const off = on((u) => void (u.type === 'kits' && u.host === host && drop().catch(() => {})))
  pending.set(key, stop)
  await drop()
}
