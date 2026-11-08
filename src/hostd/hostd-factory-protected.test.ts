// Protected paths (factory.ts touched): an inspected item whose branch touches one is inspected first, and a pass goes
// to the human instead of a PR; an uninspected one goes to the human at its claim. Scripted agents and a fake gh.
import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { AdapterFactory } from '../protocol.ts'
import { git } from './git.ts'
import { cleanup, commit, fakeGh, line, until, type Inspector } from './hostd-harness.ts'
type Client = Awaited<ReturnType<typeof line>>['c']

afterEach(cleanup)

const { ghCalls, ghReset, prIs } = fakeGh()
const prs = () => ghCalls().filter((l) => l.startsWith('pr '))
const inspector = (insp: Inspector[]) =>
  until(() => (insp[0]?.sends.length ? insp[0]! : null), 10_000, "the inspector's prompt")
// The inspector's verdict on its latest prompt, failing those in fail, and the end of its turn.
const answer = async (c: Client, i: Inspector, fail: string[] = []) => {
  const ids = [...i.sends.at(-1)!.matchAll(/^- (c\d+): /gm)].map((m) => m[1]!)
  await c.call('factory.verdict', {
    token: i.token,
    criteria: ids.map((id) => ({ id, pass: !fail.includes(id), evidence: `checked ${id}` })),
    notes: '',
  })
  i.emits.at(-1)!({ type: 'turn_complete' })
}

test('not inspected: a commit under .github/ waits for the human at its claim, no PR', async () => {
  ghReset()
  const cwds: string[] = []
  const { c, p, a, reach } = await line(
    'held',
    {},
    undefined,
    (f): AdapterFactory =>
      async (o) => (cwds.push(o.cwd), f(o)),
  )
  await c.call('factory.enqueue', { project: p.id, key: 'ENG-1' })
  const emit = await until(() => a.emits[0] ?? null, 10_000, "the builder's turn")
  mkdirSync(join(cwds[0]!, '.github', 'workflows'), { recursive: true })
  writeFileSync(join(cwds[0]!, '.github', 'workflows', 'ci.yml'), 'on: push\n')
  writeFileSync(join(cwds[0]!, 'ok.txt'), 'x\n')
  await git(cwds[0]!, ['add', '.'])
  await commit(cwds[0]!, 'ci')
  emit({ type: 'turn_complete', costUsd: 0.1 })
  const it = await reach('ENG-1', 'waiting-human')
  expect(it.reason).toBe('protected paths changed: .github/workflows/ci.yml')
  expect([it.class, it.classBy]).toEqual(['deep', 'protected']) // raised before any inspector
  await Bun.sleep(300)
  expect([it.inspector, a.insp.length, prs()]).toEqual([null, 0, []])
})

test('inspected: a protected change gets its inspector; the pass waits for the human, whose PR carries the table and merges past M1', async () => {
  ghReset()
  const { c, p, a, reach, item } = await line('commit', { inspector: {}, protected: ['f*.txt'], merge: {} })
  await c.call('factory.enqueue', { project: p.id, key: 'ENG-2' })
  const i = await inspector(a.insp)
  expect((await item('ENG-2')).state).toBe('inspecting')
  await answer(c, i)
  const it = await reach('ENG-2', 'waiting-human')
  expect(it.reason).toBe('protected paths changed: f1.txt')
  expect([it.class, it.classBy]).toEqual(['deep', 'protected'])
  await Bun.sleep(300)
  expect(prs()).toEqual([])
  await c.call('factory.resolve', { project: p.id, key: 'ENG-2', to: 'pr' })
  const done = await reach('ENG-2', 'pr')
  expect([done.verdict?.pass, done.verdict?.sha]).toEqual([true, it.verdict!.sha])
  await until(() => (prs().some((l) => l.startsWith('pr comment')) ? true : null), 10_000, 'the comment')
  expect(ghCalls()).toContain('| pass | ok | checked c1 |')
  prIs({
    state: 'OPEN',
    headRefOid: done.verdict!.sha,
    isDraft: true,
    mergeable: 'MERGEABLE',
    statusCheckRollup: [{ name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }],
  })
  await until(() => (prs().some((l) => l.startsWith('pr merge')) ? true : null), 10_000, 'the merge') // M1 met: the verdict is on its sha, M5 by the resolve
}, 30_000)

test('inspected: a failing inspection of a protected change goes back to the builder, not to the human', async () => {
  const { c, p, a, list } = await line('commit', { inspector: {}, protected: ['f*.txt'] })
  await c.call('factory.enqueue', { project: p.id, key: 'ENG-3' })
  await answer(c, await inspector(a.insp), ['c1'])
  await until(
    async () => ((await list()).log.some((l) => l.from === 'inspecting' && l.to === 'working') ? true : null),
    10_000,
    'back to working',
  )
  expect((await list()).log.map((l) => l.to)).not.toContain('waiting-human')
})

test('a commit outside protected paths: the inspector starts', async () => {
  const { c, p, a, item } = await line('commit', { inspector: {} })
  await c.call('factory.enqueue', { project: p.id, key: 'ENG-4' })
  await until(() => (a.insp[0]?.sends.length ? true : null), 10_000, "the inspector's prompt")
  expect((await item('ENG-4')).state).toBe('inspecting')
})

test("a protected change never raises the human's class", async () => {
  ghReset()
  const { c, p, reach } = await line('commit', { protected: ['f*.txt'] })
  await c.call('factory.enqueue', { project: p.id, key: 'ENG-9' })
  await c.call('factory.class', { project: p.id, key: 'ENG-9', class: 'light' })
  const it = await reach('ENG-9', 'waiting-human')
  expect([it.reason, it.class, it.classBy]).toEqual(['protected paths changed: f1.txt', 'light', 'human'])
})
