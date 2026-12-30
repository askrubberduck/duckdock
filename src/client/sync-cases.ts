// Chat event delivery through a real hostd, run by sync.test.ts for each client the store runs on: the TUI's
// (client/sync.test.ts, hosts/conn.ts) and the app's (serve/sync.test.ts, ws.ts over `duckdock serve`). hostd's output cap
// is lowered so a few messages of 100 KB stand for a long history.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'

import { fake } from '../adapters/fake.ts'
import { startServer } from '../hostd/server/server.ts'
import { limits } from '../node/limits.ts'
import type { SessionEvent, SessionId } from '../protocol.ts'
import { stopHostd, testHome, until } from '../test-hostd.ts'
import { createClient } from './hosts/conn.ts'
import { connect, hasOlder, loadOlder, rows, select, state } from './store.ts'
import type { Client } from './types.ts'

export { MAIN } from '../serve/serve-fixture.ts'
// The client under test: its host's name for the store, and how to take it down and back.
interface Under {
  name: string
  host: string
  client: Client
  up(): boolean
  down(): Promise<void> // and stays down until back
  back(): Promise<unknown>
  cut(): void // drops its connection; it comes back by itself
  stop(): Promise<void>
}

export async function syncCases(make: (home: string) => Promise<Under>) {
  const home = await testHome('dd-sync-')
  const server = (await startServer(
    home,
    () => fake,
    undefined,
    undefined,
    undefined,
    undefined,
    () => false,
  ))! // bridges spawned here are this hostd's children
  const cap = limits.outBytes
  limits.outBytes = 256 << 10 // replies carry 64 KB at most
  const was = process.env.DUCKDOCK_HOME
  process.env.DUCKDOCK_HOME = home
  const driver = createClient(['local']) // drives the chats, also while the client under test is down
  const K = await make(home)
  afterAll(async () => {
    limits.outBytes = cap
    if (was === undefined) delete process.env.DUCKDOCK_HOME
    else process.env.DUCKDOCK_HOME = was
    await K.stop()
    for (const h of driver.hosts()) await driver.removeHost(h.name)
    await server.stop()
    await stopHostd(home)
    await rm(home, { recursive: true, force: true })
  })

  // before: not subscribed, so the driver gets no live events
  const newest = async (s: SessionId) =>
    (
      await driver.call('local', 'session.events', { session: s, since: 0, limit: 1, before: Number.MAX_SAFE_INTEGER })
    )[0]!
  let chats = 0
  async function chat() {
    const dir = join(home, `p${++chats}`)
    mkdirSync(dir)
    const project = (await driver.call('local', 'project.add', { path: dir })).id
    const ws = await driver.call('local', 'workspace.create', { project, mode: 'folder' })
    return (await driver.call('local', 'session.create', { workspace: ws.id, agent: 'claude', permission: 'bypass' }))
      .id
  }
  const turns = new Map<string, number>()
  async function send(s: SessionId, text: string) {
    const n = (turns.get(s) ?? 0) + 1
    turns.set(s, n)
    await driver.call('local', 'session.send', { session: s, text })
    await until(async () => {
      const e = await newest(s)
      return e.type === 'turn_end' && e.turn === n
    })
    return (await newest(s)).seq
  }
  // A client reads the events of the chat it opens only: k opened once its row is in.
  const open = async (k: string) => (await until(() => rows().some((r) => r.key === k)), select(k))
  const seqs = (k: string) => state.events.get(k)?.map((e) => e.seq) ?? []
  // The chat keeps events up to last, none missing or twice.
  const upTo = (k: string, last: number) =>
    seqs(k).at(-1) === last && seqs(k).every((x, i, a) => !i || x === a[i - 1]! + 1)

  // What the store's client passes on, with losses and failures put in on the way.
  const tap = {
    drop: null as ((e: SessionEvent) => boolean) | null, // the next live event this matches is lost
    fail: false, // session.events fails
    failed: 0,
    onRead: null as (() => void) | null, // once, as the next session.events is asked
    reads: 0,
    replies: [] as SessionEvent[][],
  }
  function tapped(c: Client): Client {
    return {
      ...c,
      on: (fn) => c.on((u) => (u.type === 'event' && tap.drop?.(u.event) ? void (tap.drop = null) : fn(u))),
      call: (async (host: string, method: string, p: any) => {
        if (method !== 'session.events') return c.call(host, method as never, p as never)
        tap.reads++
        if (tap.fail) throw (tap.failed++, new Error('hostd hiccup'))
        const cut = tap.onRead
        tap.onRead = null
        const r = c.call(host, 'session.events', p as never)
        cut?.()
        const evs = await r
        tap.replies.push(evs)
        return evs
      }) as Client['call'],
    }
  }

  describe(K.name, () => {
    beforeAll(async () => {
      await until(() => K.up() && driver.hosts()[0]!.connected)
      connect(tapped(K.client))
    })

    test('a live event lost on the way reaches the chat while connected, and one over the output cap comes cut, not dropped', async () => {
      const s = await chat(),
        k = `${K.host}/${s}`
      await open(k)
      await until(() => state.events.has(k))
      const reads = tap.reads
      tap.drop = (e) => e.session === s && e.type === 'assistant_text'
      let last = await send(s, 'hi')
      await until(() => upTo(k, last))
      expect(tap.reads - reads).toBe(1) // one read for the gap, not one per event after it

      last = await send(s, 'y'.repeat(300_000)) // its user, assistant_text and tool_call events are 300 KB each
      await until(() => upTo(k, last))
      const user = state.events.get(k)!.findLast((e) => e.type === 'user') as Extract<SessionEvent, { type: 'user' }>
      expect(user.text).toStartWith('yyyy')
      expect(user.text.length).toBeLessThan(300_000)
      expect(tap.reads - reads).toBe(1)
    })

    test("a lost last event, with nothing after it, is read once the chat's lastSeq shows it", async () => {
      const s = await chat(),
        k = `${K.host}/${s}`
      await open(k)
      await until(() => state.events.has(k))
      const reads = tap.reads
      tap.drop = (e) => e.session === s && e.type === 'turn_end' // then only the chat's row changes (idle)
      const last = await send(s, 'hi')
      await until(() => upTo(k, last))
      expect(tap.reads - reads).toBe(1)
    })

    test('after an outage with a backlog over the output cap the host comes back, the chat shows its newest events and pages back to the first; a drop mid-read recovers', async () => {
      const s = await chat(),
        k = `${K.host}/${s}`
      await open(k)
      const first = await send(s, 'first')
      await until(() => upTo(k, first))
      await K.down()
      let last = 0
      for (let i = 0; i < 4; i++) last = await send(s, String(i).repeat(100_000)) // ~1.2 MB of events
      tap.onRead = K.cut // the first read once back: its connection drops before the answer
      tap.replies = []
      await K.back()
      await until(() => K.up() && upTo(k, last), 20000)
      while (hasOlder(k)) await loadOlder(k)
      expect(seqs(k)).toEqual(Array.from({ length: last }, (_, i) => i + 1))
      for (const evs of tap.replies) expect(Buffer.byteLength(JSON.stringify(evs))).toBeLessThan(limits.outBytes)
      expect(tap.replies.filter((r) => r.length && r[0]!.session === s).length).toBeGreaterThan(1) // the history came in bounded pages

      // The whole history asked for at once: its newest that fit, under the cap.
      const all = await driver.call('local', 'session.events', {
        session: s,
        since: 0,
        before: Number.MAX_SAFE_INTEGER,
      })
      expect(all.at(-1)!.seq).toBe(last)
      expect(Buffer.byteLength(JSON.stringify(all))).toBeLessThan(limits.outBytes)
    }, 30000)

    test("chats that each gained a reply's worth while the client was away all load once it is back: reading them does not cut its connection", async () => {
      const ss: SessionId[] = []
      for (let i = 0; i < 6; i++) ss.push(await chat())
      for (const s of ss) await open(`${K.host}/${s}`) // each read once: all re-read when the host is back
      await until(() => ss.every((s) => state.events.has(`${K.host}/${s}`)))
      await K.down()
      const last = new Map<string, number>()
      for (const s of ss) for (let i = 0; i < 3; i++) last.set(s, await send(s, 'z'.repeat(20_000))) // events under the cut, replies full
      await K.back()
      await until(() => K.up() && ss.every((s) => upTo(`${K.host}/${s}`, last.get(s)!)), 20000)
    }, 40000)

    test("after a chat runs, the client's rows are hostd's own lists", async () => {
      const s = await chat()
      await send(s, 'hi')
      const hostd = async () => ({
        projects: await driver.call('local', 'project.list', {}),
        workspaces: await driver.call('local', 'workspace.list', {}),
        sessions: await driver.call('local', 'session.list', {}),
      })
      const mine = () => {
        const { projects, workspaces, sessions } = K.client.hosts().find((h) => h.name === K.host)!
        return { projects, workspaces, sessions }
      }
      await until(async () => Bun.deepEquals(mine(), await hostd()), 10_000, "the client's rows").catch(() => {})
      expect(mine()).toEqual(await hostd())
    })

    test('a read that fails is tried again by itself, with nothing else happening, until the host answers', async () => {
      tap.fail = true
      tap.failed = 0
      const s = await chat(),
        k = `${K.host}/${s}`
      await open(k)
      await until(() => tap.failed >= 2) // the first read and a retry
      tap.fail = false
      await until(() => state.events.has(k))
      const last = await send(s, 'after')
      await until(() => upTo(k, last))
    })

    // ws.ts dropped hostd's load push, so the chart in Settings › Host stood still after its first read. A frontend's
    // connection asks for the push itself (hosts/conn.ts host.load); it comes each LOAD_EVERY_MS.
    test('the load push reaches the client', async () => {
      let got = false
      const off = K.client.on((u) => void (u.type === 'load' && u.host === K.host && (got = true)))
      try {
        await until(() => got, 10_000, 'a load update')
      } finally {
        off()
      }
    }, 15_000)
  })
}
