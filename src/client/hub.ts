// Makes a host the dock's hub (hostd/hub/hub.ts): each member's Host block as this client's ssh resolves it, with the host
// keys this client already trusts for it, then the hub's key in each member's authorized_keys, restricted to the bridge.
import { resolved } from '../lib/sshconfig.ts'
import { runFile } from '../node/proc.ts'
import { HostError, HUB_KEY, isKind } from '../protocol.ts'
import { ssh } from './hosts/deploy.ts'
import { remoteBin, removeAlias, restoreBlock } from './hosts/hosts.ts'
import { kitSource, refuseHub } from './kits/look.ts'
import { canTake, moveLibrary, stateAt, wipeOld } from './kits/sync.ts'
import type { Call } from './move.ts'
import { readOff, writeHubTook } from './prefs.ts'
import type { Client, HostState } from './types.ts'

// Appends the line read from stdin unless the file has it, on a line of its own (a last line without its newline
// would swallow it, or break the key before it). No key text in the remote shell command.
export const ADD_KEY =
  'umask 077; mkdir -p ~/.ssh; f=~/.ssh/authorized_keys; touch "$f"; read -r k; grep -qxF "$k" "$f" && exit 0; [ -s "$f" ] && [ -n "$(tail -c1 "$f")" ] && echo >> "$f"; printf "%s\\n" "$k" >> "$f"'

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
// The kit library goes with the hub (its source, kits/look.ts kitSource). Before the hub is announced, the new source is
// marked as waiting for the old one's library and the old one is frozen, so no other client can bring its own; undone
// if the host refuses. Then kit-sync's moveLibrary copies it and erases the old vault. An old source off line: kit-sync
// does all that at its next connect.
// A copy lands only where nothing is kept. Both hold kits, secrets or folders: refused before anything changes (kind choose). The
// old source holds none: the new one's own library serves as it is, nothing is copied or marked. The old source does not
// answer: the same, only as the human confirmed (own); else refused too, HostError.host names that source.
// A new source begins its folders' sync with no history. So a machine that is behind may bring a deleted file back, or
// have a conflict: refused before anything changes (kind behind), unless the human confirmed (behind).
// Refused while the source itself waits for its copy: moving on would copy an empty vault. A move that stopped half
// way goes on, one the human stopped goes back to the library it was for.
// A hub without a member is none, so its library would have no source: refused before anything moves.
export async function moveHub(
  call: Call,
  hosts: Pick<HostState, 'name' | 'hub' | 'member'>[],
  hub: string | null,
  own = false,
  check = checkMembers,
  behind = false,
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
  if (!hub && !was) throw new Error('the hub is out of view: where the kit library is, is not known; try again')
  const state = (h: string) => stateAt(call, h)
  const gone = (e: unknown) => isKind(e, 'disconnected')
  const read = (h: string) =>
    state(h).catch((e) => {
      if (h !== 'local' && gone(e)) return null // off line
      throw e
    })
  let src = was,
    lib = src ? await read(src) : null
  for (const _ of hosts) {
    if (!lib?.frozen || !lib.wiped || !lib.pending) break
    // no source: the one its vault moved to is
    const { pending, pendingId } = lib
    const next = await read(pending)
    src = !next || next.id === pendingId ? pending : null // another computer's "local"
    lib = src ? next : null
  }
  let undo = async () => {},
    copy = false
  if (src !== to) {
    let there = await state(to)
    const choose = () =>
      new HostError(
        'choose',
        `both ${src} and ${to} hold kits, secrets, group folders or automations: choose which to keep, and start again on the other (its Kits page)`,
      )
    if (lib?.id === there.id) {
      // one machine under two names: its library stays where it is
    } else if (lib?.frozen) {
      if (lib.pendingId !== there.id)
        throw new Error(`the kit library still moves from ${src} to ${lib.pending}: finish or stop that move first`)
      const move = lib.move!
      const waits = there.pending && !there.frozen && there.move === move
      if (!waits && !there.wipe?.some((w) => w.move === move)) {
        if (there.holds && !there.pending) throw choose()
        await call(to, 'kit.pending', { from: src!, id: lib.id, move })
      }
      copy = true
    } else if (lib?.pending) {
      // back to the library it was for, opened again, or no further
      if (lib.pendingId !== there.id || there.pending)
        throw new Error(`the kit library on ${src} still waits for its copy from ${lib.pending}`)
    } else {
      const old = lib?.wipe?.find((w) => w.id === there.id)
      if (old) {
        await wipeOld(call, src!, { ...old, host: to })
        there = await state(to)
      }
      if (there.holds && !there.pending) {
        if (lib?.holds) throw choose()
        if (!lib && !own)
          throw new HostError(
            'choose',
            `${src ?? 'the old hub'} does not answer, and ${to} holds kits, secrets, group folders or automations: the hosts would get those of ${to}, and lose the others. Nothing is copied`,
            src ?? 'unknown',
          )
      } else {
        if (lib) canTake(lib, there, to)
        if (lib && !behind) await askBehind(call, src!)
        const move = crypto.randomUUID()
        const mark = { from: src ?? 'unknown', ...(lib && { id: lib.id }), ...(src && { move }) }
        await call(to, 'kit.pending', mark)
        undo = async () => void (await call(to, 'kit.pending', { ...mark, op: 'lift' }))
        if (lib) {
          const at = { from: to, id: there.id, move }
          await call(src!, 'kit.pending', { ...at, self: lib.id, op: 'freeze', format: there.format }).catch(
            async (e) => {
              if (!gone(e)) await undo()
              throw e
            },
          )
          const lift = undo
          undo = async () => {
            await lift() // first: a late import is refused
            await call(src!, 'kit.pending', { ...at, op: 'unfreeze' })
          }
        }
        copy = true
      }
    }
  }
  // Only a refusal undoes the marks: after a lost connection the hub may be set, and its library must not look live.
  let refused = false
  const setting: Call = (h, m, p) =>
    call(h, m, p).catch((e) => {
      if (m === 'hub.set' && !gone(e)) refused = true
      throw e
    })
  const out = hub
    ? await setHub(setting, hub, members, epoch).catch(async (e) => {
        if (refused) await undo().catch(() => {})
        throw e
      })
    : []
  const left: string[] = []
  let stays = false // no hub asked for, and the old one refused to stop: it stays the source
  for (const h of hosts)
    if (h.hub?.length && h.name !== hub)
      await setHub(
        call,
        h.name,
        h.hub.filter((n) => out.some((x) => x.name === n)),
        epoch,
      ).catch((e: Error) => {
        left.push(`${h.name}: ${e.message}`)
        if (!hub && h.name === was && !gone(e)) stays = true
      })
  const why = [
    ...(out.length ? [`hub members not set up: ${out.map((x) => x.why).join('; ')}`] : []),
    ...(left.length ? [`still a hub: ${left.join('; ')}`] : []),
  ]
  if (stays) await undo().catch(() => {})
  else if (copy && src) await moveLibrary(call, src, to).catch(() => {}) // the old source off line: at its connect
  if (why.length) throw new Error(why.join('. '))
}

// A question, not a guarantee: a machine may fall behind right after. One that waits for its human has no files yet.
async function askBehind(call: Call, src: string) {
  const { rows } = await call(src, 'folders.status', {})
  const late = rows.filter((r) => !r.center && r.state !== 'synced' && r.state !== 'waiting')
  if (!late.length) return
  // the list alone: moveAsk and the CLI make the question of it, in their own language
  throw new HostError('behind', [...new Set(late.map((r) => `${r.folder} (${r.host ?? r.name})`))].join(', '))
}

// Its hub lets a removed name go and frees its tickets, name on line or not. The other hosts run no commands for it any
// more. Then name, on line, erases the shared secrets' layer (host.forget), and only that. Whether it
// erased; one that answers and does not erase throws.
export async function forgetHost(
  call: Call,
  hosts: Pick<HostState, 'name' | 'connected' | 'hub'>[],
  name: string,
  ms = 10_000,
): Promise<boolean> {
  const late = <T>(h: string, p: Promise<T>) =>
    Promise.race([p, Bun.sleep(ms).then(() => Promise.reject(new Error(`${h}: no answer`)))])
  // a hub off line: the host leaves it by itself
  for (const h of hosts)
    if (h.connected && h.name !== name && h.hub?.includes(name))
      await late(h.name, call(h.name, 'hub.drop', { host: name })).catch(() => {})
  await endAccess((h, m, p) => late(h, call(h, m, p)), hosts, name)
  if (!hosts.find((h) => h.name === name)?.connected) return false
  return late(name, call(name, 'host.forget', {})).then(
    () => true,
    (e: Error) => {
      if (isKind(e, 'disconnected')) return false
      throw new Error(`${name} is removed, but its shared secrets may still be there: ${e.message}`)
    },
  )
}
// The access that the human gave name for its own chats (box.grant). A host off line keeps it: Settings › Containers
// there ends it. name off line: its id is not known, so the name that the grant shows tells it.
async function endAccess(call: Call, hosts: Pick<HostState, 'name' | 'connected'>[], name: string) {
  const on = hosts.filter((h) => h.connected),
    id = on.some((h) => h.name === name) && (await call(name, 'box.pool', {}).catch(() => null))?.machine
  const end = async (h: string) => {
    const from = id ? [id] : (await call(h, 'box.list', {})).from.flatMap((x) => (x.name === name ? [x.machine] : []))
    for (const machine of from) await call(h, 'box.revoke', { machine })
  }
  await Promise.all(on.flatMap((h) => (h.name === name ? [] : [end(h.name).catch(() => {})])))
}
// The human removes name from duckdock (serve, the TUI, the CLI): refused for a hub that answers; erased (forgetHost)
// while it is still in the lists, then unlisted (unlist: the hosts file and its ssh block), then disconnected.
export async function removeHost(
  client: Pick<Client, 'call' | 'hosts' | 'removeHost'>,
  name: string,
  unlist: () => Promise<unknown>,
  log: (s: string) => void,
) {
  refuseHub(client.hosts(), name)
  const done = await forgetHost((h, m, p) => client.call(h, m, p), client.hosts(), name).then(
    (erased) => ({ erased, error: undefined }),
    (error: Error) => ({ erased: false, error }),
  )
  await unlist()
  writeHubTook(name, null, log)
  await client.removeHost(name)
  if (done.error) throw done.error
  return done.erased
}
export const unlistHost = async (name: string) => {
  await removeAlias(name)
  await restoreBlock(name)
}

// members: the hosts the hub connects to (not the hub, not "local"); none: hub stops being one. Throws when the hub
// itself could not be set; resolves to the members that cannot be one, or whose key could not be added, with why: the
// others are set up, and the hub joins each at its connection.
async function setHub(call: Call, hub: string, members: string[], epoch: number) {
  const got = await Promise.allSettled(members.map(memberOf))
  const failed = got.flatMap((g, i) =>
    g.status === 'rejected' ? [{ name: members[i]!, why: String((g.reason as Error)?.message ?? g.reason) }] : [],
  )
  const ok = members.filter((_, i) => got[i]!.status === 'fulfilled')
  const ms = got.flatMap((g) => (g.status === 'fulfilled' ? [g.value] : []))
  const { key } = await call(hub, 'hub.set', { members: ms, epoch, self: hub })
  if (ok.length && !HUB_KEY.test(key)) throw new Error(`${hub} gave no usable hub key`)
  for (const m of ok) {
    const line = `restrict,command="${remoteBin(m)} hostd --bridge" ${key}\n`
    const r = await runFile([...ssh(), m, ADD_KEY], { stdin: line, timeoutMs: 15_000 })
    if (r.code !== 0) failed.push({ name: m, why: `${m}: ${r.stderr.trim() || `exit ${r.code}`}` })
  }
  return failed
}
