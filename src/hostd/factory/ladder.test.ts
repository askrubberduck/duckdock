// The ladder on a line (factory/ladder.ts): what stops goes on by itself, and the human gets finished work or nothing.
// Scripted agents and a fake gh. The decisions are in policy/policy.test.ts.
import { afterEach, expect, test } from 'bun:test'

import { needOf, waitOf } from '../../protocol.ts'
import { openDb } from '../db.ts'
import { act, cleanup, commit, fakeGh, ids, line, until, seats } from '../hostd-harness.ts'

afterEach(cleanup)
const { ghCalls, ghReset, prIs } = fakeGh()

const BODY = '## Acceptance criteria\n- the login works\n- a test covers it'
type Line = Awaited<ReturnType<typeof line>>
// The n-th review's brief over all reviewer chats answered, those in fail failing.
async function judge(l: Line, n: number, fail: string[] = []) {
  const i = await until(
    () => (l.a.revs.reduce((k, x) => k + x.sends.length, 0) >= n ? l.a.revs.at(-1)! : null),
    10_000,
    `review ${n}`,
  )
  await l.c.call('factory.verdict', {
    token: i.token,
    criteria: ids(i.sends.at(-1)!).map((id) => ({ id, pass: !fail.includes(id), evidence: `read ${id} ${n}` })),
  })
  i.emits.at(-1)!({ type: 'turn_complete' })
}
const merging = { merge: { alone: 'usual' } }
const green = (sha: string) =>
  prIs({
    state: 'OPEN',
    headRefOid: sha,
    baseRefName: 'main',
    isDraft: true,
    mergeable: 'MERGEABLE',
    statusCheckRollup: [{ name: 'check', status: 'COMPLETED', conclusion: 'SUCCESS' }],
  })
const merges = () => ghCalls().filter((x) => x.startsWith('pr merge'))

test('a ticket of the board is built, reviewed and merged with no act of the human', async () => {
  ghReset()
  const l = await line('commit', { ...seats(1), ...merging, intake: { status: 'Todo' } })
  await l.c.call('project.setTrust', { project: l.p.id, mode: 'trusted' })
  l.tk.put('ENG-1', BODY)
  await judge(l, 1)
  const it = await l.reach('ENG-1', 'merge')
  expect(needOf(it)).toBeUndefined()
  green(it.sha!)
  await until(() => merges()[0] ?? null, 15_000, 'the merge')
  expect((await l.list()).log.filter((x) => x.by === 'the human')).toEqual([])
}, 40_000)

test('two builders fail the review: the PR opens, and the human accepts it without the criterion that is not met', async () => {
  ghReset()
  const l = await line('commit', { ...seats(1), ...merging, retries: 0, weekUsd: false })
  await l.c.call('project.setTrust', { project: l.p.id, mode: 'trusted' })
  await l.enqueue('ENG-1', BODY)
  await judge(l, 1, ['c2'])
  await judge(l, 2, ['c2'])
  const it = await l.reach('ENG-1', 'merge')
  expect(l.a.sends.find((x) => x.includes('another agent worked on this task'))).toContain('read c2 1')
  green(it.sha!)
  const need = await until(
    async () => ((n) => (n?.kind === 'merge' ? n : null))(needOf(await l.item('ENG-1'))),
    15_000,
    'the accept asked',
  )
  expect(need.why).toMatchObject({ code: 'M1unmet', args: { what: expect.stringContaining('a test covers it') } })
  expect(merges()).toEqual([])
  // returned with a note, the PR goes back to a builder; its next pass leaves nothing to ask
  prIs(null) // else a poll takes the old head for a push on the new commit, and asks a fourth review
  await act(l.c, l.p.id, 'ENG-1', { do: 'return', note: 'keep the old name' })
  await until(
    () => l.a.sends.find((x) => x.includes('returned it: keep the old name')),
    15_000,
    'the note to a builder',
  )
  await judge(l, 3)
  const again = await l.reach('ENG-1', 'merge')
  expect(needOf(again)).toBeUndefined()
  green(again.sha!)
  await until(() => merges()[0] ?? null, 15_000, 'the merge')
}, 60_000)

// Else a change that no one passed merges by the rule: its review's pass is on the commit, and CI is green.
test.each([
  ['a pass of a reviewer that made a commit is void', false, 'worktree changed'],
  ['a step of the project that says no after the pass', true, 'scan'],
] as const)(
  '%s: the PR waits for the human, whatever the merge rule',
  async (_, scan, what) => {
    ghReset()
    const l = await line('commit', { ...seats(1), ...merging, swaps: 0 })
    await l.c.call('project.setTrust', { project: l.p.id, mode: 'trusted' })
    if (scan) {
      const steps = { scan: { after: 'review', run: ['scan'], on: { fail: 'hold' } } }
      const patch = { scripts: { run: { scan: { command: 'exit 1' } } }, factory: { steps } }
      await l.c.call('settings.setLocal', { project: l.p.id, patch })
    }
    await l.enqueue('ENG-1', BODY)
    const i = await until(() => (l.a.revs[0]?.sends.length ? l.a.revs[0] : null), 10_000, 'the review')
    if (!scan) await commit(i.cwd, 'the reviewer fixes it', '--allow-empty')
    await judge(l, 1)
    const it = await l.reach('ENG-1', 'merge')
    green(it.sha!)
    const need = await until(
      async () => ((n) => (n?.kind === 'merge' ? n : null))(needOf(await l.item('ENG-1'))),
      15_000,
      'the accept asked',
    )
    expect(need.why).toMatchObject({ code: 'M1unmet', args: { what: expect.stringContaining(what) } })
    expect(merges()).toEqual([])
  },
  60_000,
)

test('a builder chat removed while its work is judged: a new one gets what the review failed, and the commit is judged no second time', async () => {
  const l = await line('commit', { ...seats(1) })
  await l.enqueue('ENG-1', BODY)
  await until(() => (l.a.revs[0]?.sends.length ? true : null), 10_000, 'the review')
  const first = (await l.item('ENG-1')).session!
  await l.c.call('session.remove', { session: first })
  await judge(l, 1, ['c2'])
  await until(() => l.a.sends.find((x) => x.includes('read c2 1')) ?? null, 15_000, 'the new builder told')
  expect((await l.item('ENG-1')).session).not.toBe(first)
}, 40_000)

test("a builder that only the human can help puts its ticket off with why; the human's go starts a new builder on its branch", async () => {
  const l = await line('held')
  await l.c.call('secret.set', { name: 'API_TOKEN', value: 'tok-s3cr3t-8812' })
  await l.enqueue('ENG-1', BODY)
  const token = await until(() => l.a.tokens[0] ?? null, 10_000, "the builder's agent")
  const turn = await until(() => l.a.emits[0] ?? null, 10_000, 'its turn')
  await l.c.call('factory.blocked', { token, why: 'Pay for the store account (tok-s3cr3t-8812).' })
  turn({ type: 'turn_complete' })
  const off = await l.reach('ENG-1', 'deferred')
  expect(off.why?.code).toBe('blocked')
  expect(off.reason).toContain('Pay for the store account')
  expect(off.reason).not.toContain('tok-s3cr3t-8812')
  expect([needOf(off), waitOf(off, 'hold')]).toEqual([undefined, undefined])
  await expect(l.c.call('factory.blocked', { token, why: 'again' })).rejects.toThrow('this chat builds no item now')
  await act(l.c, l.p.id, 'ENG-1', { do: 'go' })
  const next = await until(
    async () => ((x) => (x.session && x.session !== off.session ? x : null))(await l.item('ENG-1')),
    10_000,
    'a new builder',
  )
  expect(next.workspace).toBe(off.workspace)
}, 30_000)

// Else a broken step runs without end, or the ticket is lost.
test('a builder chat that breaks each time is begun again later and later, then the ticket is put off', async () => {
  const l = await line('held')
  await l.enqueue('ENG-1', BODY)
  const sql = openDb(l.home).raw
  for (let n = 0; n < 4; n++) {
    const emit = await until(() => l.a.emits[n] ?? null, 10_000, `builder ${n + 1}`)
    emit({ type: 'exit', message: 'boom' })
    await l.stopped('ENG-1', n + 1)
    if (n && n < 3) expect((await l.item('ENG-1')).state).toBe('hold') // not at once
    for (const t of ['factory_ruled', 'factory_log']) sql.run(`UPDATE ${t} SET ts = ts - 3600000`)
  }
  const off = await l.reach('ENG-1', 'deferred')
  expect(needOf(off)).toBeUndefined()
}, 60_000)
