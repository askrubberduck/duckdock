// The streams of synced folders between two hostds (protocol/rpc-folders.ts): the center's sync engine gets the stdin
// and stdout of one program on another machine. This module knows machines, streams and who dials whom. What a folder
// is, which program serves it and which machines take part are its caller's.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, rmSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { join } from 'node:path'

import { afterAnswer, lineBuffer, rpcLine } from '../lines.ts'
import { folderAsk, type FolderOpen, folderOpen } from '../params-folders-schema.ts'
import {
  ALIVE,
  HostError,
  isKind,
  type MachineId,
  type Method,
  type Notifications,
  type Params,
  type Result,
} from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import { limits } from './limits.ts'
import { exitOf, within } from './proc.ts'
import { type End, type Program, programEnd, splice } from './splice.ts'

const MAX_LINE = 1 << 16 // a hub's, and the engine's
const MAX_WAIT_MS = 30_000 // between two tries to join the hub

// How this hostd reaches another one (client/route.ts): the argv of a connection to it, and Route.forget for it.
type Way = { argv: string[]; forget?: () => void }
// Whether a machine answers: a joined one's connection lives, else the last call to it got an answer. error: why not,
// or what it refused; its kind is unknown_method if duckdock there is too old.
type Reach = { up: boolean; error?: Error }

// What the folder sync brings.
export type FolderEnds = {
  // This machine's own program for a folder, or a throw that says why it opens none. A center asks, and may be
  // hostile: the names only select from what this machine's own human allowed here. Nothing else may come from the ask.
  // Its stderr is not read here.
  start(p: Omit<FolderOpen, 'n'>): Program | Promise<Program>
  // The center: the other side of a pair that the sync approved, or a throw. Any other pair gets no stream, whatever
  // the engine still tries.
  pair(id: string): PairEnd | Promise<PairEnd>
  approved(id: string): boolean // the same of a stream that is open
}
// host: the ssh alias, here, of a machine that this hostd calls itself. None: one that joins.
export type PairEnd = Params<'folders.pipe'> & { host?: string }

export const TOO_OLD = 'update duckdock there: its version cannot sync folders'

export function createFolderLink<S>(
  o: FolderEnds & {
    home: string
    machine: () => MachineId // this hostd's own
    isHub: () => boolean
    member: () => boolean // of a hub: that one calls this machine
    way: (host: string) => Way
    self: () => Promise<Params<'folders.join'>> // this machine as the hub that it joins sees it
    joined: (p: Params<'folders.join'>) => void // to this hub
    known: (machine: MachineId) => string | undefined // the host that this hub knows by that id
    left: () => void // a machine's connection ended
    hub: { get: () => string | undefined; set: (alias: string | undefined) => void } // the one this machine joins, kept
    raw: (s: S) => End // a connection once its answer is written: no RPC any more
    send: (s: S, n: { method: 'folders.open'; params: Notifications['folders.open'] }) => void
    drop: (s: S) => void
    log: (s: string) => void
  },
) {
  const live = new Set<End>() // each process and connection made here, for stop
  const own = (e: End, gone: Promise<unknown>) => {
    live.add(e)
    void gone.then(() => live.delete(e))
    return e
  }
  // stop ends it.
  const program = (p: Program, stop?: AbortSignal) => {
    const e = own(programEnd(p), exitOf(p))
    stop?.addEventListener('abort', e.kill)
    void exitOf(p).then(() => stop?.removeEventListener('abort', e.kill))
    return e
  }
  const pair = (a: End, b: End) => void splice(a, b, ALIVE.deadMs)
  const reach = new Map<MachineId, Reach>()

  // A connection of its own to another hostd, raw from the answer to its one call on. stop ends it, opened or not.
  async function dial<M extends Method>(
    way: Way,
    method: M,
    params: Params<M>,
    stop?: AbortSignal,
  ): Promise<End & { result: Result<M> }> {
    if (stop?.aborted) throw new HostError('disconnected', 'no longer wanted')
    let p
    try {
      p = Bun.spawn(way.argv, { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' })
    } catch (e) {
      throw new HostError('disconnected', (e as Error).message)
    }
    let result: unknown
    const c = program(p, stop),
      why = lastLine(p.stderr),
      bytes = afterAnswer(c.read, (r) => (result = r))
    try {
      void c.write(new TextEncoder().encode(rpcLine({ id: 1, method, params })))
      const first = await within<IteratorResult<Uint8Array> | null>(bytes.next(), limits.folderDialMs, () => null)
      if (!first) {
        way.forget?.()
        throw new HostError('disconnected', `no answer in ${limits.folderDialMs / 1000} s`)
      }
      if (first.done) {
        const said = await Promise.race([why, Bun.sleep(500).then(() => '')]) // ssh's shared connection may hold it open
        throw new HostError('disconnected', said || 'the connection closed')
      }
      const read = async function* () {
        yield first.value
        yield* bytes
      }
      return { ...c, read: read(), result: result as Result<M> }
    } catch (e) {
      c.kill()
      throw isKind(e, 'unknown_method') ? new HostError('unknown_method', TOO_OLD) : e
    }
  }

  // The center.
  const joined = new Map<MachineId, S>()
  const asked = new Map<
    string,
    { machine: MachineId; ok: (e: End) => void; no: (e: Error) => void; drop: (why: string) => void; timer: Timer }
  >()
  const fromJoined = (s: S, { machine, ...p }: Params<'folders.pipe'>, stop: AbortSignal) =>
    new Promise<End>((ok, no) => {
      const n = randomBytes(16).toString('hex')
      const drop = (why: string) => {
        clearTimeout(timer)
        if (asked.delete(n)) no(new HostError('disconnected', why))
      }
      const ms = limits.folderDialMs,
        timer = setTimeout(() => drop(`no answer in ${ms / 1000} s`), ms)
      stop.addEventListener('abort', () => drop('no longer wanted'))
      asked.set(n, { machine, ok, no, drop, timer })
      o.send(s, { method: 'folders.open', params: { n, ...p } })
    })
  async function stream({ host, ...p }: PairEnd, stop: AbortSignal): Promise<End> {
    if (stop.aborted) throw new HostError('disconnected', 'no longer wanted')
    // By the pair alone: a machine that joined may claim, or have copied, the id of a host.
    if (!host) {
      const s = joined.get(p.machine)
      if (!s) throw new HostError('disconnected', `machine ${p.machine} is not connected`)
      return fromJoined(s, p, stop)
    }
    try {
      const e = await dial(o.way(host), 'folders.pipe', p, stop)
      reach.set(p.machine, { up: true })
      return e
    } catch (e) {
      if (stop.aborted) throw e // the engine's end tells nothing of the machine
      const up = !isKind(e, 'disconnected') && !isKind(e, 'unknown_method')
      reach.set(p.machine, { up, error: e as Error })
      throw e
    }
  }

  // The engine's way in. Its processes are hostd's children, which hostd.sock refuses (peer.ts); the token, in the
  // engine's environment alone, tells them from an agent.
  // ponytail: a process of the same user can read another's environment; only a sandbox for agents closes that.
  const path = join(o.home, 'link.sock'),
    token = randomBytes(32)
  const isToken = (t: string) => {
    const b = Buffer.from(t, 'hex')
    return b.length === token.length && timingSafeEqual(b, token)
  }
  async function engine(x: Socket) {
    x.on('error', () => {}) // it closes too
    const closed = new Promise<void>((r) => x.once('close', () => r())),
      read = x[Symbol.asyncIterator]() as AsyncIterableIterator<Uint8Array>
    const e = own(
      {
        read,
        write(b) {
          if (x.destroyed || x.write(b)) return
          return new Promise<void>((r) => {
            const go = () => (x.off('drain', go), x.off('close', go), r())
            x.on('drain', go).on('close', go)
          })
        },
        end: () => (x.end(), closed),
        kill: () => x.destroy(),
      },
      closed,
    )
    const late = setTimeout(e.kill, limits.folderDialMs),
      quit = new AbortController()
    let opening = true
    void closed.then(() => opening && quit.abort())
    try {
      let line = ''
      while (!line.endsWith('\n')) {
        const b = await read.next()
        if (b.done || line.length + b.value.length > MAX_LINE) return e.kill()
        line += Buffer.from(b.value).toString()
      }
      clearTimeout(late)
      const { token: t, pair: id } = parse(folderAsk, JSON.parse(line), '')
      if (!isToken(t)) throw new Error('wrong token')
      const other = await o.pair(id)
      engines.set(e, id)
      void closed.then(() => engines.delete(e))
      const far = await stream(other, quit.signal)
      opening = false
      x.write(rpcLine({ id: 1, result: {} }))
      pair(e, far)
    } catch (err) {
      x.end(rpcLine({ id: 1, error: { message: (err as Error).message } }), e.kill)
    } finally {
      clearTimeout(late)
    }
  }
  // The stream of a pair that is approved no more ends at once, opened or not.
  const engines = new Map<End, string>()
  const cut = () => {
    for (const [e, id] of engines) if (!o.approved(id)) e.kill()
  }
  let server: Promise<Server> | undefined
  const listen = () =>
    (server ??= new Promise((ok, no) => {
      rmSync(path, { force: true }) // a dead hostd's
      const l = createServer((x) => void engine(x))
      l.once('error', no)
      l.listen(path, () => (chmodSync(path, 0o600), ok(l)))
    }))

  // A machine under a hub: its one standing connection, made again after each end, and a stream for each folders.open.
  // All of them end once it joins another hub or none (standing).
  let standing = new AbortController()
  async function open(way: Way, { n, ...p }: FolderOpen, stop: AbortSignal) {
    if (stop.aborted) return
    let mine: End | undefined, error: string | undefined
    try {
      mine = program(await o.start(p), stop)
    } catch (e) {
      error = (e as Error).message.trim().slice(0, 2000) || 'refused'
    }
    try {
      const hub = await dial(way, 'folders.dial', { machine: o.machine(), n, ...(error && { error }) }, stop)
      if (mine) pair(hub, mine)
      else hub.kill()
    } catch (e) {
      mine?.kill()
      if (!stop.aborted) o.log(`folder stream: ${(e as Error).message}`)
    }
  }
  let why: string | undefined, // the last try to join the hub failed
    tell = () => {} // the hub, what is open here, if it changed
  async function attend(way: Way, stop: AbortSignal, alive: () => void) {
    const self = await o.self(),
      c = await dial(way, 'folders.join', self, stop)
    why = undefined
    let told = JSON.stringify(self)
    const say = (params: Params<'folders.join'>) => {
      const now = JSON.stringify(params)
      if (now === told || tell !== mine) return
      told = now
      void c.write(new TextEncoder().encode(rpcLine({ id: 3, method: 'folders.join', params })))
    }
    const mine = () => void o.self().then(say, () => {})
    tell = mine
    mine() // it may have changed meanwhile
    const silence = setTimeout(() => (way.forget?.(), c.kill()), ALIVE.deadMs)
    try {
      const buf = lineBuffer(MAX_LINE),
        dec = new TextDecoder()
      for await (const b of c.read) {
        silence.refresh()
        for (const l of buf.push(dec.decode(b, { stream: true }))) {
          const m = JSON.parse(l) as { method?: string; params?: unknown }
          if (m.method === 'folders.open') void open(way, parse(folderOpen, m.params, ''), stop)
          if (m.method !== 'ping') continue
          alive()
          mine() // a link, a disk or an install can change it at any time
          void c.write(new TextEncoder().encode(rpcLine({ id: 2, method: 'pong', params: m.params })))
        }
      }
    } finally {
      if (tell === mine) tell = () => {}
      clearTimeout(silence)
      c.kill()
    }
  }
  async function keepJoined() {
    standing.abort()
    const { signal } = (standing = new AbortController())
    let said = ''
    why = undefined
    for (let wait = limits.folderRetryMs; ; wait = Math.min(wait * 2, MAX_WAIT_MS)) {
      const hub = signal.aborted || o.isHub() || o.member() ? undefined : o.hub.get()
      if (!hub) return
      try {
        await attend(o.way(hub), signal, () => {
          wait = limits.folderRetryMs
          said = ''
        })
      } catch (e) {
        if (signal.aborted) return
        why = `the hub ${hub}: ${(e as Error).message}`
        if (why !== said) o.log(`folders: ${(said = why)}`)
      }
      if (signal.aborted) return
      await Bun.sleep(wait)
    }
  }
  const setHub = (alias: string | undefined) => {
    if (o.hub.get() === alias) return
    o.hub.set(alias)
    void keepJoined()
  }
  void keepJoined()

  return {
    handlers: {
      'folders.pipe': async (p: Params<'folders.pipe'>, s: S) => {
        if (p.machine !== o.machine())
          throw new HostError('stale', 'this host is another machine than the one asked for')
        const mine = program(await o.start({ group: p.group, folder: p.folder, opening: p.opening }))
        pair(o.raw(s), mine)
        return {}
      },
      'folders.join': (p: Params<'folders.join'>, s: S) => {
        const { machine } = p
        if (!o.isHub()) throw new HostError('hub', 'this host is no hub')
        if (machine === o.machine()) throw new HostError('refused', 'a hub does not join itself')
        const host = o.known(machine)
        if (host)
          throw new HostError(
            'refused',
            `this machine has the id of the host ${host}: it is that host, or a copy of it`,
          )
        const old = joined.get(machine)
        joined.set(machine, s)
        reach.set(machine, { up: true })
        if (old && old !== s) o.drop(old)
        o.joined(p)
        return {}
      },
      'folders.dial': (p: Params<'folders.dial'>, s: S) => {
        const a = asked.get(p.n)
        if (a?.machine !== p.machine) throw new HostError('refused', 'no such stream was asked for, or too long ago')
        asked.delete(p.n)
        clearTimeout(a.timer)
        if (p.error) a.no(new Error(p.error))
        else a.ok(o.raw(s))
        return {}
      },
      'folders.hub': ({ hub }: Params<'folders.hub'>) => {
        if (hub && o.isHub()) throw new HostError('hub', 'this host is the hub: it joins none')
        if (hub && o.member()) throw new HostError('hub', "this host's hub calls it: it joins none")
        setHub(hub ?? undefined)
        return {}
      },
    },
    // This machine is a hub now, or a hub's member.
    leaveHub: () => setHub(undefined),
    // This hostd is no hub any more: the machines that joined it go, and what it asked them for.
    dropJoined: () => {
      for (const s of [...joined.values()]) o.drop(s)
    },
    closed(s: S) {
      for (const [machine, x] of joined)
        if (x === s) {
          joined.delete(machine)
          for (const a of asked.values()) if (a.machine === machine) a.drop('the machine went away')
          reach.set(machine, { up: false, error: new HostError('disconnected', 'not connected') })
          o.left()
        }
    },
    // One call to another hostd, on a connection of its own.
    call: async <M extends Method>(way: Way, method: M, params: Params<M>) => {
      const c = await dial(way, method, params)
      c.kill()
      return c.result
    },
    // Why this machine is not joined to its hub, for its human.
    hubError: () => (o.hub.get() ? why : undefined),
    tell: () => tell(),
    cut,
    // undefined: never called, never joined.
    reach: (machine: MachineId) => reach.get(machine),
    // The environment of the sync engine, with which it may run `duckdock hostd --folder <pair>`.
    env: async () => {
      await listen()
      return { DUCKDOCK_LINK: path, DUCKDOCK_LINK_TOKEN: token.toString('hex') }
    },
    stop() {
      standing.abort()
      void server?.then((l) => l.close())
      for (const e of live) e.kill()
      for (const a of asked.values()) clearTimeout(a.timer)
      if (server) rmSync(path, { force: true })
    },
  }
}

async function lastLine(err: ReadableStream<Uint8Array>) {
  const dec = new TextDecoder()
  let tail = ''
  for await (const b of err) tail = (tail + dec.decode(b, { stream: true })).slice(-4000)
  return tail.trim().split('\n').at(-1)!.trim()
}
