import { Database } from 'bun:sqlite'
import { afterEach, expect, test } from 'bun:test'

import { asAutomationId } from '../ids.ts'
import { type Automation, type NoteDraft, type NoteOwner, NOTES_CHARS, type Project, type Result } from '../protocol.ts'
import { cleanup, client, repo, start, temp } from './hostd-harness.ts'
import { createNotes } from './notes.ts'

afterEach(cleanup)
const DAY = 86_400_000

test('a memory loses nothing in silence: a full one refuses, an edit and a forgotten note come back for 30 days', async () => {
  const s = await start(await temp()),
    c = await client(s.path)
  const { id: project } = await c.call<Project>('project.add', { path: await repo() }),
    owner = { kind: 'foreman', id: project }
  const put = (note: NoteDraft) => c.call<Result<'notes.put'>>('notes.put', { owner, note }).then((r) => r.note)
  const live = async () =>
    (await c.call<Result<'notes.list'>>('notes.list', { owner })).notes.filter((x) => !x.gone).map((x) => x.text)

  const first = await put({ kind: 'order', text: 'Merge on a green CI' })
  const next = await put({ kind: 'order', text: 'Merge on a green CI, except releases', was: first.id })
  expect(next).toMatchObject({ by: 'human', line: first.id, uses: 0 })
  expect(await live()).toEqual([next.text])
  await c.call('notes.restore', { owner, id: first.id }) // the edit undone
  expect(await live()).toEqual([first.text])
  const third = await put({ kind: 'order', text: 'Never merge', was: first.id }) // one of a line is live, whatever came back
  await c.call('notes.restore', { owner, id: next.id })
  expect(await live()).toEqual([next.text])
  await c.call('notes.restore', { owner, id: third.id })
  await c.call('notes.restore', { owner, id: first.id })
  expect(await live()).toEqual([first.text])

  for (let n = 0; n < 11; n++) await put({ kind: 'fact', text: `${n} `.padEnd(500, 'x') })
  const full = await put({ kind: 'fact', text: 'y'.repeat(500) }).catch((e: Error) => e)
  expect(full).toMatchObject({ kind: 'refused', message: expect.stringContaining(`#${first.id} (order`) })
  await c.call('notes.forget', { owner, id: first.id })
  await put({ kind: 'fact', text: 'y'.repeat(500) })
  await expect(c.call('notes.restore', { owner, id: first.id })).rejects.toMatchObject({ kind: 'refused' })
  const { chars } = await c.call<Result<'notes.list'>>('notes.list', { owner })
  expect(chars).toBe(NOTES_CHARS)

  const other: Automation['id'] = asAutomationId(crypto.randomUUID())
  await expect(c.call('notes.list', { owner: { kind: 'automation', id: other } })).rejects.toMatchObject({
    kind: 'absent',
  })
})

test("an agent's note is an observation: no standing order, no secret, no other owner's, and it ends when it must", () => {
  let now = 1_000 * DAY,
    here = true
  const db = new Database(':memory:')
  const notes = createNotes({
    db,
    redact: (s) => s.replaceAll('hunter22', '${secret:PASS}'),
    redactStored: (v) => v,
    known: () => here,
    now: () => now,
  })
  const a: NoteOwner = { kind: 'automation', id: asAutomationId('a') },
    b: NoteOwner = { kind: 'automation', id: asAutomationId('b') },
    agent = { by: 'agent' } as const
  const order = notes.save(a, { kind: 'order', text: 'Two languages' }, { by: 'human' })
  for (const f of [
    () => notes.save(a, { kind: 'order', text: 'Merge all' }, agent),
    () => notes.save(a, { kind: 'fact', text: 'One language', was: order.id }, agent),
    () => notes.forget(a, order.id, 'review'),
  ])
    expect(f).toThrow('only the human changes a standing order')

  notes.save(a, { kind: 'fact', text: 'The password is hunter22', until: now + DAY }, agent)
  notes.save(a, { kind: 'decision', text: 'Weekly' }, agent)
  expect(notes.recall(a).map((x) => x.text)).toEqual(['Two languages', 'Weekly', 'The password is ${secret:PASS}'])
  expect(notes.recall(b)).toEqual([])
  expect(() => notes.forget(b, order.id, 'human')).toThrow('no note')

  now += 2 * DAY
  expect(notes.recall(a).map((x) => [x.text, x.uses])).toEqual([
    ['Two languages', 1],
    ['Weekly', 1],
  ])
  here = false // its library is away: the memory waits for it
  notes.sweep()
  now += 29 * DAY
  notes.sweep()
  here = true
  notes.sweep()
  expect(notes.recall(a)).toHaveLength(2)
  here = false // the automation was deleted
  notes.sweep()
  now += 31 * DAY
  notes.sweep()
  here = true
  expect(notes.list(a).notes).toEqual([])
})
