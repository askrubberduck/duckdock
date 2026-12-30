import { afterEach, expect, test } from 'bun:test'

import { fake } from '../../adapters/fake.ts'
import { type AdapterStart, READ_DENIED_TOOLS, type Session, type SessionEvent } from '../../protocol.ts'
import { chat, cleanup, client, repo, start, temp, until, waitStatus } from '../hostd-harness.ts'

afterEach(cleanup)

const subchatRig = async () => {
  const starts: AdapterStart[] = []
  const server = await start(await temp(), async (o) => (starts.push(o), fake(o)))
  const c = await client(server.path)
  const s = await chat(c, await repo(), 'worktree')
  await c.call('session.events', { session: s.id, since: 0 })
  await c.call('session.send', { session: s.id, text: 'one' })
  await waitStatus(c, s.id, 'idle')
  const list = async () => c.call<Session[]>('session.list')
  const at = (await list()).find((x) => x.id === s.id)!.lastSeq
  const sub = await c.call<Session>('session.fork', { session: s.id, seq: at, sub: true })
  const evs = (id: string) => c.call<SessionEvent[]>('session.events', { session: id, since: 0 })
  return { c, s, sub, starts, list, evs }
}

test("a subchat is its parent's read-only fork in its workspace; it leaves its parent's log alone; configure lifts read-only", async () => {
  const { c, s, sub, starts, list, evs } = await subchatRig()
  expect(sub).toMatchObject({ parent: s.id, readOnly: true, kind: 'chat', workspace: { id: s.workspace.id } })
  expect((await evs(s.id)).some((e) => e.type === 'handoff')).toBe(false)
  await expect(c.call('session.fork', { session: s.id, seq: 1, sub: true, newWorkspace: true })).rejects.toThrow(
    "a subchat stays in its parent's workspace",
  )

  await c.call('session.events', { session: sub.id, since: 0 })
  await c.call('session.send', { session: sub.id, text: 'why?' })
  await waitStatus(c, sub.id, 'idle')
  const st = starts.at(-1)!
  expect([st.readOnly, st.disallowedTools, st.servers]).toEqual([true, READ_DENIED_TOOLS, undefined])

  const n = starts.length
  const up = await c.call<Session>('session.configure', { session: sub.id, readOnly: false })
  expect(up.readOnly).toBeUndefined()
  await c.call('session.send', { session: sub.id, text: 'now write' })
  await waitStatus(c, sub.id, 'idle')
  await until(() => starts.length > n) // restarted with writes
  expect([starts.at(-1)!.readOnly, starts.at(-1)!.disallowedTools]).toEqual([undefined, undefined])
  await expect(c.call('session.configure', { session: s.id, readOnly: true })).rejects.toThrow(
    'only a subchat is made read-only',
  )
  expect((await list()).find((x) => x.id === sub.id)!.parent).toBe(s.id)
  c.close()
})

test("session.return puts a subchat's answer in its parent as a card; deliver frames it as a returned answer", async () => {
  const { c, s, sub, evs } = await subchatRig()
  await c.call('session.events', { session: sub.id, since: 0 })
  await c.call('session.send', { session: sub.id, text: 'side question' })
  await waitStatus(c, sub.id, 'idle')
  const answer = (await evs(sub.id)).findLast((e) => e.type === 'assistant_text')!
  await expect(c.call('session.return', { session: sub.id, seq: answer.seq - 1 })).rejects.toThrow('no answer')
  await expect(c.call('session.return', { session: s.id, seq: 1 })).rejects.toThrow('is no subchat')

  await c.call('session.return', { session: sub.id, seq: answer.seq })
  const card = (await evs(s.id)).findLast((e) => e.type === 'message')!
  expect(card).toMatchObject({ from: sub.id, returned: true, text: (answer as { text: string }).text })
  expect((await evs(sub.id)).findLast((e) => e.type === 'message_sent')).toMatchObject({
    id: card.type === 'message' && card.id,
    to: s.id,
  })
  expect((await c.call<Session[]>('session.list')).find((x) => x.id === s.id)!.pending).toBe(1)

  await c.call('session.deliver', { session: s.id, deliver: true })
  await waitStatus(c, s.id, 'idle')
  const u = (await evs(s.id)).findLast((e) => e.type === 'user')!
  expect(u).toMatchObject({ origin: { kind: 'chat', from: sub.id, returned: true } })
  expect(u.type === 'user' && u.text).toStartWith('The human returned this answer from subchat')
  c.close()
})

test("a chat's archive, restore and remove take its subchats with it; a subchat has none of its own", async () => {
  const { c, s, sub, list } = await subchatRig()
  const of = async (id: string) => (await list()).find((x) => x.id === id)
  await expect(c.call('session.fork', { session: sub.id, seq: 1, sub: true })).rejects.toThrow('has no subchats')
  const alone = await c.call<Session>('session.fork', { session: s.id, seq: 1, sub: true })
  await c.call('session.archive', { session: alone.id }) // the human's own, before its parent's
  await Bun.sleep(2) // its archivedAt before the parent's
  await c.call('session.archive', { session: s.id })
  expect((await of(sub.id))!.archivedAt).toBeNumber()
  await c.call('session.restore', { session: s.id })
  expect((await of(sub.id))!.archivedAt).toBeUndefined()
  expect((await of(alone.id))!.archivedAt).toBeNumber()
  await c.call('session.remove', { session: s.id })
  expect(await of(sub.id)).toBeUndefined()
  expect(await of(alone.id)).toBeUndefined()
  c.close()
})

test("a /btw aside asks its question in the fork's call, its reply on its row; the parent's log stays; keep, dismiss, a send the agent refused", async () => {
  let fail = false
  // the agent refuses the question (codex's turn/start, say): Adapter.send rejects
  const server = await start(await temp(), async (o) => {
    const a = await fake(o)
    return fail && o.readOnly ? { ...a, send: () => Promise.reject(new Error('turn/start refused')) } : a
  })
  const c = await client(server.path)
  const s = await chat(c, await repo(), 'worktree')
  await c.call('session.send', { session: s.id, text: 'one' })
  await waitStatus(c, s.id, 'idle')
  const list = () => c.call<Session[]>('session.list')
  const evs = (id: string) => c.call<SessionEvent[]>('session.events', { session: id, since: 0 })
  const of = async (id: string) => (await list()).find((x) => x.id === id)
  const before = await evs(s.id)
  const at = (await of(s.id))!.lastSeq

  await expect(c.call('session.fork', { session: s.id, seq: at, ask: 'why?' })).rejects.toThrow('ask needs sub')
  const a = await c.call<Session>('session.fork', { session: s.id, seq: at, sub: true, ask: 'why?' })
  expect(a).toMatchObject({ parent: s.id, aside: true, readOnly: true })
  await waitStatus(c, a.id, 'idle')
  const answer = (await evs(a.id)).findLast((e) => e.type === 'assistant_text')!
  expect(answer.type === 'assistant_text' && answer.text).toEndWith('why?') // the fake's echo of what it got
  expect((await of(a.id))!.reply).toEqual({ text: (answer as { text: string }).text, seq: answer.seq })
  expect(await evs(s.id)).toEqual(before) // no message, no handoff

  // a secret set after the answer: reply redacts it as session.events does, before its cap
  const key = 'value-of-btw-key-123'
  const k = await c.call<Session>('session.fork', { session: s.id, seq: at, sub: true, ask: `is ${key} live?` })
  await waitStatus(c, k.id, 'idle')
  expect((await of(k.id))!.reply!.text).toContain(key)
  await c.call('secret.set', { name: 'BTW_KEY', value: key })
  expect((await of(k.id))!.reply!.text).not.toContain(key)
  // a handler's own result (a row from the db, not withTasks) carries no reply at all
  expect((await c.call<Session>('session.rename', { session: k.id, title: 'renamed aside' })).reply).toBeUndefined()
  await c.call('session.remove', { session: k.id })

  await expect(c.call('session.configure', { session: a.id, aside: false, readOnly: false })).rejects.toThrow(
    'aside changes alone',
  )
  const kept = await c.call<Session>('session.configure', { session: a.id, aside: false })
  expect([kept.aside, kept.reply, kept.parent]).toEqual([undefined, undefined, s.id])

  const b = await c.call<Session>('session.fork', { session: s.id, seq: at, sub: true, ask: 'and?' })
  await waitStatus(c, b.id, 'idle')
  await c.call('session.remove', { session: b.id })
  expect(await of(b.id)).toBeUndefined()

  fail = true
  const n = (await list()).length
  await expect(c.call('session.fork', { session: s.id, seq: at, sub: true, ask: 'lost?' })).rejects.toThrow(
    'turn/start refused',
  )
  expect((await list()).length).toBe(n)
  c.close()
})
