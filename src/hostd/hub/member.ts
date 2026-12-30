// A member's side of its hub (protocol.ts hub.join): the hub and epoch it took (HostSettings.hub), the connection whose
// join it took, and its claims. Every put of a tracker key asks the hub's claim first (hub.ask on that connection);
// only that connection's hub.answer, factory.enqueue with hub and factory.release, in its epoch, are taken.
import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

import { limits } from '../../node/limits.ts'
import {
  HostError,
  HUB_ASK_MS,
  hubJoins,
  hubLeaves,
  type HubEpoch,
  inHubEpoch,
  type Notifications,
  type Params,
} from '../../protocol.ts'
import type { Outbox } from '../board-store.ts'

// A handle ask (DD-237) as a chat's host makes it: its id and epoch come with the send.
export type HandleAsk = Omit<Extract<Notifications['hub.ask'], { op: 'handle' }>, 'id' | 'epoch' | 'op'>
// A claim ask or a drop of the hub's own line (hub/hub.ts ask); epoch: a drop's, its claim's.
export type LineAsk = Omit<Extract<Notifications['hub.ask'], { op: 'claim' | 'drop' }>, 'id' | 'epoch'> & {
  epoch?: number
}
type Bare<A> = A extends unknown ? Omit<A, 'id' | 'epoch'> : never // each op's own fields
type Q = Bare<Notifications['hub.ask']>
type Ask = {
  q: Q
  epoch: number
  res: (a: Params<'hub.answer'>) => void
  rej: (e: Error) => void
  timer: Timer
}

// The text of an authorized_keys without the lines a hub's setup wrote (client/hub.ts setHub) whose key drop names;
// every other line as it is.
const OURS = /^restrict,command="[^"]* hostd --bridge" (ssh-ed25519 [A-Za-z0-9+/]+=* duckdock-hub)\r?\n?$/
const withoutHubKeys = (text: string, drop: (key: string) => boolean) =>
  text
    .split(/(?<=\n)/)
    .filter((l) => {
      const key = OURS.exec(l)?.[1]
      return !key || !drop(key)
    })
    .join('')

// ~/.ssh/authorized_keys without those lines. A link, or a file of another user's, is left alone.
export function dropHubKeys(ssh: string, drop: (key: string) => boolean, log: (s: string) => void) {
  const file = join(ssh, 'authorized_keys')
  try {
    let st
    try {
      st = lstatSync(file)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return
      throw e
    }
    if (!lstatSync(ssh).isDirectory() || !st.isFile() || st.uid !== process.getuid?.())
      return log(`${file} is a link or not this user's file: an old hub's key may be left in it`)
    for (let n = 0; n < 5; n++) {
      const was = readFileSync(file, 'latin1') // every byte as it is
      const now = withoutHubKeys(was, drop)
      if (now === was) return
      const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`
      try {
        const fd = openSync(tmp, 'wx', 0o600)
        try {
          writeFileSync(fd, now, 'latin1')
          fsyncSync(fd)
        } finally {
          closeSync(fd)
        }
        chmodSync(tmp, st.mode & 0o777)
        if (readFileSync(file, 'latin1') !== was) continue // another hub's setup wrote meanwhile
        return renameSync(tmp, file)
      } finally {
        rmSync(tmp, { force: true })
      }
    }
    throw new Error('it keeps changing')
  } catch (e) {
    log(`${file}: ${(e as Error).message}`) // the join or leave still holds
  }
}

export function createHubMember<S>(o: {
  get: () => HubEpoch | undefined
  set: (h: { name: string | null; epoch: number }) => void // name null: none (a merge patch deletes it)
  send: (s: S, p: Notifications['hub.ask']) => void
  // The feed's posts for the hub (DD-236): kept in outbox, sent as hub.post on the joined connection.
  post: (s: S, p: Notifications['hub.post']) => void
  outbox: Outbox
  joined: () => void // a join taken: the chats' handles go to the hub again (DD-237)
  keys: (drop: (key: string) => boolean) => void // the hub keys to take out of this user's authorized_keys
}) {
  let sock: S | null = null
  const asks = new Map<string, Ask>()
  const cur = (): HubEpoch => o.get() ?? { epoch: 0 }
  const fail = (why: string, keep?: number) => {
    for (const [id, a] of asks)
      if (a.epoch !== keep) (asks.delete(id), clearTimeout(a.timer), a.rej(new HostError('hub', why)))
  }
  const send = (id: string, a: Ask) => sock && o.send(sock, { ...a.q, id, epoch: a.epoch })
  // ponytail: a row goes once written on the socket, no ack; a connection lost mid-write loses it. Add hub acks if seen.
  const flush = () => {
    if (!sock || !cur().name) return
    for (const r of o.outbox.all()) (o.post(sock, { ...r.p, epoch: cur().epoch }), o.outbox.drop(r.seq))
  }
  // A call that only the joined hub makes: its connection, its name if given, its epoch.
  const check = (p: { hub?: string; epoch?: number }, s: S) => {
    const h = cur()
    if (s !== sock || !inHubEpoch(h, p))
      throw new HostError(
        'hub',
        `this host's hub is ${h.name ?? 'none'} in epoch ${h.epoch}, not ${p.hub ?? 'this connection'} in epoch ${p.epoch ?? 'none'}: refused`,
      )
  }
  const ask = (q: Q, ms = HUB_ASK_MS) => {
    const h = cur()
    if (!sock)
      return Promise.reject(new HostError('hub', `this host's hub ${h.name} is not connected: ${q.key} waits for it`))
    const id = crypto.randomUUID()
    return new Promise<Params<'hub.answer'>>((res, rej) => {
      const a: Ask = {
        q,
        epoch: h.epoch,
        res,
        rej,
        timer: setTimeout(() => {
          asks.delete(id)
          rej(new HostError('hub', `this host's hub ${h.name} did not answer for ${q.key}`))
        }, ms),
      }
      asks.set(id, a)
      send(id, a)
    })
  }
  return {
    check,
    epoch: () => cur().epoch,
    // This host has a hub (joined, or named in its settings): the hub places its intake, never its own poll.
    hubbed: () => !!cur().name,
    join(p: Params<'hub.join'>, s: S) {
      const h = cur()
      if (!hubJoins(h, p))
        throw new HostError(
          'hub',
          `this host's hub is ${h.name ?? 'none'} in epoch ${h.epoch}, not ${p.hub} in epoch ${p.epoch}`,
        )
      if (h.name !== p.hub || h.epoch !== p.epoch) {
        // only here: a rejoin of the same hub would take out the line a next hub's setup just added. Before the set: a
        // crash between takes the join again
        o.keys((k) => k !== p.key)
        o.set({ name: p.hub, epoch: p.epoch })
      }
      fail(`the hub moved to ${p.hub} in epoch ${p.epoch}`, p.epoch)
      sock = s
      for (const [id, a] of asks) send(id, a) // a restarted hub: the same ids again
      flush()
      o.joined()
      return {}
    },
    leave(p: Params<'hub.leave'>) {
      const h = cur()
      if (hubLeaves(h, p)) {
        o.keys((k) => k === p.key) // its own alone: the next hub's line is there before its join
        o.set({ name: null, epoch: Math.max(p.epoch, h.epoch) })
        sock = null
        o.outbox.clear() // no hub to take them
        fail(`${p.hub} let this host go`)
      }
      return {}
    },
    // host.forget: out of the hub from this side, and no join of its epoch again. The hub's connection, to close.
    forget(): S | null {
      const h = cur(),
        s = sock
      if (!h.name) return null
      o.keys(() => true)
      o.set({ name: null, epoch: h.epoch + 1 })
      sock = null
      o.outbox.clear()
      fail('this host was removed')
      return s
    },
    answer(p: Params<'hub.answer'>, s: S) {
      check(p, s)
      const a = asks.get(p.id)
      if (!a || a.epoch !== p.epoch) throw new HostError('hub', `no hub.ask ${p.id} in epoch ${p.epoch}`)
      asks.delete(p.id)
      clearTimeout(a.timer)
      if (p.error) a.rej(new HostError(p.kind ?? 'hub', p.error, p.host))
      else a.res(p)
      return {}
    },
    // A post of a project of origin for the hub to relay: none without a hub; kept till its connection takes it.
    post(p: Omit<Notifications['hub.post'], 'epoch'>) {
      if (!cur().name) return
      o.outbox.add(p)
      flush()
    },
    down: () => !!cur().name && !sock, // a hub named, its connection gone: the source of the shared secrets does not answer
    joined: (s: S) => s === sock && !!cur().name, // the joined hub's connection in its epoch: its trackers asked first
    closed: (s: S) => void (s === sock && (sock = null)), // its asks wait for a rejoin, HUB_ASK_MS at most
    // The hub's claim on key before a put: its epoch, to check again just before the put; null: no hub, no claim.
    // rid: the hub's factory.enqueue's whose put it is (none: this host's own).
    claim: (origin: string, key: string, rid?: string): Promise<number> | null =>
      cur().name ? ask({ op: 'claim', origin, key, ...(rid && { rid }) }).then((a) => a.epoch) : null,
    // A claim of epoch whose put failed, no item made: the hub frees it (dropped). Another epoch: built from the
    // rooms, it has none.
    drop: (origin: string, key: string, epoch: number) =>
      cur().name && cur().epoch === epoch
        ? ask({ op: 'drop', origin, key }).then((a) => a.epoch)
        : Promise.resolve(epoch),
    // A chat's handle from the hub (hub.ask handle); null: no hub. Waits limits.hubHandleMs at most: a chat's start
    // takes its local one then, set right at the next join.
    handle: (q: HandleAsk): Promise<string> | null =>
      cur().name
        ? ask({ ...q, op: 'handle' }, limits.hubHandleMs).then(
            (a) => a.handle ?? Promise.reject(new HostError('hub', `the hub gave no handle for @${q.key}`)),
          )
        : null,
  }
}
export type HubMember = ReturnType<typeof createHubMember>
