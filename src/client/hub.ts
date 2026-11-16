// Makes a host the dock's hub (hostd/hub.ts): each member's Host block as this client's ssh resolves it, with the host
// keys this client already trusts for it, then the hub's key in each member's authorized_keys, restricted to the bridge.
import { runFile } from '../hostd/proc.ts'
import type { Method, Params, Result } from '../protocol.ts'
import { ssh } from './deploy.ts'
import { remoteBin } from './hosts.ts'
import { resolved } from './sshconfig.ts'
import type { HostState } from './types.ts'

type Call = <M extends Method>(host: string, method: M, params: Params<M>) => Promise<Result<M>>

// Appends the line read from stdin unless the file has it, on a line of its own (a last line without its newline
// would swallow it, or break the key before it). No key text in the remote shell command.
export const ADD_KEY =
  'umask 077; mkdir -p ~/.ssh; f=~/.ssh/authorized_keys; touch "$f"; read -r k; grep -qxF "$k" "$f" && exit 0; [ -s "$f" ] && [ -n "$(tail -c1 "$f")" ] && echo >> "$f"; printf "%s\\n" "$k" >> "$f"'
const KEY = /^ssh-ed25519 [A-Za-z0-9+/]+=* duckdock-hub$/

async function memberOf(m: string) {
  const g = await runFile([...ssh(), '-G', m], { timeoutMs: 10_000 })
  if (g.code !== 0) throw new Error(`${m}: ssh cannot resolve it`)
  const r = resolved(g.stdout)
  if (r.jump || /^proxycommand (?!none$)/m.test(g.stdout))
    throw new Error(`${m}: a host behind ProxyJump or ProxyCommand cannot be a hub member`)
  if (!r.hostname) throw new Error(`${m}: ssh gives no HostName`)
  const name = r.port === 22 ? r.hostname : `[${r.hostname}]:${r.port}`
  const k = await runFile(['ssh-keygen', '-F', name], { timeoutMs: 10_000 })
  const known = k.stdout
    .split('\n')
    .filter((l) => l.trim() && !l.startsWith('#'))
    .join('\n')
  if (!known) throw new Error(`${m}: no known host key for ${name}; connect to it with ssh from here once`)
  const block = [
    `Host ${m}`,
    `  HostName ${r.hostname}`,
    ...(r.user ? [`  User ${r.user}`] : []),
    ...(r.port === 22 ? [] : [`  Port ${r.port}`]),
    `  #duckdock bin=${remoteBin(m)}`,
  ].join('\n')
  return { block, known }
}

// The hosts a hub connects to: every other remote one ("local", the client's machine, is none).
export const membersOf = (hosts: Pick<HostState, 'name'>[], hub: string) =>
  hosts.map((h) => h.name).filter((n) => n !== hub && n !== 'local')

// Whether each member can be one, before a hub is set (why: what keeps it out).
export const checkMembers = (members: string[]) =>
  Promise.all(
    members.map((m) =>
      memberOf(m).then(
        () => ({ name: m, ok: true as const }),
        (e: Error) => ({ name: m, ok: false as const, why: e.message.replace(`${m}: `, '') }),
      ),
    ),
  )

// hub: the dock's hub from now on (null: none). The new one is set up first: a failure there, or a member it could not
// take, leaves the other hubs as they are (each member keeps its hub). Then each other hub stops; one that cannot
// (offline) is named in the error, the new hub stays.
export async function moveHub(call: Call, hosts: Pick<HostState, 'name' | 'hub'>[], hub: string | null) {
  const out = hub ? await setHub(call, hub, membersOf(hosts, hub)) : []
  if (out.length) throw new Error(`hub members not set up: ${out.join('; ')}; the other hubs are kept`)
  const left: string[] = []
  for (const h of hosts)
    if (h.hub?.length && h.name !== hub)
      await setHub(call, h.name, []).catch((e: Error) => left.push(`${h.name}: ${e.message}`))
  if (left.length) throw new Error(`still a hub: ${left.join('; ')}`)
}

// members: the hosts the hub connects to (not the hub, not "local"); none: hub stops being one. Throws when the hub
// itself could not be set; resolves to the members that cannot be one, whose key could not be added, or that the hub
// could not take, with why: the others are set up and taken. A hub takes its members only in hub.set (protocol.ts
// hubJoins), so it is called again once their keys are in.
export async function setHub(call: Call, hub: string, members: string[]) {
  const got = await Promise.allSettled(members.map(memberOf))
  const failed = got.flatMap((g) => (g.status === 'rejected' ? [String((g.reason as Error)?.message ?? g.reason)] : []))
  const ok = members.filter((_, i) => got[i]!.status === 'fulfilled')
  const ms = got.flatMap((g) => (g.status === 'fulfilled' ? [g.value] : []))
  const { key } = await call(hub, 'hub.set', { members: ms })
  if (ok.length && !KEY.test(key)) throw new Error(`${hub} gave no usable hub key`)
  const keyed: string[] = []
  for (const m of ok) {
    const line = `restrict,command="${remoteBin(m)} hostd --bridge" ${key}\n`
    const r = await runFile([...ssh(), m, ADD_KEY], { stdin: line, timeoutMs: 15_000 })
    if (r.code !== 0) failed.push(`${m}: ${r.stderr.trim() || `exit ${r.code}`}`)
    else keyed.push(m)
  }
  if (keyed.length) {
    const { joined } = await call(hub, 'hub.set', { members: ms })
    for (const m of keyed) if (!joined.includes(m)) failed.push(`${m}: the hub could not take it (is it on line?)`)
  }
  return failed
}
