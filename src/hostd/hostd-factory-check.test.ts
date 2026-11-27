// The factory line's check ([factory] check: [scripts.run] names, factory-line.ts check): run in the worktree as a code item enters reviewing,
// before the reviewer. Scripted agents (the reviewer held) and a fake gh.
import { expect, test } from 'bun:test'

import { fakeGh, until, seats, shared } from './hostd-harness.ts'
import { limits } from './limits.ts'

fakeGh()
const h = shared() // after fakeGh: its gh on PATH before this hostd starts

// The line with check as the project's two run scripts, run in order: "a" (true), then "b" (command).
async function checked(mode: 'commit', factory: object, command: string) {
  const l = await h.line(mode, { ...factory, check: ['a', 'b'] })
  await l.c.call('settings.setLocal', {
    project: l.p.id,
    patch: { scripts: { run: { a: { command: 'true' }, b: { command } } } },
  })
  return l
}

test("a failing check goes back to the builder with its output's tail, no reviewer; past the retries the human's", async () => {
  const { c, p, a, reach, list } = await checked(
    'commit',
    { ...seats(1), retries: 1 },
    'echo early; echo boom-tail >&2; exit 3',
  )
  await c.call('factory.enqueue', { project: p.id, key: 'ENG-1' })
  const msg = await until(() => a.sends[1] ?? null, 10_000, 'the builder told')
  expect(msg).toContain('failed on your work (b: exit 3)')
  expect(msg).toContain('early\nboom-tail')
  const done = await reach('ENG-1', 'waiting-human')
  expect(done.reason).toBe('check failed: b: exit 3')
  expect(a.revs).toEqual([])
  expect((await list()).log.map((l) => l.to)).toEqual([
    'proposed',
    'queued',
    'working',
    'claimed',
    'reviewing',
    'working',
    'claimed',
    'reviewing',
    'waiting-human',
  ])
})

test("a passing check starts the reviewer with its output's tail in the prompt", async () => {
  const { c, p, a } = await checked('commit', seats(1), 'echo all-green-42')
  await c.call('factory.enqueue', { project: p.id, key: 'ENG-2' })
  const i = await until(() => (a.revs[0]?.sends.length ? a.revs[0]! : null), 10_000, "the reviewer's prompt")
  expect(i.sends[0]).toContain("The project's check passed; its output's end:\n\n---\nall-green-42\n---")
  expect(a.sends.length).toBe(1)
})

test('a check past its cap counts as a failure', async () => {
  const was = limits.factoryCheckMs
  limits.factoryCheckMs = 300
  try {
    const { c, p, a, reach } = await checked('commit', { ...seats(1), retries: 0 }, 'sleep 5')
    await c.call('factory.enqueue', { project: p.id, key: 'ENG-3' })
    expect((await reach('ENG-3', 'waiting-human')).reason).toBe('check failed: b: timed out after 0.3 s')
    expect(a.revs).toEqual([])
  } finally {
    limits.factoryCheckMs = was
  }
})

test('a check names a script the project lacks: it fails with that name', async () => {
  const { c, p, reach } = await h.line('commit', { ...seats(1), retries: 0, check: ['nope'] })
  await c.call('factory.enqueue', { project: p.id, key: 'ENG-4' })
  expect((await reach('ENG-4', 'waiting-human')).reason).toBe('check failed: nope: no such script in [scripts.run]')
})
