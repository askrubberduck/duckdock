// The hub: this hostd keeps a connection to each member hostd, as a client does (client/hosts/conn.ts createClient), with no
// client open. Its store is its own ssh_config, one Host block a member, and the members' host keys, under
// $DUCKDOCK_HOME/hub; it logs in with its own key there. No jump hosts: a hop would read none of this. Its members'
// agents get their tickets from it: it relays them (tracker.offer) with the trackers a client synced here, and
// touches nothing else of theirs but their factory tickets: it places them on one member each and answers their claim
// asks (hub/line.ts), in the epoch hub.set gives it. Its own line is one of them there, by its alias, called in process.
import type { Database } from 'bun:sqlite'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'

import { archiveRestore } from '../../client/archive/restore.ts'
import { archiveRunner, type ArchiveRunner } from '../../client/archive/run.ts'
import { poolSync } from '../../client/box/pool-sync.ts'
import { createClient } from '../../client/hosts/conn.ts'
import { blocks } from '../../client/hosts/hosts.ts'
import { memberBridge } from '../../client/hosts/route.ts'
import { kitSync } from '../../client/kits/sync.ts'
import type { Client } from '../../client/types.ts'
import { aliasOf, kv, validAlias } from '../../lib/sshconfig.ts'
import { limits } from '../../node/limits.ts'
import { runFile } from '../../node/proc.ts'
import { mark } from '../../node/watchdog.ts'
import { type GroupId, HostError, type Method, type Notifications, type Params, type Result } from '../../protocol.ts'
import type { DockSettings } from '../../schema/settings.ts'
import type { Trackers } from '../../trackers/tickets.ts'
import { hubGiver } from '../box/pool.ts'
import type { McpRunner } from '../mcp/run.ts'
import type { Settings } from '../settings/settings.ts'
import { createHubFeed } from './feed.ts'
import { createHubLine } from './line.ts'
import type { HandleAsk, LineAsk } from './member.ts'

// What a member's block may say: where it is and as whom. Anything else (ProxyCommand, LocalCommand, …) would run here.
const KEYS = new Set(['host', 'hostname', 'user', 'port'])
// The hub itself among its kits' targets: no member's alias (an alias has no NUL).
const SELF = '\0hub'

// run: this host's MCP servers, offered to the members and run here for their chats.
// raw: this host's db (the claims). dock: the app layer, whose archive to "hub" this hub pulls
// its members for, into <home>/archive: the last client's push of it (one human, one dock.json).
export function createHub(
  home: string,
  log: (s: string) => void,
  trackers: (strict?: boolean) => Trackers,
  raw: Database,
  dock: () => DockSettings | undefined,
  run: McpRunner,
  // This hostd's own kit methods, in process: as the kits' source it places them on itself and its members.
  own: <M extends Method>(method: M, params: Params<M>) => Promise<Result<M>>,
  // This hostd's own board, for the posts its members relay (hub/feed.ts).
  board: (p: Params<'board.relay'>) => void,
  // The shared settings a client sent here last, for the members (Settings.copy).
  copy: Settings['copy'],
  // A member joined, or its group or kits changed (folders/folders.ts).
  memberChanged: () => void,
) {
  const dir = join(home, 'hub'),
    config = join(dir, 'ssh_config'),
    key = join(dir, 'id_ed25519'),
    named = join(dir, 'name'),
    leavingFile = join(dir, 'leaving'),
    removedFile = join(dir, 'removed'),
    aliasFile = join(dir, 'alias') // its own alias on the client (hub.set self)
  let client: Client | null = null
  let archive: ArchiveRunner | null = null // its members' archive, on the client of the day
  let kits: ReturnType<typeof kitSync> | null = null // the kits it places on itself (SELF) and its members
  let unKits = () => {}
  let pool: ReturnType<typeof poolSync> | null = null
  let since = 0 // when the client of the day was made
  // The files under dir are this hostd's alone: each is read once, then kept here and written through.
  let leavingNow: string[] | undefined,
    removedNow: Record<string, boolean> | undefined,
    nameNow: string | undefined,
    aliasNow: string | undefined,
    membersNow: string[] | undefined
  // Members a hub.set (or hub.drop) dropped while they were off line: kept in the ssh_config, connected, till each gets its
  // hub.leave (protocol.ts hubJoins: only its hub lets a member go). No placing on them, no join.
  const leaving = (): string[] =>
    (leavingNow ??= existsSync(leavingFile) ? JSON.parse(readFileSync(leavingFile, 'utf8')) : [])
  const setLeaving = (l: string[]) => {
    writeFileSync(leavingFile, JSON.stringify(l), { mode: 0o600 })
    leavingNow = l
  }
  // Members the human removed from duckdock (hub.drop), each with whether it took its hub.leave. The last one stays in the
  // ssh_config (a hub without members is none, and its library has no source), but is let go as the others.
  const removed = (): Record<string, boolean> =>
    (removedNow ??= existsSync(removedFile) ? JSON.parse(readFileSync(removedFile, 'utf8')) : {})
  const setRemoved = (r: Record<string, boolean>) => {
    writeFileSync(removedFile, JSON.stringify(r), { mode: 0o600 })
    removedNow = r
  }
  // No member any more for what the hub decides: no join, claim, placing, post or tracker call.
  const out = (host: string) => leaving().includes(host) || Object.hasOwn(removed(), host)
  // Its name, as its members keep it (hub.join): made once, so a hub moved elsewhere is another.
  const self = () =>
    (nameNow ??= (() => {
      if (!existsSync(named)) {
        mkdirSync(dir, { recursive: true, mode: 0o700 })
        writeFileSync(named, `${hostname()}-${crypto.randomUUID().slice(0, 8)}`)
      }
      return readFileSync(named, 'utf8').trim()
    })())
  const line = createHubLine({
    raw,
    self,
    key: () => pub(),
    call: (host, method, params) => {
      if (!client) return Promise.reject(new Error('no hub'))
      return host === alias() ? own(method, params) : client.call(host, method, params)
    },
    members: () =>
      client
        ? [
            { name: alias(), connected: true },
            ...client
              .hosts()
              .filter((h) => !out(h.name))
              .map((h) => ({ name: h.name, connected: h.connected })),
          ]
        : [],
    me: () => alias(),
    log,
    // Placed on, and sent the shared settings, once it took the join: before that it refuses a placing (kind hub), and kit-sync leaves it alone.
    joined: (name) => {
      if (!client) return // stopped meanwhile: its DB may be closed
      feed.joined(name)
      took.delete(name) // another client's may be there since
      void relay(name)
      kits?.connected(name)
      kits?.sync(name)
      pool?.sync()
      memberChanged()
    },
  })
  const alias = () =>
    aliasNow ?? (existsSync(aliasFile) ? (aliasNow = readFileSync(aliasFile, 'utf8').trim()) : hostname()) // a renamed host: its new name
  const feed = createHubFeed({
    raw,
    self,
    alias,
    epoch: line.epoch,
    call: (host, method, params) => (client ? client.call(host, method, params) : Promise.reject(new Error('no hub'))),
    all: () => members().filter((m) => !out(m)),
    own: board,
    chat: line.chatNote,
    log,
  })
  // The members to relay to now: on line, joined in the epoch.
  const live = () =>
    (client?.hosts() ?? []).filter((h) => h.connected && line.isJoined(h.name) && !out(h.name)).map((h) => h.name)
  // A member's gh or glab login, for this host's own chats and factory; undefined: it is no member here now.
  const login = (name: string) => {
    const c = client
    return c && live().includes(name)
      ? (p: Params<'issues.api'>): Promise<Result<'issues.api'>> => c.call(name, 'issues.api', p)
      : undefined
  }
  const members = () => (membersNow ??= existsSync(config) ? [...blocks(readFileSync(config, 'utf8')).keys()] : [])
  const hubbing = () => members().length > 0 && line.epoch() > 0
  const setConfig = (text: string) => {
    writeFileSync(config, text, { mode: 0o600 })
    membersNow = [...blocks(text).keys()]
  }
  // The shared settings to a member, till it took the copy as it is now; one that fails goes again on leaveTimer's tick.
  // took: what each member took last, since its join.
  const took = new Map<string, string>(),
    relaying = new Set<string>(),
    failed = new Map<string, string>() // the failure logged last
  const relay = async (name: string) => {
    if (relaying.has(name)) return
    relaying.add(name)
    const c = client
    try {
      while (c && c === client && live().includes(name)) {
        const { dock: d, labs } = copy(),
          now = JSON.stringify([d, labs])
        if ((!d && !labs) || took.get(name) === now) return
        const sent = await Promise.allSettled([
          ...(labs ? [c.call(name, 'settings.labs', labs)] : []),
          ...(d ? [c.call(name, 'settings.dock', { dock: d })] : []),
        ])
        const bad = sent.find((r) => r.status === 'rejected')
        if (bad) throw bad.reason
        took.set(name, now)
        failed.delete(name)
      }
    } catch (e) {
      const why = (e as Error).message
      if (failed.get(name) !== why) log(`shared settings to ${name}: ${why}`)
      failed.set(name, why)
    } finally {
      relaying.delete(name)
    }
  }
  const relayAll = () => live().forEach((name) => void relay(name))
  const disconnect = () => {
    archive?.stop()
    archive = null
    unKits()
    kits = null
    pool?.stop()
    pool = null
    // left: the next connection takes its own join, in the same epoch too
    client?.hosts().forEach((h) => (line.left(h.name), void client!.removeHost(h.name)))
    client = null
  }
  const connect = () => {
    disconnect()
    const names = members()
    since = Date.now()
    client = names.length
      ? createClient(names, { read: trackers, here: (p) => own('issues.api', p) }, log, {
          config,
          ask: line.ask,
          post: (host, p) => feed.take(host, p, live()),
          out,
          ...(run && { mcp: run }),
        })
      : null
    archive =
      client
      && archiveRunner({
        client,
        dock,
        where: 'hub',
        only: (h) => !out(h), // a member being let go is the Mac's again
        root: join(home, 'archive'),
        every: (ms, f) => {
          const h = setInterval(f, ms)
          return () => clearInterval(h)
        },
        changed: () => {},
      })
    if (client && own) {
      const c = client
      kits = kitSync({
        call: (h, m, p) => (h === SELF ? own(m, p) : c.call(h, m, p)),
        targets: () => [
          SELF,
          ...c
            .hosts()
            .filter((h) => h.connected && line.isJoined(h.name) && !out(h.name))
            .map((h) => h.name),
        ],
        source: () => SELF,
        log: (s) => log(`kits: ${s}`),
      })
      // Its members take each other's commands, and its own, with no client open. A client turned the pool on, or it is off.
      pool = poolSync({
        call: (h, m, p) => (h === SELF ? own(m, p) : c.call(h, m, p)),
        ...{ by: () => hubGiver(self()), me: SELF, aliases: false, log },
        hosts: () => [
          { name: SELF, connected: true },
          ...c
            .hosts()
            .filter((h) => !out(h.name))
            .map((h) => ({ name: h.name, connected: h.connected && line.isJoined(h.name) })),
        ],
        title: (h) => (h === SELF ? alias() : h),
        on: async () => (await own('box.pool', {})).on,
      })
      const up = new Set<string>()
      unKits = c.on((u) => {
        if (u.type === 'kits' && !u.library) return (memberChanged(), kits?.sync(u.host))
        if (u.type !== 'hosts') return
        for (const h of c.hosts()) {
          if (!h.connected && up.delete(h.name)) (line.left(h.name), pool?.sync())
          if (h.connected && !up.has(h.name)) (up.add(h.name), void line.joins()) // its join, then its kits (joined)
        }
      })
      kits.sync(SELF)
      pool.sync()
    } else if (own && existsSync(named))
      // A hub no more: its list goes with it.
      void own('box.pool', { set: { by: hubGiver(self()) } }).catch((e: Error) => log(`pool: ${e.message}`))
  }
  let made: Promise<string> | undefined // single-flight: two sets at once make one key
  const pub = () =>
    (made ??= (async () => {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      if (!existsSync(key)) {
        const r = await runFile(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', 'duckdock-hub', '-f', key], {
          timeoutMs: 15_000,
        })
        if (r.code !== 0) throw new Error(`ssh-keygen failed: ${r.stderr.trim()}`)
      }
      return readFileSync(`${key}.pub`, 'utf8').trim()
    })().catch((e) => ((made = undefined), Promise.reject(e))))
  // No member and none leaving: nothing to log in to.
  const dropKey = () => {
    if (members().length) return
    made = undefined
    for (const f of [key, `${key}.pub`]) rmSync(f, { force: true })
  }
  const block = (raw: string) => {
    const bad = raw.split('\n').find((l) => kv(l) && !KEYS.has(kv(l)!.key))
    if (bad) throw new Error(`member ${aliasOf(raw)}: ${bad.trim()} is not allowed`)
    return [
      raw,
      `  IdentityFile "${key}"`,
      '  IdentitiesOnly yes',
      '  StrictHostKeyChecking yes',
      `  UserKnownHostsFile "${join(dir, 'known_hosts')}"`,
    ].join('\n')
  }

  // A dropped member back on line: its hub.leave, then it is gone from the config.
  const leaves = async () => {
    for (const h of client?.hosts() ?? [])
      if (h.connected && (leaving().includes(h.name) || removed()[h.name] === false))
        await client!
          .call(h.name, 'hub.leave', {
            hub: self(),
            epoch: line.epoch(),
            key: await pub(),
            ...(Object.hasOwn(removed(), h.name) && { removed: true as const }),
          })
          .then(
            () => {
              const { [h.name]: told, ...others } = removed()
              if (!leaving().includes(h.name)) return setRemoved({ ...others, [h.name]: true }) // the last one
              if (told !== undefined) setRemoved(others)
              const rest = leaving().filter((n) => n !== h.name),
                b = blocks(readFileSync(config, 'utf8'))
              b.delete(h.name)
              setConfig(b.size ? [...b.values()].join('\n\n') + '\n' : '')
              setLeaving(rest)
              void client?.removeHost(h.name)
              dropKey()
            },
            (e: Error) => log(`${h.name}: hub.leave: ${e.message}`),
          )
  }
  // Every hubLeaveMs: the joins of members just connected, the hub.leave of dropped ones back on line.
  const leaveTimer = setInterval(
    () => (
      mark('timer hub joins'),
      void Promise.all([line.joins(), leaves()]).catch(() => {}),
      feed.retry(live()),
      relayAll()
    ),
    limits.hubLeaveMs,
  )

  dropKey()
  return {
    // Once, when this hostd can take its own calls: the hub places its kits on itself too.
    start: connect,
    login,
    async set(p: Params<'hub.set'>) {
      const seen = new Set<string>()
      for (const m of p.members) {
        const a = aliasOf(m.block)
        if (seen.has(a)) throw new Error(`member ${a} appears twice`)
        seen.add(a)
      }
      const text = p.members.map((m) => block(m.block)).join('\n\n')
      const k = p.members.length || members().length ? await pub() : ''
      line.setEpoch(p.epoch) // before the leaves: each dropped one gets the new epoch
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      if (p.self) {
        writeFileSync(aliasFile, p.self, { mode: 0o600 })
        aliasNow = p.self.trim()
      }
      const kept = new Set(p.members.map((m) => aliasOf(m.block)))
      // Each one dropped gets its hub.leave now; one off line (or whose reply is lost) is kept as leaving till then.
      const dropped = [...new Set([...members(), ...leaving()])].filter((n) => !kept.has(n)),
        left = new Set<string>()
      await Promise.all(
        (client?.hosts() ?? [])
          .filter((h) => h.connected && dropped.includes(h.name))
          .map((h) =>
            client!
              .call(h.name, 'hub.leave', {
                hub: self(),
                epoch: line.epoch(),
                key: k,
                ...(removed()[h.name] === false && { removed: true as const }),
              })
              .then(
                () => void left.add(h.name),
                () => {},
              ),
          ),
      )
      const still = dropped.filter((n) => !left.has(n)),
        was = existsSync(config) ? blocks(readFileSync(config, 'utf8')) : new Map<string, string>(),
        old = existsSync(join(dir, 'known_hosts')) ? readFileSync(join(dir, 'known_hosts'), 'utf8') : ''
      const all = [text, ...still.flatMap((n) => (was.has(n) ? [was.get(n)!] : []))].filter(Boolean).join('\n\n')
      writeFileSync(
        join(dir, 'known_hosts'),
        p.members.map((m) => m.known.trim() + '\n').join('') + (still.length ? old : ''), // a leaving one's key with it
        { mode: 0o600 },
      )
      setConfig(all && all + '\n')
      setLeaving(still.filter((n) => was.has(n)))
      setRemoved(Object.fromEntries(Object.entries(removed()).filter(([n]) => still.includes(n) && was.has(n))))
      dropKey()
      // again: a leave that ended meanwhile, the last one, dropped it
      const now = p.members.length ? await pub() : ''
      connect()
      return { key: now }
    },
    members: () =>
      client
        ?.hosts()
        .filter((h) => !leaving().includes(h.name))
        .map((h) => ({ name: h.name, connected: h.connected, ...(h.error && { error: h.error }) })) ?? [],
    // The members that folders sync with, and a call to one. up: it took the join, so it takes the hub's calls.
    folderHosts: () =>
      (client?.hosts() ?? [])
        .filter((h) => !out(h.name))
        .map((h) => ({ host: h.name, up: h.connected && line.isJoined(h.name) })),
    call: <M extends Method>(host: string, method: M, params: Params<M>): Promise<Result<M>> =>
      client ? client.call(host, method, params) : Promise.reject(new HostError('disconnected', 'this host is no hub')),
    // The argv of a connection of its own to a member.
    bridge: (host: string) => {
      if (out(host) || !members().includes(host))
        throw new HostError('disconnected', `${host} is no member of this hub`)
      return memberBridge(config, host)
    },
    // A member the human removed: let go as one hub.set drops, the others' epoch as it is, its keys free for them.
    async drop({ host }: Params<'hub.drop'>): Promise<Result<'hub.drop'>> {
      if (out(host) || !members().includes(host)) return {}
      line.letGo(host) // first: a crash after it lets a second try run
      setRemoved({ ...removed(), [host]: false })
      pool?.sync() // the others drop it at once, though it is off line
      if (members().some((m) => !out(m))) setLeaving([...leaving(), host])
      await leaves()
      return {}
    },
    // settings.dock or settings.labs here: the members' follow.
    copyChanged: relayAll,
    since: () => since,
    archiveStatus: (): Result<'archive.status'> => archive?.status() ?? { hosts: {}, root: join(home, 'archive') },
    archiveNow: async (p: Params<'archive.now'>): Promise<Result<'archive.now'>> => {
      if (!archive || !client?.hosts().some((h) => h.name === p.host))
        throw new Error(`${p.host} is no member of this hub`)
      await archive.now(p.host)
      return {}
    },
    // A member's archive here (from) onto another member (to).
    archiveRestore: async (p: Params<'archive.restoreTo'>): Promise<Result<'archive.restoreTo'>> => {
      const c = client
      if (!c?.hosts().some((h) => h.name === p.to && h.connected)) throw new Error(`${p.to} is no connected member`)
      if (!validAlias(p.from)) throw new Error(`invalid host alias ${JSON.stringify(p.from)}`)
      await archiveRestore(join(home, 'archive', p.from), (m, x) => c.call(p.to, m, x))
      return {}
    },
    // A vault file on a member (vault.take), the put made for the member's group (kit.status's).
    put: async (
      host: string,
      put: (group: GroupId | undefined) => Params<'vault.put'>,
    ): Promise<Result<'vault.put'>> => {
      const c = client
      if (!c?.hosts().some((h) => h.name === host && h.connected) || out(host))
        throw new Error(`${host} is no connected member of this hub`)
      return c.call(host, 'vault.put', put((await c.call(host, 'kit.status', {})).group))
    },
    // This host's library changed (library: every target), or its own kits (itself only).
    kitsChanged: (library: boolean) => (library ? kits?.all() : kits?.sync(SELF)),
    poolChanged: () => pool?.sync(),
    // tracker.sync here: the members' offers follow.
    trackersChanged: () => client?.trackersChanged?.(),
    tick: () => (client ? line.tick() : Promise.resolve()),
    enqueue: line.enqueue,
    move: line.move,
    resolve: line.resolve,
    lines: line.lines,
    // A hub's own feed post for its members (sessions/board.ts relay): none while it has no member.
    post: (p: Omit<Notifications['hub.post'], 'epoch'>) =>
      hubbing() ? (feed.take(alias(), { ...p, epoch: line.epoch() }, live()), true) : false,
    // A handle of the hub's own chat (DD-237), from its line in process: none while it has no member.
    handle: (q: HandleAsk): Promise<string> | null => {
      if (!hubbing()) return null
      const h = line.handle(q)
      return h ? Promise.resolve(h) : Promise.reject(new HostError('refused', `@${q.key} is taken in ${q.origin}`))
    },
    // A claim or a drop of the hub's own line, from its claims in process: null while it has no member, as handle.
    ask: (q: LineAsk): Promise<number> | null => {
      if (!hubbing()) return null
      const a = line.ask(alias(), { epoch: line.epoch(), ...q, id: crypto.randomUUID() })
      return a.error ? Promise.reject(new HostError(a.kind ?? 'hub', a.error, a.host)) : Promise.resolve(a.epoch)
    },
    // The epoch it places its own line in; 0: it has no member.
    epoch: () => (hubbing() ? line.epoch() : 0),
    stop: () => (clearInterval(leaveTimer), disconnect()),
  }
}
