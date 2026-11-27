// The readiness card (factory.ready): the facts enqueue checks, read from the ticket now (E1 and E8 among them, never
// refusing the card); an epic's open children, each with theirs; the brief and the factory's blocks shown are the
// prompt the builder gets; the line's protected globs. Scripted agents, the tracker as a relaying client has it.
import { expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { FactoryReady, Project, Result } from '../protocol.ts'
import { aTick, fakeGh, temp, until, shared } from './hostd-harness.ts'

fakeGh()
const h = shared() // after fakeGh: its gh on PATH before this hostd starts

const rig = async (factory: object = {}) => {
  const l = await h.line('hang', factory)
  l.tk.strict = true
  const ready = (key: string) => l.c.call<FactoryReady>('factory.ready', { project: l.p.id, key })
  return { ...l, ready }
}
const facts = (r: FactoryReady['rows'][number]) => Object.fromEntries(r.facts.map((f) => [f.id, [f.ok, f.detail]]))

test('1: facts from the ticket: tracker, criteria, kind, blockers, the line; each red one with its detail', async () => {
  const { ready, tk, enqueue } = await rig()
  tk.put('ENG-1', 'Do it.', { kind: 'research' })
  tk.put('ENG-2', 'Just do it.', { criteria: null, kind: null })
  tk.put('ENG-3', 'Wait.', {
    blockedBy: [
      { key: 'ENG-9', state: 'In Progress', category: 'started' },
      { key: 'ENG-8', state: 'Done', category: 'done' },
      { key: 'ENG-7', state: 'Canceled', category: 'canceled' },
    ],
  })
  tk.put('ENG-4', 'Old.', { category: 'done', state: 'Done' })
  tk.put('ENG-5', 'Odd.', { kind: 'chore' })
  const one = await ready('ENG-1')
  expect(one).toMatchObject({
    key: 'ENG-1',
    epic: false,
    line: {
      agent: 'claude',
      reviewers: ['codex', 'claude'],
      maxTurns: 30,
      maxUsd: 10,
      wip: 1,
      queued: 0,
      gate: null,
      halted: false,
      protected: ['.github/**', '.duckdock/**'],
    },
  })
  expect(facts(one.rows[0]!)).toEqual({
    tracker: [true, 'linear'],
    factory: [true, ''],
    open: [true, 'Todo'],
    criteria: [true, '1'],
    kind: [true, 'research'],
    blockers: [true, ''],
    line: [true, ''],
    epic: [true, '0'],
  })
  expect(one.judgments.map((j) => [j.id, j.answer, j.shadow])).toEqual(
    ['one_task', 'clear', 'fits', 'injected', 'duplicate'].map((id) => [id, null, true]),
  ) // no model admitted: shadow
  expect(one.rows[0]!.ready).toBe(true)
  expect(facts((await ready('ENG-2')).rows[0]!)).toMatchObject({ criteria: [false, '0'], kind: [false, ''] })
  const three = (await ready('ENG-3')).rows[0]!
  expect([facts(three).blockers, three.ready]).toEqual([[false, 'ENG-9 In Progress'], true]) // a done or canceled blocker is cleared; an open one: it waits on the line
  expect(facts((await ready('ENG-4')).rows[0]!).open).toEqual([false, 'Done'])
  expect(facts((await ready('ENG-5')).rows[0]!).kind).toEqual([false, 'chore']) // no kind of this project
  await enqueue('ENG-1', 'Do it.', { kind: 'research' })
  const on = facts((await ready('ENG-1')).rows[0]!).line!
  expect([on[0], ['queued', 'working'].includes(on[1] as string)]).toEqual([false, true])
  // E1: a row of its own, the card still there
  const gone = await ready('ENG-404')
  expect([gone.title, gone.rows.length, gone.rows[0]!.ready, gone.rows[0]!.brief]).toEqual(['', 1, false, ''])
  expect(facts(gone.rows[0]!)).toEqual({
    tracker: [false, expect.stringContaining("ENG-404 is no ticket of this repo's mapped tracker")],
    factory: [true, ''],
  })
}, 30_000)

test("2: the brief and the factory's blocks shown are the prompt the builder gets as its run starts, in its order", async () => {
  const { ready, tk, c, p, a, item, reach } = await rig({
    kinds: { code: { instruction: 'Run bun test before you commit.' } },
  })
  tk.put('ENG-1', 'One, as the card read it.', { title: 'first' })
  const row = (await ready('ENG-1')).rows[0]!,
    brief = row.brief
  expect(row.blocks.map((b) => b.id)).toEqual(['instruction', 'kind']) // no lessons, no past tasks yet
  expect(row.blocks[0]!.text).toStartWith('duckdock factory: do the task below in this worktree.')
  expect(row.blocks[1]!.text).toContain('Run bun test before you commit.')
  await c.call('factory.enqueue', { project: p.id, key: 'ENG-1' })
  await reach('ENG-1', 'working')
  expect((await item('ENG-1')).prompt).toBe(brief)
  const sent = await until(async () => a.sends.find((x) => x.includes(brief)) ?? null, 10_000, 'the brief sent')
  const at = [row.blocks[0]!.text, row.blocks[1]!.text, brief].map((x) => sent.indexOf(x))
  expect([at.every((n) => n >= 0), [...at].sort((x, y) => x - y)]).toEqual([true, at])
}, 30_000)

test("3: an epic lists its open children, each with its facts; the line's protected globs, not paths its briefs name", async () => {
  const { ready, tk } = await rig({ protected: ['src/protocol.ts'] })
  tk.put('ENG-11', 'Touch `.github/workflows/ci.yml` and src/a.ts.', { title: 'ready kid' })
  tk.put('ENG-12', 'Something.', { title: 'vague kid', criteria: null })
  tk.put('ENG-10', 'All of it.', {
    title: 'epic',
    children: ['ENG-11', 'ENG-12', { key: 'ENG-13', category: 'done', state: 'Done' }],
  })
  const e = await ready('ENG-10')
  expect(e).toMatchObject({ key: 'ENG-10', title: 'epic', epic: true })
  expect(e.rows.map((r) => [r.key, r.ready])).toEqual([
    ['ENG-11', true],
    ['ENG-12', false],
  ])
  expect(facts(e.rows[1]!).criteria).toEqual([false, '0'])
  expect(e.line.protected).toEqual(['src/protocol.ts'])
}, 30_000)

test('4: E8: no trusted [factory], or a folder that is no git repo, is a red fact of each row; the card stays', async () => {
  const { ready, tk, c, p, src } = await rig()
  tk.put('ENG-1', 'Do it.')
  expect((await ready('ENG-1')).rows[0]!.ready).toBe(true)
  await c.call('settings.setLocal', { project: p.id, patch: { factory: null } })
  mkdirSync(join(src, '.duckdock'), { recursive: true })
  writeFileSync(join(src, '.duckdock/settings.toml'), '[factory]\nwip = 1\n') // the project file's, never trusted here
  const bare = (await ready('ENG-1')).rows[0]!
  expect([bare.ready, facts(bare).factory![0], String(facts(bare).factory![1])]).toEqual([
    false,
    false,
    expect.stringContaining('has no factory settings ([factory] in its settings)'),
  ])
  expect(facts(bare).criteria).toEqual([true, '1']) // the ticket's own facts still read
  const folder = await c.call<Project>('project.add', { path: await temp() })
  const none = await c.call<FactoryReady>('factory.ready', { project: folder.id, key: 'ENG-1' })
  expect(none.rows.flatMap((r) => r.facts.filter((f) => f.id === 'factory').map((f) => [f.ok, f.detail]))).toEqual([
    [false, expect.stringContaining('is not a git repo')],
  ])
}, 30_000)

test('factory.enqueue retried with its rid after the item went off the line starts no second run', async () => {
  const l = await h.line('held')
  const first = await l.enqueue('ENG-1', 'x', {}, { rid: 'r-enq' })
  await until(() => l.a.tokens[0] ?? null, 10_000, "the builder's agent")
  await l.c.call('factory.stop', { project: l.p.id, key: 'ENG-1' })
  await l.c.call('factory.resolve', { project: l.p.id, key: 'ENG-1', to: 'dropped' })
  const again = await l.c.call<Result<'factory.enqueue'>>('factory.enqueue', {
    project: l.p.id,
    key: 'ENG-1',
    rid: 'r-enq',
  })
  expect(again.items).toEqual([first]) // the first call's answer, run 1
  await aTick()
  expect([(await l.item('ENG-1')).state, l.a.tokens.length]).toEqual(['dropped', 1])
  // An epic's: a retry while its children go on joins that run, never a part of them.
  l.tk.put('ENG-11', 'One.')
  l.tk.put('ENG-12', 'Two.')
  l.tk.put('ENG-10', 'Both.', { title: 'epic', children: ['ENG-11', 'ENG-12'] })
  const epic = { project: l.p.id, key: 'ENG-10', rid: 'r-epic' }
  const [a, b] = await Promise.all([
    l.c.call<Result<'factory.enqueue'>>('factory.enqueue', epic),
    l.c.call<Result<'factory.enqueue'>>('factory.enqueue', epic),
  ])
  expect(a.items.map((i) => i.key)).toEqual(['ENG-11', 'ENG-12'])
  expect(b).toEqual(a)
})
