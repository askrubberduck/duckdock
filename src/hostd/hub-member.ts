// A member's side of its hub (protocol.ts hub.join): the hub and epoch it took (HostSettings.hub), the connection whose
// join it took, and its claims. Every put of a tracker key asks the hub's claim first (hub.ask on that connection);
// only that connection's hub.answer, factory.enqueue with hub and factory.release, in its epoch, are taken.
import {
  HostError,
  HUB_ASK_MS,
  hubJoins,
  hubLeaves,
  type HubEpoch,
  type Notifications,
  type Params,
} from '../protocol.ts'
import type { Outbox } from './board-store.ts'

type Ask = {
  op: Notifications['hub.ask']['op']
  origin: string
  key: string
  epoch: number
  rid?: string
  res: (e: number) => void
  rej: (e: Error) => void
  timer: Timer
}

export function createHubMember<S>(o: {
  get: () => HubEpoch | undefined
  set: (h: { name: string | null; epoch: number }) => void // name null: none (a merge patch deletes it)
  send: (s: S, p: Notifications['hub.ask']) => void
  // The feed's posts for the hub (DD-236): kept in outbox, sent as hub.post on the joined connection.
  post: (s: S, p: Notifications['hub.post']) => void
  outbox: Outbox
}) {
  let sock: S | null = null
  const asks = new Map<string, Ask>()
  const cur = (): HubEpoch => o.get() ?? { epoch: 0 }
  const fail = (why: string, keep?: number) => {
    for (const [id, a] of asks)
      if (a.epoch !== keep) (asks.delete(id), clearTimeout(a.timer), a.rej(new HostError('hub', why)))
  }
  const send = (id: string, a: Ask) =>
    sock && o.send(sock, { id, op: a.op, origin: a.origin, key: a.key, epoch: a.epoch, ...(a.rid && { rid: a.rid }) })
  // ponytail: a row goes once written on the socket, no ack; a connection lost mid-write loses it. Add hub acks if seen.
  const flush = () => {
    if (!sock || !cur().name) return
    for (const r of o.outbox.all()) (o.post(sock, { ...r.p, epoch: cur().epoch }), o.outbox.drop(r.seq))
  }
  // A call that only the joined hub makes: its connection, its name if given, its epoch.
  const check = (p: { hub?: string; epoch?: number }, s: S) => {
    const h = cur()
    if (s !== sock || !h.name || (p.hub !== undefined && p.hub !== h.name) || p.epoch !== h.epoch)
      throw new HostError(
        'hub',
        `this host's hub is ${h.name ?? 'none'} in epoch ${h.epoch}, not ${p.hub ?? 'this connection'} in epoch ${p.epoch ?? 'none'}: refused`,
      )
  }
  const ask = (op: Ask['op'], origin: string, key: string, rid?: string) => {
    const h = cur()
    if (!sock)
      return Promise.reject(new HostError('hub', `this host's hub ${h.name} is not connected: ${key} waits for it`))
    const id = crypto.randomUUID()
    return new Promise<number>((res, rej) => {
      const a: Ask = {
        op,
        origin,
        key,
        epoch: h.epoch,
        rid,
        res,
        rej,
        timer: setTimeout(() => {
          asks.delete(id)
          rej(new HostError('hub', `this host's hub ${h.name} did not answer for ${key}`))
        }, HUB_ASK_MS),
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
      if (h.name !== p.hub || h.epoch !== p.epoch) o.set({ name: p.hub, epoch: p.epoch })
      fail(`the hub moved to ${p.hub} in epoch ${p.epoch}`, p.epoch)
      sock = s
      for (const [id, a] of asks) send(id, a) // a restarted hub: the same ids again
      flush()
      return {}
    },
    leave(p: Params<'hub.leave'>) {
      const h = cur()
      if (hubLeaves(h, p)) {
        o.set({ name: null, epoch: Math.max(p.epoch, h.epoch) })
        sock = null
        o.outbox.clear() // no hub to take them
        fail(`${p.hub} let this host go`)
      }
      return {}
    },
    answer(p: Params<'hub.answer'>, s: S) {
      check(p, s)
      const a = asks.get(p.id)
      if (!a || a.epoch !== p.epoch) throw new HostError('hub', `no hub.ask ${p.id} in epoch ${p.epoch}`)
      asks.delete(p.id)
      clearTimeout(a.timer)
      if (p.error) a.rej(new HostError(p.kind ?? 'hub', p.error, p.host))
      else a.res(p.epoch)
      return {}
    },
    // A post of a project of origin for the hub to relay: none without a hub; kept till its connection takes it.
    post(p: Omit<Notifications['hub.post'], 'epoch'>) {
      if (!cur().name) return
      o.outbox.add(p)
      flush()
    },
    joined: (s: S) => s === sock && !!cur().name, // the joined hub's connection in its epoch: its trackers asked first
    closed: (s: S) => void (s === sock && (sock = null)), // its asks wait for a rejoin, HUB_ASK_MS at most
    // The hub's claim on key before a put: its epoch, to check again just before the put; null: no hub, no claim.
    // rid: the hub's factory.enqueue's whose put it is (none: this host's own).
    claim: (origin: string, key: string, rid?: string): Promise<number> | null =>
      cur().name ? ask('claim', origin, key, rid) : null,
    // A claim of epoch whose put failed, no item made: the hub frees it (dropped). Another epoch: built from the
    // rooms, it has none.
    drop: (origin: string, key: string, epoch: number) =>
      cur().name && cur().epoch === epoch ? ask('drop', origin, key) : Promise.resolve(epoch),
  }
}
export type HubMember = ReturnType<typeof createHubMember>
