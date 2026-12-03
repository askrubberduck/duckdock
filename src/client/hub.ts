// Makes a host the dock's hub (hostd/hub.ts): each member's Host block as this client's ssh resolves it, with the host
// keys this client already trusts for it, then the hub's key in each member's authorized_keys, restricted to the bridge.
import { runFile } from '../hostd/proc.ts'
import type { Method, Params, Result } from '../protocol.ts'
import { ssh } from './deploy.ts'
import { remoteBin } from './hosts.ts'
import { kitSource } from './kit-look.ts'
import { copyLibrary } from './kit-sync.ts'
import { readOff } from './prefs.ts'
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
// One turned off here that is in a hub already stays in: the hub serves it on.
export const membersOf = (hosts: Pick<HostState, 'name' | 'hub'>[], hub: string, off = readOff()) =>
  [
    ...new Set([...hosts.map((h) => h.name), ...hosts.flatMap((h) => h.hub ?? []).filter((n) => off.includes(n))]),
  ].filter((n) => n !== hub && n !== 'local')

// The dock's hub and its members, as the hosts' host.info says; none: no hub.
export const hubIn = (hosts: Pick<HostState, 'name' | 'hub'>[]) => {
  const h = hosts.find((x) => x.hub?.length)
  return h?.hub && { name: h.name, members: h.hub }
}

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

// hub: the dock's hub from now on (null: none), in a new epoch: the hosts' greatest + 1 (protocol.ts hubJoins: a
// member takes the new hub's join, and an old hub's, in an older epoch, never again). The new one is set up first.
// Then each other hub lets go of its members in that epoch (hub.set without them: each gets hub.leave). One the new
// hub could not set up stays with its hub, in the new epoch too. An old hub that cannot (offline) is named in the
// error, the new hub stays.
// The kit library goes with the hub (its source, kit-look.ts kitSource): the new source is marked pending first, so
// no kit is dropped while it is empty; once the hub moved, the old one's snapshot replaces it. An old source off line:
// kit-sync copies it at its next connect.
// A hub without a member is none, so its library would have no source: refused before anything moves.
export async function moveHub(
  call: Call,
  hosts: Pick<HostState, 'name' | 'hub' | 'member'>[],
  hub: string | null,
  check = checkMembers,
) {
  const members = hub ? membersOf(hosts, hub) : []
  if (hub) {
    const can = await check(members)
    if (!can.some((m) => m.ok))
      throw new Error(
        [
          `${hub} cannot be the hub: no other host can be its member`,
          ...can.flatMap((m) => ('why' in m ? [`${m.name}: ${m.why}`] : [])),
        ].join('; '),
      )
  }
  const epoch = 1 + Math.max(0, ...hosts.map((h) => h.member?.epoch ?? 0))
  const was = kitSource(hosts),
    to = hub ?? 'local'
  // the old source not known (out of view): the new one waits; its Start again empties it
  if (was !== to) await call(to, 'kit.pending', { from: was ?? 'unknown' })
  const out = hub ? await setHub(call, hub, members, epoch) : []
  const left: string[] = []
  for (const h of hosts)
    if (h.hub?.length && h.name !== hub)
      await setHub(
        call,
        h.name,
        h.hub.filter((n) => out.some((x) => x.name === n)),
        epoch,
      ).catch((e: Error) => left.push(`${h.name}: ${e.message}`))
  const why = [
    ...(out.length ? [`hub members not set up: ${out.map((x) => x.why).join('; ')}`] : []),
    ...(left.length ? [`still a hub: ${left.join('; ')}`] : []),
  ]
  if (was && was !== to) await copyLibrary(call, was, to).catch(() => {}) // the old source off line: copied at its connect
  if (why.length) throw new Error(why.join('. '))
}

// members: the hosts the hub connects to (not the hub, not "local"); none: hub stops being one. Throws when the hub
// itself could not be set; resolves to the members that cannot be one, or whose key could not be added, with why: the
// others are set up, and the hub joins each at its connection.
export async function setHub(call: Call, hub: string, members: string[], epoch: number) {
  const got = await Promise.allSettled(members.map(memberOf))
  const failed = got.flatMap((g, i) =>
    g.status === 'rejected' ? [{ name: members[i]!, why: String((g.reason as Error)?.message ?? g.reason) }] : [],
  )
  const ok = members.filter((_, i) => got[i]!.status === 'fulfilled')
  const ms = got.flatMap((g) => (g.status === 'fulfilled' ? [g.value] : []))
  const { key } = await call(hub, 'hub.set', { members: ms, epoch, self: hub })
  if (ok.length && !KEY.test(key)) throw new Error(`${hub} gave no usable hub key`)
  for (const m of ok) {
    const line = `restrict,command="${remoteBin(m)} hostd --bridge" ${key}\n`
    const r = await runFile([...ssh(), m, ADD_KEY], { stdin: line, timeoutMs: 15_000 })
    if (r.code !== 0) failed.push({ name: m, why: `${m}: ${r.stderr.trim() || `exit ${r.code}`}` })
  }
  return failed
}
