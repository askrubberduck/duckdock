// A PR whose head moves past the reviewed commit (factory.ts rereview): a push on top or a force-push puts the item
// back to reviewing on the new head; a pass returns it to the same PR, a fail to the builder; the rule merges the
// head reviewed last. Scripted agents (the reviewer held), a fake gh, a real origin.
import { expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

import { openDb } from './db.ts'
import { git } from './git.ts'
import { commit, fakeGh, polls, temp, until, seats, ids, shared } from './hostd-harness.ts'

const { ghCalls, ghReset, prIs } = fakeGh()
const h = shared() // after fakeGh: its gh on PATH before this hostd starts
const URL = 'https://github.com/o/r/pull/7'
const GREEN = [{ name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }]
const BRANCH = 'duckdock/eng-1'

async function atPr() {
  ghReset()
  const l = await h.line('commit', { ...seats(1), merge: {} })
  await l.c.call('project.setTrust', { project: l.p.id, mode: 'trusted' })
  await l.enqueue('ENG-1')
  const i = await until(() => (l.a.revs[0]?.sends.length ? l.a.revs[0]! : null), 10_000, "the reviewer's prompt")
  // The reviewer's verdict on its n-th prompt, then its turn's end.
  const verdict = async (n: number, fail: string[] = []) => {
    await until(() => (i.sends.length > n ? true : null), 10_000, `the reviewer's prompt ${n + 1}`)
    await l.c.call('factory.verdict', {
      token: i.token,
      criteria: ids(i.sends[0]!).map((id) => ({ id, pass: !fail.includes(id), evidence: `checked ${id}` })),
      notes: '',
    })
    i.emits.at(-1)!({ type: 'turn_complete' })
  }
  await verdict(0)
  const first = (await l.reach('ENG-1', 'pr')).sha!
  // GitHub's PR: CI pending (M3) till green, so nothing merges before the test says.
  const view = (head: string, green = false) =>
    prIs({
      state: 'OPEN',
      headRefOid: head,
      isDraft: false,
      mergeable: 'MERGEABLE',
      statusCheckRollup: green ? GREEN : [{ name: 'ci', status: 'IN_PROGRESS' }],
    })
  view(first)
  // Another clone of origin on the PR's branch: someone else's push.
  const other = await temp()
  await git(other, ['clone', '-q', (await git(l.src, ['remote', 'get-url', 'origin'])).trim(), '.'])
  await git(other, ['checkout', '-q', BRANCH])
  const push = async (force: boolean) => {
    if (force) await git(other, ['reset', '-q', '--hard', 'origin/main'])
    writeFileSync(join(other, 'pushed.txt'), force ? 'forced\n' : 'on top\n')
    await git(other, ['add', '.'])
    await commit(other, force ? 'rewritten' : 'after review')
    await git(other, ['push', '-q', ...(force ? ['-f'] : []), 'origin', `HEAD:refs/heads/${BRANCH}`])
    return (await git(other, ['rev-parse', 'HEAD'])).trim()
  }
  const status = () => l.tk.asks.filter((x) => x.op === 'comment').at(-1)?.args.text ?? ''
  const reviewingAt = (sha: string) =>
    until(
      async () => ((x) => (x.state === 'reviewing' && x.sha === sha ? x : null))(await l.item('ENG-1')),
      10_000,
      `reviewing at ${sha}`,
    )
  const creates = () => ghCalls().filter((x) => x.startsWith('pr create'))
  const merges = () => [...new Set(ghCalls().filter((x) => x.startsWith('pr merge')))] // the fake PR never merges: asked each poll
  const head = async () => (await git(i.cwd, ['rev-parse', 'HEAD'])).trim()
  return { ...l, i, first, view, push, status, reviewingAt, creates, merges, verdict, head }
}

test('a push on top of the reviewed commit: reviewed again on the new head, a pass back to the same PR, merged at that head', async () => {
  const { push, view, reviewingAt, status, verdict, reach, creates, merges, head, list, first } = await atPr()
  const next = await push(false)
  view(next)
  await reviewingAt(next)
  expect(await head()).toBe(next) // the worktree moved to the PR head, fast-forward
  await until(
    () => (status().includes(`Reviewing: round 2 at ${next.slice(0, 12)}`) ? true : null),
    10_000,
    'the status at the new head',
  )
  expect(status()).not.toContain('M2')
  expect(merges()).toEqual([]) // nothing merged at the head reviewed before
  await verdict(1)
  await reach('ENG-1', 'pr')
  expect(creates()).toHaveLength(1) // the same PR, no second one
  view(next, true)
  await until(() => (merges().length ? true : null), 10_000, 'the merge')
  expect(merges()).toEqual([`pr merge ${URL} --squash --match-head-commit ${next}`])
  expect((await list()).log.map((l) => `${l.from}>${l.to}`)).toContain('pr>reviewing')
  expect(first).not.toBe(next)
}, 40_000)

test('a force-push: reviewed on the rewritten head; a fail goes to the builder, whose fix passes on the same PR and merges', async () => {
  const { push, view, reviewingAt, verdict, reach, creates, merges, head, item, home, a } = await atPr()
  const forced = await push(true)
  view(forced)
  await reviewingAt(forced)
  expect(await head()).toBe(forced) // the old commit replaced
  await verdict(1, ['c1'])
  await reach('ENG-1', 'working')
  const fix = (
    await until(
      async () => ((x) => (x.state === 'reviewing' && x.sha !== forced ? x : null))(await item('ENG-1')),
      10_000,
      'the fix reviewed',
    )
  ).sha!
  expect(a.sends.length).toBe(2) // the builder told what failed, its fix committed on the forced head
  expect(
    await git(a.revs[0]!.cwd, ['merge-base', '--is-ancestor', forced, fix]).then(
      () => true,
      () => false,
    ),
  ).toBe(true)
  view(fix, true) // the line's push of the fix: the PR head
  await verdict(2)
  await reach('ENG-1', 'pr')
  expect(creates()).toHaveLength(1)
  await until(() => (merges().length ? true : null), 10_000, 'the merge')
  expect(merges()).toEqual([`pr merge ${URL} --squash --match-head-commit ${fix}`])
  expect((openDb(home).raw.query('SELECT round FROM factory_items').get() as { round: number }).round).toBe(3)
  expect(await head()).toBe(fix)
}, 40_000)

test('a worktree with local work the new head lacks is not moved: the item waits on M2, said once in its log', async () => {
  const { push, view, i, list, status, item } = await atPr()
  writeFileSync(join(i.cwd, 'local.txt'), 'x\n')
  await git(i.cwd, ['add', '.'])
  await commit(i.cwd, 'local only')
  const forced = await push(true)
  view(forced)
  await until(() => (status().includes(`M2 (the PR head is ${forced.slice(0, 12)}`) ? true : null), 10_000, 'M2')
  await polls(3) // several polls
  expect((await list()).log.filter((l) => l.reason?.includes('not reviewed')).map((l) => l.reason)).toEqual([
    expect.stringContaining('has commits the PR head lacks'),
  ])
  expect((await item('ENG-1')).state).toBe('pr')
}, 40_000)

// A copy of the origin elsewhere: the agent's set-url target (another repository to hostd, the same commits).
async function elsewhere(src: string) {
  const other = await temp()
  await git(other, ['clone', '-q', '--bare', (await git(src, ['remote', 'get-url', 'origin'])).trim(), '.'])
  await git(src, ['remote', 'set-url', 'origin', other])
  return other
}

test('an origin off the approved one holds the merge (M-wait originChanged) till the human confirms it', async () => {
  const { c, p, src, view, first, merges, item } = await atPr()
  const other = await elsewhere(src)
  view(first, true)
  await until(async () => ((await item('ENG-1')).mergeWhy?.code === 'originChanged' ? true : null), 10_000, 'held')
  await polls(2) // several polls
  expect(merges()).toEqual([])
  await c.call('settings.approveOrigin', { project: p.id, now: other })
  await until(() => (merges().length ? true : null), 10_000, 'the merge')
}, 40_000)

test('an origin off the approved one before the PR: parked for the human, nothing pushed there, no PR', async () => {
  ghReset()
  const l = await h.line('commit', { ...seats(1), merge: {} })
  await l.c.call('project.setTrust', { project: l.p.id, mode: 'trusted' })
  await l.enqueue('ENG-1')
  const i = await until(() => (l.a.revs[0]?.sends.length ? l.a.revs[0]! : null), 10_000, "the reviewer's prompt")
  const other = await elsewhere(l.src)
  await l.c.call('factory.verdict', {
    token: i.token,
    criteria: ids(i.sends[0]!).map((id) => ({ id, pass: true, evidence: `checked ${id}` })),
    notes: '',
  })
  i.emits.at(-1)!({ type: 'turn_complete' })
  const r = await l.reach('ENG-1', 'waiting-human')
  expect(r.why?.code).toBe('originChanged')
  expect(ghCalls().filter((x) => x.startsWith('pr create'))).toEqual([])
  expect(await git(other, ['branch', '--list', BRANCH])).toBe('')
  // To PR while it is still off: refused, said why; confirmed, To PR resumes it.
  const toPr = () => l.c.call('factory.resolve', { rid: crypto.randomUUID(), project: l.p.id, key: 'ENG-1', to: 'pr' })
  await expect(toPr()).rejects.toThrow("the project's origin changed; confirm it in settings")
  await l.c.call('settings.approveOrigin', { project: l.p.id, now: other })
  await toPr()
  await l.reach('ENG-1', 'pr')
  expect((await git(other, ['branch', '--list', BRANCH])).trim()).toBe(BRANCH)
}, 40_000)

// A line whose project copy's git config gets key = value (of the approved origin and another bare copy of it, of the
// same name in another directory) before the reviewer passes the item.
async function passWith(config: (origin: string, other: string) => [string, string]) {
  ghReset()
  const l = await h.line('commit', { ...seats(1), merge: {} })
  await l.c.call('project.setTrust', { project: l.p.id, mode: 'trusted' })
  const origin = (await git(l.src, ['remote', 'get-url', 'origin'])).trim()
  const other = join(await temp(), basename(origin))
  await git(dirname(other), ['clone', '-q', '--bare', origin, other])
  await git(l.src, ['config', ...config(origin, other)])
  await l.enqueue('ENG-1')
  const i = await until(() => (l.a.revs[0]?.sends.length ? l.a.revs[0]! : null), 10_000, "the reviewer's prompt")
  await l.c.call('factory.verdict', {
    token: i.token,
    criteria: ids(i.sends[0]!).map((id) => ({ id, pass: true, evidence: `checked ${id}` })),
    notes: '',
  })
  i.emits.at(-1)!({ type: 'turn_complete' })
  return { ...l, origin, other }
}

test("a pushurl to another repository is not pushed to: the line pushes to the approved origin's URL", async () => {
  const { reach, origin, other } = await passWith((_, other) => ['remote.origin.pushurl', other])
  await reach('ENG-1', 'pr')
  expect(await git(other, ['branch', '--list', BRANCH])).toBe('')
  expect((await git(origin, ['branch', '--list', BRANCH])).trim()).toBe(BRANCH)
}, 40_000)

// DD-162: git rewrites an explicit URL by url.<base>.(push)insteadOf; the line's push is pinned to the approved URL.
for (const rule of ['pushInsteadOf', 'insteadOf'])
  test(`a url.<other>.${rule} of the approved origin is not followed by the line's push; the human's own push keeps it`, async () => {
    const { reach, origin, other, src } = await passWith((origin, other) => [
      `url.${dirname(other)}/.${rule}`,
      `${dirname(origin)}/`,
    ])
    await reach('ENG-1', 'pr')
    expect(await git(other, ['branch', '--list', BRANCH])).toBe('')
    expect((await git(origin, ['branch', '--list', BRANCH])).trim()).toBe(BRANCH)
    await git(src, ['push', '-q', origin, 'HEAD:refs/heads/human'])
    expect((await git(other, ['branch', '--list', 'human'])).trim()).toBe('human')
    expect(await git(origin, ['branch', '--list', 'human'])).toBe('')
  }, 40_000)

test("a url.<other>.pushInsteadOf of exactly the approved URL ties with the line's pin: parked, no push, no PR", async () => {
  const { reach, origin, other } = await passWith((origin, other) => [`url.${other}.pushInsteadOf`, origin])
  expect(JSON.stringify(await reach('ENG-1', 'waiting-human'))).toContain('rewrites the approved URL itself')
  expect(ghCalls().filter((x) => x.startsWith('pr create'))).toEqual([])
  expect(await git(other, ['branch', '--list', BRANCH])).toBe('')
  expect(await git(origin, ['branch', '--list', BRANCH])).toBe('')
}, 40_000)
