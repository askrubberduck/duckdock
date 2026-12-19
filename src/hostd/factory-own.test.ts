// A project's line ([factory.steps], protocol/factory-steps.ts lineOf) as hostd runs it: built-in steps set up by the
// project. Scripted agents, a fake gh.
import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Session } from '../protocol.ts'
import { openDb } from './db.ts'
import { git } from './git.ts'
import { act, aTick, cleanup, commit, fakeGh, ids, line, seats, temp, until, waitStatus } from './hostd-harness.ts'

afterEach(cleanup)
const { prIs } = fakeGh()

type Line = Awaited<ReturnType<typeof line>>
const set = (l: Line, factory: object) => l.c.call('settings.setLocal', { project: l.p.id, patch: { factory } })
const reviewer = (l: Line, n = 0) =>
  until(() => (l.a.revs[n]?.sends.length ? l.a.revs[n]! : null), 10_000, 'the reviewer')
const judge = async (l: Line, n = 0) => {
  const r = await reviewer(l, n)
  const criteria = ids(r.sends[0]!).map((id) => ({ id, pass: true, evidence: 'seen' }))
  await l.c.call('factory.verdict', { token: r.token, criteria, notes: '' })
  r.emits[0]!({ type: 'turn_complete' })
}

test("a project's settings shape its built-in steps; a run keeps the line it started with", async () => {
  const l = await line('commit', { ...seats(1), check: ['nope'] }) // a check that fails: no such script
  await set(l, { steps: { check: { off: true }, review: { when: { paths: 'src/**' } } } })
  await l.enqueue('ENG-1')
  const it = await l.reach('ENG-1', 'pr') // its diff is f1.txt: no check, no review
  expect([it.steps?.map((s) => s.id), it.verdict?.pass]).toEqual([['build', 'pr', 'window'], undefined])
  // another's push to its PR that touches what its review reads: judged, by the new head's paths
  const other = await temp()
  await git(other, ['clone', '-q', (await git(l.src, ['remote', 'get-url', 'origin'])).trim(), '.'])
  await git(other, ['checkout', '-q', 'duckdock/eng-1'])
  mkdirSync(join(other, 'src'))
  writeFileSync(join(other, 'src', 'a.ts'), 'export {}\n')
  await git(other, ['add', '.'])
  await commit(other, 'after the pull request')
  await git(other, ['push', '-q', 'origin', 'HEAD'])
  const head = (await git(other, ['rev-parse', 'HEAD'])).trim()
  prIs({ state: 'OPEN', headRefOid: head, isDraft: false, mergeable: 'MERGEABLE', statusCheckRollup: [] })
  expect((await l.reach('ENG-1', 'review')).sha).toBe(head)
  await judge(l)
  await l.reach('ENG-1', 'pr')
  prIs(null)

  await set(l, { steps: { check: { off: true }, review: { when: { paths: '*.txt' } } } })
  await l.enqueue('ENG-2')
  await reviewer(l, 1)
  // a line that cannot be: nothing new starts and the project says why; what runs goes on
  await set(l, { steps: { check: { after: 'lint' } } })
  await l.enqueue('ENG-3')
  await judge(l, 1)
  await l.reach('ENG-2', 'pr')
  await aTick()
  expect((await l.item('ENG-3')).state).toBe('queued')
  expect((await l.list()).projects[l.p.id]?.settingsError).toBe(
    'factory.steps.check.after must be left out: check is a built-in step',
  )
  await set(l, { steps: { check: { after: null }, review: { off: true } } })
  await l.reach('ENG-3', 'pr')
  expect(l.a.revs).toHaveLength(2)
})

test('a trusted file whose line does not parse: nothing starts and the project says why; the rest of it holds', async () => {
  const l = await line('commit', { ...seats(0) })
  await l.c.call('project.setTrust', { project: l.p.id, mode: 'trusted' })
  mkdirSync(join(l.src, '.duckdock'))
  const file = (s: string) => writeFileSync(join(l.src, '.duckdock', 'settings.toml'), `[factory]\nmaxTurns = 7\n${s}`)
  file('[factory.steps.review]\nwhen = { label = "ui" }\n') // without the key, the review would always be
  await l.enqueue('ENG-1')
  await aTick()
  expect((await l.item('ENG-1')).state).toBe('queued')
  const { projects } = await l.list()
  expect(projects[l.p.id]).toMatchObject({
    config: { maxTurns: 7 },
    settingsError: 'unknown setting project.factory.steps.review.when.label',
  })
  file('[factory.steps.review]\nwhen = { labels = "ui" }\n')
  await l.reach('ENG-1', 'pr')
})

test("a run keeps the model row of its review too, whatever the project's line is now", async () => {
  const l = await line('held', seats(1))
  const tasks = Object.fromEntries(['review', 'opinion'].map((k) => [k, { models: [{ agent: 'codex', model: k }] }]))
  await l.c.call('settings.setLocal', { project: l.p.id, patch: { tasks } })
  await set(l, { steps: { review: { row: 'opinion' } } })
  await l.enqueue('ENG-1')
  await l.reach('ENG-1', 'build')
  const emit = await until(() => l.a.emits[0], 10_000, 'the prompt')
  await set(l, { steps: { check: { after: 'lint' } } })
  const ws = (await l.c.call<Session[]>('session.list'))[0]!.workspace
  writeFileSync(join(ws.dir, 'f1.txt'), 'x')
  await git(ws.dir, ['add', '.'])
  await commit(ws.dir, 'work')
  emit({ type: 'turn_complete' })
  await reviewer(l)
  const { reviewer: at } = (await l.item('ENG-1')) as unknown as { reviewer: string }
  expect((await l.c.call<Session[]>('session.list')).find((s) => s.id === at)?.model).toBe('opinion')
})

test("a step's minutes end: the item is the human's, its chat stopped; their go starts the clock again", async () => {
  const l = await line('held', { steps: { build: { minutes: 5 } } })
  await l.enqueue('ENG-1')
  await l.reach('ENG-1', 'build')
  await until(() => l.a.sends[0], 10_000, 'the prompt')
  openDb(l.home).raw.run('UPDATE factory_items SET step_at = step_at - 301000')
  const it = await l.reach('ENG-1', 'hold')
  l.a.emits[0]!({ type: 'turn_complete' })
  await waitStatus(l.c, it.session!, 'idle')
  expect([it.why, l.a.interrupts()]).toEqual([{ code: 'late', args: { step: 'build', n: 5 } }, 1])
  await act(l.c, l.p.id, 'ENG-1', { do: 'rework', note: 'smaller' })
  await l.reach('ENG-1', 'build')
  await aTick()
  expect((await l.item('ENG-1')).state).toBe('build')
})
