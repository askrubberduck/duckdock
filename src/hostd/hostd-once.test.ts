import { afterEach, expect, test } from 'bun:test'

import type { Session, SessionEvent, Workspace } from '../protocol.ts'
import { chat, cleanup, client, manual, start, temp, until } from './hostd-harness.ts'

afterEach(cleanup)

test('session.send with the same rid twice, the second after a reconnect, gives one user event and one adapter send', async () => {
  const m = manual(),
    srv = await start(await temp(), m.factory)
  const c = await client(srv.path)
  const s = await chat(c, await temp(), 'folder')
  const send = { session: s.id, text: 'go', rid: 'r-send' }
  const r = await c.call('session.send', send)
  c.close() // the answer lost: the client sends it again on its next connection
  const c2 = await client(srv.path)
  expect(await c2.call('session.send', send)).toEqual(r)
  await until(() => m.seen.sends.length || null, 3000, 'a send')
  await Bun.sleep(100)
  expect(m.seen.sends).toEqual(['go'])
  const es = await c2.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  expect(es.filter((e) => e.type === 'user')).toHaveLength(1)
})

test('session.create with the same rid twice makes one chat', async () => {
  const srv = await start(await temp()),
    c = await client(srv.path)
  const p = await c.call('project.add', { path: await temp() })
  const w = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'folder' })
  const create = { workspace: w.id, agent: 'claude', permission: 'bypass', rid: 'r-create' }
  const [a, b] = await Promise.all([
    c.call<Session>('session.create', create),
    c.call<Session>('session.create', create),
  ])
  const later = await c.call<Session>('session.create', create)
  expect([b.id, later.id]).toEqual([a.id, a.id])
  expect((await c.call<Session[]>('session.list')).filter((x) => x.workspace.id === w.id)).toHaveLength(1)
  const other = await c.call<Session>('session.create', { ...create, rid: 'r-other' })
  expect(other.id).not.toBe(a.id)
})

test('a rid survives a hostd restart', async () => {
  const home = await temp()
  const first = await start(home),
    c0 = await client(first.path)
  const p = await c0.call('project.add', { path: await temp() })
  const w = await c0.call<Workspace>('workspace.create', { project: p.id, mode: 'folder', rid: 'r-ws' })
  const s = await c0.call<Session>('session.create', { workspace: w.id, agent: 'claude', rid: 'r-chat' })
  c0.close()
  await first.stop()
  const c = await client((await start(home)).path)
  expect((await c.call<Session>('session.create', { workspace: w.id, agent: 'claude', rid: 'r-chat' })).id).toBe(s.id)
  expect((await c.call<Workspace>('workspace.create', { project: p.id, mode: 'folder', rid: 'r-ws' })).id).toBe(w.id)
  expect(await c.call<Session[]>('session.list')).toHaveLength(1)
  await expect(c.call('session.send', { session: s.id, text: 'x', rid: 'r-chat' })).rejects.toThrow(
    'rid r-chat was a session.create',
  )
})
