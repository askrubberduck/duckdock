// The kits on each host as the library wants them (protocol.ts kit.*): what kit.list assigns the host's group
// (protocol/groups.ts groupOf of kit.status's) against its kit.status, a kit sent (kit.get, relayed blob, kit.apply) where its version differs or wants placing again, dropped
// where the library no longer assigns it. One owner a route: the source's hostd places on itself and its hub's members
// (hostd/hub.ts), a client on the Mac on the rest (kitSyncClient). No timer: a host's connect, its kits notification
// and the library's start a host's run; one run a host at a time, one asked meanwhile runs after it. A kit goes in its
// ready version (one that runs nothing, or approved); without one it waits for the approval. A kit whose file is gone
// stays where it is, and while the library waits for another's (pending) nothing is dropped anywhere. First, the
// host's automations (automation.sync), last its group's env, MCP servers and update rule (settings.group), whole, on
// each run.
import { t as tr } from '../i18n/index.ts'
import {
  type Automation,
  automationOn,
  type GroupId,
  groupOf,
  HostError,
  isKind,
  type LibraryState,
  onGroup,
  type Params,
  readsLibrary,
  reservedSecret,
  type VaultEntry,
} from '../protocol.ts'
import { hubPlaced, kitSource } from './kit-look.ts'
import { type Call, relay } from './move.ts'
import type { Client, ClientUpdate, HostState } from './types.ts'

export function kitSync(o: {
  call: Call // any host's, the source's too
  targets: () => string[] // the connected hosts this side places kits on
  source: () => string | null // the library's host; null: none to read now
  log: (s: string) => void
}) {
  const skip = new Set<string>() // refused kind hub: its hub places its kits, till its next connect
  const running = new Set<string>(),
    again = new Set<string>()

  async function once(host: string, src: string) {
    const lib = await o.call(src, 'kit.list', {})
    if (lib.pending) return // the library is not whole here yet: nothing placed, nothing dropped
    const st = await o.call(host, 'kit.status', {})
    const have = new Map(st.kits.map((k) => [k.name, k]))
    const groups = await o.call(src, 'group.list', {})
    const group = groupOf(groups, st.group)
    // before the kits, whose installs take long: «Run now» right after a save runs what was saved
    await automations(host, src, group).catch(refused(`automations on ${host}`, host))
    // before the kits too: a kit's install.sh runs with its secrets. Its failure keeps no kit off
    await vault(host, src, group).catch(refused(`vault on ${host}`, host))
    for (const k of lib.kits) {
      if (skip.has(host)) return
      const r = k.ready
      if (k.missing || !onGroup(k.groups, group) || !r) continue
      const h = have.get(k.name)
      if (h && h.version === r.version && !h.redo) continue
      await (async () => {
        const b = await o.call(src, 'kit.get', { name: k.name })
        const moved = await relay(o.call, src, host, b, k.name, () => {})
        await o.call(host, 'kit.apply', { name: k.name, version: r.version, exec: r.exec, token: moved.token })
        o.log(`kit ${k.name} ${r.version.slice(0, 4)} on ${host}`)
      })().catch(refused(`kit ${k.name} on ${host}`, host)) // the next kit still goes
    }
    for (const kit of have.keys()) {
      if (skip.has(host)) return
      if (lib.kits.some((k) => k.name === kit && onGroup(k.groups, group))) continue
      await o
        .call(host, 'kit.drop', { name: kit })
        .then(() => o.log(`kit ${kit} off ${host}`), refused(`kit ${kit} off ${host}`, host))
    }
    if (skip.has(host)) return
    const { env, mcp, autoUpdate } = groups.groups[group]!
    await o
      .call(host, 'settings.group', { env, mcp, ...(autoUpdate && { autoUpdate }) })
      .catch(refused(`group settings on ${host}`, host))
  }
  async function automations(host: string, src: string, group: GroupId) {
    try {
      const all = (await o.call(src, 'automation.list', {})).automations,
        { id } = await o.call(host, 'library.state', {})
      const mine = all.filter((a) => automationOn(a, id, group)),
        old = mine.filter(({ action: x }) => !('host' in x) && !(x.kind === 'chat' && x.sandbox))
      const send = (automations: Automation[]) => o.call(host, 'automation.sync', { automations })
      // before 0.15.0 a host knows no other host for them, nor a chat's sandbox: it gets the rest, and the log says why
      await send(mine).catch(async (e) => {
        // before 0.16.0 a host knows no memory, and no pool: its chats start without one, its sandboxes are its own
        const inPool = ({ action: x }: Automation) => (x.kind === 'chat' || x.kind === 'run') && !!x.pool
        const bare = (xs: Automation[]) =>
          xs.map(({ memory: _, ...a }) => {
            const { action: x } = a
            return x.kind === 'chat' || x.kind === 'run' ? { ...a, action: { ...x, pool: undefined } } : a
          })
        if (mine.some((a) => a.memory || inPool(a))) {
          const sent = await send(bare(mine)).then(
            () => true,
            () => false,
          )
          if (sent) throw e
        }
        if (old.length < mine.length) await send(bare(old))
        throw e
      })
    } catch (e) {
      if (!isKind(e, 'unknown_method')) throw e
    }
  }
  // The vault's entries for host: its secrets the host's shared layer, whole, sent where one differs; a file it lacks,
  // or an older one of the vault's own, put; the host's own file (not the vault's, or the vault's changed by hand) left
  // for the human; one the vault put that is no longer the host's, dropped (only while it is still what the vault put).
  async function vault(host: string, src: string, group: GroupId) {
    const mine = (await o.call(src, 'vault.list', {})).entries.filter((e) => onGroup(e.groups, group))
    // an older vault may hold a reserved name: refused there, it would keep the others off
    const secrets = mine.filter((e) => e.kind === 'secret' && !reservedSecret(e.name)),
      files = mine.filter((e) => e.kind === 'file')
    const ask = (files: string[]) => o.call(host, 'vault.state', { secrets: secrets.map((e) => e.name), files })
    let st = await ask(files.map((e) => e.name))
    const gone = st.owned.files.filter((f) => !(f in st.files))
    if (gone.length) st = await ask([...Object.keys(st.files), ...gone])
    if (st.owned.secrets.length !== secrets.length || secrets.some((e) => st.secrets[e.name]?.sha256 !== e.sha256))
      await share(host, src, secrets).catch(refused(`vault secrets on ${host}`, host))
    for (const e of files) {
      const x = st.files[e.name]
      if (!x) continue
      const ours = !!x.ours && x.sha256 === x.ours
      if (ours && x.sha256 === e.sha256 && x.mode === (e.mode ?? 0o600)) continue // as the vault has it
      if (x.sha256 && !ours) continue // the host's own: the human's call (take or keep)
      await (async () => {
        const { value } = await o.call(src, 'vault.get', { id: e.id })
        await o.call(host, 'vault.put', { path: e.name, mode: e.mode ?? 0o600, data: value })
        o.log(`vault ${e.name} on ${host}`)
      })().catch(refused(`vault ${e.name} on ${host}`, host))
    }
    for (const f of st.owned.files) {
      const ours = st.files[f]?.ours
      if (ours && !files.some((e) => e.name === f))
        await o.call(host, 'vault.drop', { path: f, sha256: ours }).catch(refused(`vault ${f} off ${host}`, host))
    }
  }
  // One value not read: nothing sent. A value that the vault lost (kind absent): the host's stays.
  async function share(host: string, src: string, secrets: VaultEntry[]) {
    const values: Record<string, string | null> = {}
    for (const e of secrets)
      try {
        values[e.name] = (await o.call(src, 'vault.get', { id: e.id })).value
      } catch (x) {
        if (!isKind(x, 'absent')) throw x
        values[e.name] = null
      }
    if ((await o.call(src, 'library.state', {})).pending) return // a move began meanwhile: its new source sends them
    await o.call(host, 'vault.secrets', { values })
    o.log(`vault secrets on ${host}`)
  }
  // A host that refuses kind hub joined a hub after this side last looked: left to it.
  const refused = (what: string, host: string) => (e: Error) => {
    if (isKind(e, 'hub')) skip.add(host)
    o.log(`${what}: ${e?.message ?? e}`)
  }
  const ours = (host: string) => o.targets().includes(host) && !skip.has(host)
  function sync(host: string) {
    if (!o.source() || !ours(host)) return
    if (running.has(host)) return void again.add(host)
    running.add(host)
    void (async () => {
      do {
        again.delete(host)
        const src = o.source() // each round: a hub's move between two
        if (!src) break
        await once(host, src).catch((e: Error) => o.log(`kits on ${host}: ${e?.message ?? e}`))
      } while (again.has(host) && ours(host))
      running.delete(host)
    })()
  }
  // connected: a host just back, which a refusal held off before.
  return { sync, all: () => o.targets().forEach(sync), connected: (host: string) => void skip.delete(host) }
}

// The vault's file over the host's own (the human's Replace), by the sha256 seen there: on a hub's member through its
// hub, else by this client.
export async function takeFile(call: Call, src: string, h: HostState, e: VaultEntry, seen: string) {
  if (hubPlaced(h)) return call(src, 'vault.take', { id: e.id, host: h.name, seen })
  const { value } = await call(src, 'vault.get', { id: e.id })
  return call(h.name, 'vault.put', { path: e.name, mode: e.mode ?? 0o600, data: value, over: seen })
}

// Before a library moves from lib to host's: refused where host does not read what it holds (the source's hostd refuses
// the freeze too, library-marks.ts). It moves once host has this build.
export function canTake(lib: LibraryState, there: LibraryState, host: string) {
  if (!readsLibrary(there.format, lib.needs)) throw new HostError('refused', tr('kits.upgrade', { host }))
}
export const stateAt = (call: Call, host: string) => call(host, 'library.state', {})

const scan = (call: Call, hosts: string[]) =>
  Promise.all(hosts.map(async (h) => ({ h, s: await stateAt(call, h).catch(() => null) })))

// The library from its old source to the new one (a hub's move, run again till it holds): the old one frozen, its
// snapshot relayed in place of the new one's, then its vault erased. Two clients may run it at once, and from may be
// another computer for each ("local"): the libraries' ids and the move's decide, here and in hostd (library-marks.ts).
// One that waits for a source it names by id, frozen for this move no more: the move was stopped, and stays stopped.
export async function moveLibrary(call: Call, from: string, to: string) {
  const t = await stateAt(call, to),
    f = await stateAt(call, from),
    waits = t.pending && !t.frozen
  if (t.id === f.id) {
    // one machine under two names: its library is here already
    if (waits)
      await call(to, 'kit.pending', {
        from: t.pending!,
        ...(t.pendingId && { id: t.pendingId }),
        ...(t.move && { move: t.move }),
        op: 'lift',
      })
    return
  }
  if (waits && t.move) {
    if (t.pendingId ? t.pendingId !== f.id : t.pending !== from || from === 'local') return
    if (t.pendingId && !(f.frozen && f.move === t.move))
      return void (await call(to, 'kit.pending', { from, id: f.id, move: t.move, op: 'cancel' }))
    if (!t.pendingId) {
      canTake(f, t, to)
      // frozen first: another client takes one named and not frozen for a stopped move
      await call(from, 'kit.pending', {
        from: to,
        id: t.id,
        move: t.move,
        self: f.id,
        op: 'freeze',
        format: t.format,
      })
      await call(to, 'kit.pending', { from, id: f.id, move: t.move })
    }
    const b = await call(from, 'library.export', { self: f.id })
    const moved = await relay(call, from, to, b, 'kit library', () => {})
    await call(to, 'library.import', { token: moved.token })
  }
  const w = (await stateAt(call, to)).wipe?.find((x) => x.id === f.id)
  if (w) await wipeOld(call, to, { ...w, host: from })
}
// An old source's vault erased, off the source's list once it is. One opened again (Stop the move) keeps its own, and
// leaves the list too. Another library under its name: left on the list.
export async function wipeOld(call: Call, source: string, w: { host: string; id: string; move: string }) {
  const s = await stateAt(call, w.host)
  if (s.id !== w.id) return
  if (s.frozen && s.move === w.move) await call(w.host, 'library.wipe', { self: w.id, move: w.move })
  await call(source, 'library.wiped', { id: w.id })
}

// What the human may have to settle, src the source as this client sees it ('': not known). stuck: a frozen library
// whose copy did not land as far as the hosts here say: what Stop the move opens again (dead: its target does not
// answer). other: refused, the host a move was refused to as both hold (hub-domain.ts), while both still do; settled:
// they answer and do not.
export type Stuck = { host: string; id: string; to: string; toId: string; move: string; dead: boolean }
export type Moves = { stuck: Stuck | null; other: string | null }
export async function stuckLibrary(call: Call, hosts: string[], src: string, refused: string | null) {
  const states = await scan(call, hosts)
  let stuck: Stuck | null = null
  for (const { h, s } of states) {
    if (stuck || !s?.frozen || s.wiped || !s.pending || !s.pendingId || !s.move) continue
    if (states.some((x) => x.s?.wipe?.some((w) => w.move === s.move))) continue // landed: its wipe is due
    const dead = !states.some((x) => x.s?.id === s.pendingId)
    stuck = { host: h, id: s.id, to: s.pending, toId: s.pendingId, move: s.move, dead }
  }
  const at = states.find((x) => x.h === src)?.s
  const to = states.find((x) => x.h === refused)?.s
  const both = !!at?.holds && !at.pending && !!to?.holds && !to.pending && to.id !== at.id
  return { stuck, other: both ? refused : null, settled: !!at && !!to && !both }
}
// Its waiting target first: a late import there is refused. One that does not answer: only as the human confirmed (x.dead).
export async function unfreeze(call: Call, hosts: string[], src: string, x: Stuck) {
  const states = await scan(call, hosts)
  const t = states.find((y) => y.s?.id === x.toId)
  if (!t && !x.dead) throw new HostError('stale', `${x.to} does not answer now; look again`)
  if (states.some((y) => y.s?.wipe?.some((w) => w.move === x.move)))
    throw new Error(`the copy is on ${x.to} already: the move is done`)
  for (const y of states)
    if (y.s?.pending && !y.s.frozen && (y === t || y.h === src))
      await call(y.h, 'kit.pending', {
        from: x.host,
        id: x.id,
        ...(y.s.move && { move: y.s.move }),
        op: 'cancel',
      })
  await call(x.host, 'kit.pending', { from: x.to, move: x.move, op: 'unfreeze' })
}

// The Mac's route: every connected host but the hub and its members (the hub places their kits), from the source.
// A library that waits for another's (pending) gets its copy once that host is connected, and an old source still to be
// wiped is wiped then.
// off: the hosts turned off in duckdock (prefs.ts readOff), which the client does not list.
export function kitSyncClient(o: { client: Client; log: (s: string) => void; off?: () => string[] }) {
  const c = o.client
  const src = () => {
    const s = kitSource(c.hosts())
    return s && c.hosts().find((h) => h.name === s)?.connected ? s : null
  }
  const mine = (h: HostState) => h.connected && !h.member?.name && !h.hub?.length
  const s = kitSync({
    call: (h, m, p) => c.call(h, m, p),
    targets: () =>
      c
        .hosts()
        .filter(mine)
        .map((h) => h.name),
    source: src,
    log: o.log,
  })
  const call: Call = (h, m, p) => c.call(h, m, p)
  const on = (name: string) => !!c.hosts().find((h) => h.name === name)?.connected
  const moves = async () => {
    const to = src()
    if (!to) return
    const lib = await stateAt(call, to)
    const from = lib.pending
    if (lib.frozen) return // it moves from here: the new source's side goes on with it
    if (from)
      return !on(from)
        ? undefined
        : moveLibrary(call, from, to).then(
            () => {},
            (e: Error) => o.log(`kit library from ${from}: ${e.message}`),
          )
    for (const h of lib.wipe ?? [])
      if (on(h.host)) await wipeOld(call, to, h).catch((e: Error) => o.log(`vault of ${h.host}: ${e.message}`))
  }
  let moving = false,
    again = false // a host came up meanwhile
  const pending = async () => {
    if (moving) return void (again = true)
    moving = true
    do {
      again = false
      await moves().catch(() => {}) // the source off line
    } while (again)
    moving = false
  }
  // Who the machines are to each other for the folder sync (protocol/rpc-folders.ts): the source is its center and gets
  // the hosts, and local gets the hub that it joins. Told on a change, and again after a reconnect.
  const told = new Map<string, string>()
  const tell = <M extends 'folders.hub' | 'folders.hosts'>(host: string, m: M, p: Params<M>) => {
    const k = `${host}\n${m}`,
      v = JSON.stringify(p)
    if (told.get(k) === v) return
    told.set(k, v)
    c.call(host, m, p).catch((e: Error) => {
      if (told.get(k) === v) told.delete(k) // the next update tries again
      o.log(`folder sync on ${host}: ${e.message}`)
    })
  }
  const folderRoles = () => {
    const hs = c.hosts(),
      center = kitSource(hs),
      local = hs.find((h) => h.name === 'local'),
      off = (o.off?.() ?? []).filter((n) => !on(n))
    for (const k of told.keys()) if (!on(k.split('\n')[0]!)) told.delete(k)
    if (!center) return
    if (on(center))
      tell(center, 'folders.hosts', {
        hosts: [
          ...hs.filter((h) => !off.includes(h.name)).map((h) => ({ host: h.name })),
          ...off.map((host) => ({ host, off: true as const })),
        ].filter((h) => h.host !== center && h.host !== 'local'),
      })
    if (!local?.connected) return
    if (hubPlaced(local) || local.hub?.length) return void told.delete('local\nfolders.hub') // it forgot its hub
    if (center !== 'local') return tell('local', 'folders.hub', { hub: center })
    // At a start the hub may be a host that did not answer yet: "no hub" would then take local out of it.
    if (told.has('local\nfolders.hub') || hs.every((h) => h.connected || h.version))
      tell('local', 'folders.hub', { hub: null })
  }
  const up = new Set<string>(), // connected at the last look
    free = new Set<string>() // of them, no hub's member: one its hub let go is back too
  let was: string | null = null // the source at the last look
  const off = c.on((u: ClientUpdate) => {
    // A host's own kits changed (its settings too: an agent on or off, a dir moved): a redo may be due there.
    if (u.type === 'kits') return u.library ? u.host === src() && (s.all(), void pending()) : s.sync(u.host)
    if (u.type !== 'hosts') return
    if (!u.change) folderRoles()
    const look = (was: Set<string>, now: string[]) => {
      const back = now.filter((h) => !was.has(h))
      was.clear()
      now.forEach((h) => was.add(h))
      return back
    }
    const on = c.hosts().filter((h) => h.connected),
      here = look(
        up,
        on.map((h) => h.name),
      ), // a member too: the old source of a copy that waits may be one
      back = look(
        free,
        on.filter((h) => !hubPlaced(h)).map((h) => h.name),
      )
    back.forEach(s.connected)
    const source = src(),
      moved = source !== was
    was = source
    if (here.length || back.length || moved) void pending()
    if (!back.length && !moved) return
    if (moved) return s.all()
    if (source && back.includes(source)) s.all()
    else back.forEach(s.sync)
  })
  return { stop: off, sync: s.sync }
}
