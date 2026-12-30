// What this host does for the commands of a chat, on this host or on another one (box/ask.ts asks): a stream for each
// ask, whose first line is the ask (boxAsk), then what goes with it, then the answer's line. This list is all that
// another host can do here: it never gets the Docker socket.
import { randomBytes } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'

import { rpcLine } from '../../lib/lines.ts'
import { type BoxEngineState, HostError, type PoolRoom } from '../../protocol.ts'
import { type BoxAsk, boxAsk, boxTyped } from '../../schema/params/box.ts'
import { parse } from '../../schema/settings.ts'
import { type End, taker, toFile } from '../splice.ts'
import type { BoxExec, BoxNeed } from './engine.ts'
import { type BoxHost, OWN, type Owner } from './host.ts'
import { imageBytes, inPublic, pullImage } from './image-pull.ts'
import { NET_BASE, buildNet } from './net.ts'

const text = new TextEncoder()
const PULL_MS = 20_000 // for a registry's first word: a firewall may hold it

// The answers of each op.
export type Answers = {
  state: BoxEngineState & { pool?: false } // false: it gives nothing to the pool
  place: { there: boolean }
  room: PoolRoom
  load: {}
  create: { need?: BoxNeed; arch?: string }
  up: { network: boolean } // false: this host's human gives sandboxes no internet
  remove: {}
  image: { tree?: string }
  commit: {}
  leave: {}
  exec: BoxExec
  tty: {}
  out: {}
  net: {}
  netImage: {}
}
export type Op = keyof Answers & BoxAsk['op']
export type Ask<O extends Op> = Extract<BoxAsk, { op: O }>

const askOf = (line: string) => {
  try {
    return parse(boxAsk, JSON.parse(line), '')
  } catch (e) {
    throw new HostError('refused', (e as Error).message)
  }
}
export function createBoxServe(o: {
  home: string
  redact: (s: string) => string
  boxes: BoxHost
  gives: () => boolean // to the pool
  leave: (w: Owner) => void
}) {
  const { allow, check, diskRoom: room, sizeOf } = o.boxes
  type Cx = {
    owner: Owner
    e: ReturnType<typeof o.boxes.engineOf>
    take: ReturnType<typeof taker>['take']
    cut: AbortSignal // the one that asks went, or stopped this ask
    raw: (f: (s: End) => Promise<void>) => {} // after the answer the stream is f's
  }
  // What goes with an ask, as a file while f runs.
  async function spooled<T>(bytes: AsyncIterable<Uint8Array>, f: (file: string) => Promise<T>) {
    const file = join(o.home, 'tmp', `box-${randomBytes(6).toString('hex')}`)
    try {
      await toFile(file, bytes)
      return await f(file)
    } finally {
      await rm(file, { force: true })
    }
  }
  // What e lacks for image. An image of a public registry comes by this host's own internet, for it may be far faster
  // than the source's: with no login of this host's, and never one that its Docker has. If that fails, the source brings it.
  async function lacks(e: Cx['e'], image: string, cut: AbortSignal) {
    const need = await e.need(image),
      which = need === 'base' ? NET_BASE : image
    // layer-…: an image that a chat's host made here, and in no registry (sessions/box.ts)
    if (!need || need === 'net' || which.startsWith('layer-') || !inPublic(which)) return need
    const ctl = new AbortController(),
      late = setTimeout(() => ctl.abort(), PULL_MS)
    try {
      const { parts, bytes } = await pullImage(which, await e.arch(), AbortSignal.any([cut, ctl.signal]))
      clearTimeout(late)
      await e.load(which, parts, taker(bytes()).take)
    } catch {
      cut.throwIfAborted()
      return need
    } finally {
      clearTimeout(late)
      ctl.abort()
    }
    return e.need(image)
  }
  const ok = async (p: Promise<unknown>) => (await p, {})
  // One that the human let in for its own chats is no reason to take the pool's commands: only those ask for a room, say
  // what they need, or have an image made for no sandbox.
  const forPool = (owner: Owner) => {
    if (owner !== OWN && !o.gives())
      throw new HostError('refused', 'the human of that host gives it no commands of the pool')
  }
  const network = async (sandbox: boolean) => !sandbox || (await allow()).network
  const answers: { [O in Op]: (a: Ask<O>, x: Cx) => Answers[O] | Promise<Answers[O]> } = {
    state: async ({ ping }, { owner, e }) => {
      if (ping) return { state: 'ready', ...(owner !== OWN && !o.gives() && { pool: false as const }) }
      const { state, version, error } = await e.state(true)
      return { state, ...(version && { version }), ...(error && { error: o.redact(error) }) }
    },
    async place({ op: _, ...a }, { owner, cut, raw }) {
      const pool = a.need || a.cmd || (a.build && !a.sandbox)
      if (pool) forPool(owner)
      const { there, release } = await o.boxes.place(owner, a, cut)
      try {
        if (pool) forPool(owner) // it may have waited long
      } catch (e) {
        release()
        throw e
      }
      raw(async () => {
        if (!cut.aborted) await new Promise((gone) => cut.addEventListener('abort', gone, { once: true }))
        release()
      })
      return { there }
    },
    room: (_, { owner }) => (forPool(owner), o.boxes.room()),
    load: ({ image, parts }, { e, take }) => ok(e.load(image, parts, take)),
    async create({ name, image, dir, work }, { owner, e, cut }) {
      const { sandbox } = check(owner, name)
      const need = owner === OWN ? await e.need(image) : await lacks(e, image, cut)
      if (need) return { need, arch: await e.arch() }
      await e.create(name, image, await sizeOf(owner, name), { dir, sandbox, ...(work && { work }) })
      return {}
    },
    async up({ name }, { owner, e }) {
      const on = await network(check(owner, name).sandbox)
      if (!on && e.online(name)) await e.down(name) // turned off since
      await e.up(name, await sizeOf(owner, name))
      await room(owner, name)
      check(owner, name)
      return { network: on }
    },
    remove: ({ name }, { owner }) => ok(o.boxes.remove(owner, name)),
    async image({ image }, { owner, e }) {
      const tree = (await e.labels(image))?.['duckdock.tree']
      if (!tree) return {}
      o.boxes.asked(owner)
      return { tree }
    },
    async commit({ name, image, project, tree }, { owner, e }) {
      check(owner, name)
      await room(owner, name) // docker pauses it from here on: the guard cannot ask it
      await e.commit(name, image, { 'duckdock.project': project, 'duckdock.tree': tree })
      await e.prune(['duckdock.project', project], image)
      return {}
    },
    leave: (_, { owner }) => (o.leave(owner), {}),
    async exec({ name, argv, stdin, op: _, ...x }, { owner, e, take, cut }) {
      check(owner, name)
      const run = (f?: string) => e.exec(name, argv, { ...x, signal: cut, ...(f && { stdin: Bun.file(f) }) })
      const r = await (stdin === undefined ? run() : spooled(take(stdin), run))
      if (!cut.aborted) check(owner, name)
      return r
    },
    async tty({ name, argv, op: _, ...x }, { owner, raw }) {
      const t = await o.boxes.tty(owner, name, argv, x)
      return raw(async (s) => {
        const { line } = taker(s.read)
        const typed = async () => {
          for (;;) {
            const m = parse(boxTyped, JSON.parse(await line()), '')
            if ('typed' in m) t.type(Buffer.from(m.typed, 'base64'))
            else t.size(m.cols, m.rows)
          }
        }
        typed().catch(() => (t.kill(), s.kill())) // it closed, or broke the rules
        try {
          for await (const b of t.shows) await s.write(b)
          await s.end()
        } finally {
          t.ended()
        }
      })
    },
    out: ({ name, argv, dir, stdin }, { owner, e, take, raw }) =>
      new Promise((answer, fail) => {
        check(owner, name)
        spooled(
          take(stdin),
          (f) => new Promise<void>((done) => answer(raw((s) => e.out(name, argv, dir, f, s).finally(done)))),
        ).catch(fail)
      }),
    async net({ name }, { owner, e, raw }) {
      const { sandbox, build } = check(owner, name)
      if (!(await network(sandbox)))
        throw new HostError('refused', 'the human of that host gives its sandboxes no internet')
      return raw((s) => e.net(name, build && owner !== OWN ? buildNet(s) : s))
    },
    netImage: (_, { owner, e, raw }) => raw((s) => e.netImage(owner === OWN ? s : buildNet(s))),
  }
  return async function serve(owner: Owner, s: End) {
    const say = (m: object) => s.write(text.encode(rpcLine({ id: 1, ...m })))
    try {
      const { line, take, rest } = taker(s.read)
      const first = await line()
      const cut = new AbortController()
      let then: ((s: End) => Promise<void>) | undefined, gone: Promise<void> | undefined
      try {
        const a = askOf(first)
        const left = ('stdin' in a && a.stdin) || (a.op === 'load' ? imageBytes(a.parts) : 0)
        // The one that asks sends nothing past what goes with the ask: the stream's end means that it waits no more.
        const watch = () => {
          gone ??= (async () => {
            for await (const _ of rest());
          })()
            .catch(() => {})
            .finally(() => cut.abort())
        }
        if (!left && a.op !== 'out' && a.op !== 'tty' && a.op !== 'net' && a.op !== 'netImage') watch()
        const cx: Cx = {
          owner,
          e: o.boxes.engineOf(owner),
          async *take(n) {
            yield* take(n)
            if (a.op === 'exec') watch()
          },
          cut: cut.signal,
          raw: (f) => ((then = f), {}),
        }
        const result = await (answers[a.op] as (a: BoxAsk, x: Cx) => unknown)(a, cx)
        void say({ result })
      } catch (e) {
        const kind = e instanceof HostError ? { kind: e.kind } : {}
        void say({ error: { message: o.redact((e as Error).message), ...kind } })
      }
      if (then) await then({ ...s, read: rest() })
      else await s.end()
    } catch {
      s.kill() // the one that asks went away, or its network's image did not get made: its next ask says why
    }
  }
}
