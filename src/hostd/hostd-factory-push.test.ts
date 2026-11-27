// factory notifications: hostd says a project's factory.list changed, on a factory call and on its own moves; a still
// line says nothing.
import { expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { openDb } from './db.ts'
import { aTick, fakeGh, until, shared } from './hostd-harness.ts'

fakeGh()
const h = shared() // after fakeGh: its gh on PATH before this hostd starts

test("a factory call and the line's own moves each say factory {project}; a still line says nothing", async () => {
  const { c, p, a, reach } = await h.line('held')
  const said = () => c.notes.filter((n) => n.method === 'factory')
  await c.call('factory.enqueue', { project: p.id, key: 'ENG-1' })
  expect(said().at(-1)?.params).toEqual({ project: p.id }) // with the call, not a tick later
  await reach('ENG-1', 'working')
  await until(() => (a.emits.length ? true : null), 10_000, 'its prompt')
  const n = said().length
  a.emits[0]!({ type: 'question', id: 'q1', questions: [{ text: '?', options: [{ label: 'y' }] }] }) // no call: the line moves on its own
  await until(() => (said().length > n ? true : null), 5_000, 'the ask said')
  await aTick()
  const m = said().length
  await aTick()
  expect(said().length).toBe(m)
})

test('a factory project changed outside any call says factory {project}: its settings file, another connection', async () => {
  const { c, p, src, home } = await h.line('held')
  const said = () => c.notes.filter((n) => n.method === 'factory').length
  await c.call('project.setTrust', { project: p.id, mode: 'trusted' })
  await aTick()
  let n = said()
  mkdirSync(join(src, '.duckdock'), { recursive: true })
  writeFileSync(join(src, '.duckdock/settings.toml'), '[factory]\nwip = 3\n') // its configured wip moves
  await until(() => (said() > n ? true : null), 5_000, 'the file edit said')
  n = said()
  openDb(home).setSettings(`factory:${p.id}`, { paused: true }) // a write hostd did not make
  await until(() => (said() > n ? true : null), 5_000, 'the other connection said')
})
