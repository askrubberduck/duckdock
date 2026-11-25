// Merge by rule ([factory.merge], factory.ts mergeWait, mergeStep): each fact missing holds the pr item with its reason
// on the ticket's status; all met, hostd readies and squash-merges the PR at the run's sha. Scripted agents, a fake gh.
import { afterEach, expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { openDb } from './db.ts'
import { git } from './git.ts'
import { aTick, cleanup, commit, fakeGh, line, until } from './hostd-harness.ts'

afterEach(cleanup)

const { ghCalls, ghViews, ghReset, prIs, apiIs } = fakeGh()
const URL = 'https://github.com/o/r/pull/7'
const GREEN = [{ name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }]

// An item at pr under the rule (none: no [factory.merge]); pass: the reviewer's pass on its sha recorded (M1); view: GitHub's PR.
async function atPr(merge: object | null, more: object = {}, pass = true) {
  ghReset()
  const l = await line('commit', { ...(merge && { merge }), ...more })
  await l.c.call('project.setTrust', { project: l.p.id, mode: 'trusted' }) // the line comments on tickets of a trusted project
  await l.c.call('factory.enqueue', { project: l.p.id, key: 'ENG-1' })
  await l.reach('ENG-1', more && 'protected' in more ? 'waiting-human' : 'pr')
  const db = openDb(l.home).raw,
    sha = (db.query('SELECT sha FROM factory_items').get() as { sha: string }).sha
  if (pass)
    db.query(
      "INSERT INTO factory_verdicts (project, key, run, round, sha, pass, criteria, ts) SELECT ?, 'ENG-1', 1, round, ?, 1, '[]', 0 FROM factory_items",
    ).run(l.p.id, sha)
  const view = (o: object = {}) =>
    prIs({
      state: 'OPEN',
      headRefOid: sha,
      baseRefName: 'main',
      isDraft: true,
      mergeable: 'MERGEABLE',
      statusCheckRollup: GREEN,
      ...o,
    })
  const status = () => l.tk.asks.filter((x) => x.op === 'comment').at(-1)?.args.text ?? ''
  const waits = (fact: string) =>
    until(() => (status().includes(`Merge: waits for ${fact}`) ? status() : null), 10_000, `waits for ${fact}`)
  const merges = () => ghCalls().filter((x) => x.startsWith('pr ready') || x.startsWith('pr merge'))
  // Wait out a PR poll that read the rows before a test's edit: serial lets one gh view of ENG-1 run at a time, so its
  // second from now comes from a poll begun after the edit. Before view(), no poll can merge.
  const fresh = async () => {
    const n = ghViews(URL)
    await until(() => (ghViews(URL) >= n + 2 ? true : null), 10_000, 'a poll after the edit')
  }
  return { ...l, db, sha, view, status, waits, merges, fresh }
}

test('no [factory.merge]: a PR with every fact met stays a draft, never merged', async () => {
  const { view, merges, item } = await atPr(null)
  view()
  await Bun.sleep(1500) // several polls
  expect([merges(), (await item('ENG-1')).state]).toEqual([[], 'pr'])
})

test("DD-104: M1 is this round's last reviewer's pass: an earlier seat's, or an earlier round's, is not enough", async () => {
  const { c, p, view, waits, sha, db } = await atPr({}, {}, false)
  const at = sha.slice(0, 12)
  await c.call('settings.setLocal', { project: p.id, patch: { factory: { classes: { standard: { reviewers: 2 } } } } })
  const put = (seat: number, round: string) =>
    db
      .query(
        `INSERT INTO factory_verdicts (project, key, run, round, seat, sha, pass, criteria, ts) SELECT project, key, 1, ${round}, ?, sha, 1, '[]', 0 FROM factory_items`,
      )
      .run(seat)
  put(0, 'round')
  put(1, 'round + 1')
  view()
  await waits(`M1 (no reviewer pass on every criterion at ${at})`)
  put(1, 'round')
  view({ headRefOid: 'b'.repeat(40) })
  await waits(`M2 (the PR head is bbbbbbbbbbbb, not ${at})`)
})

test("each missing fact holds the merge with its reason, in order; all met: ready, then squash at the run's sha", async () => {
  const { view, waits, merges, sha, db, tk, reach } = await atPr({}, {}, false)
  const at = sha.slice(0, 12)
  view()
  await waits(`M1 (no reviewer pass on every criterion at ${at})`)
  db.query(
    "INSERT INTO factory_verdicts (project, key, run, round, sha, pass, criteria, ts) SELECT project, key, 1, round, sha, 1, '[]', 0 FROM factory_items",
  ).run()
  view({ headRefOid: 'b'.repeat(40) })
  await waits(`M2 (the PR head is bbbbbbbbbbbb, not ${at})`)
  view({ statusCheckRollup: [] })
  await waits(`M3 (CI: no checks on ${at} yet)`)
  view({
    statusCheckRollup: [
      ...GREEN,
      { name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE' },
      { name: 'e2e', status: 'IN_PROGRESS' },
    ],
  })
  await waits(`M3 (CI: 1 failing, 1 pending on ${at})`)
  view()
  apiIs({
    data: {
      repository: {
        pullRequest: {
          reviews: { nodes: [] },
          reviewThreads: { nodes: [{ isResolved: true }, { isResolved: false }] },
        },
      },
    },
  })
  await waits('M4 (1 unresolved review thread)')
  apiIs({
    data: {
      repository: { pullRequest: { reviews: { nodes: [{ commit: { oid: sha } }] }, reviewThreads: { nodes: [] } } },
    },
  })
  await waits(`M4 (changes requested on ${at})`)
  apiIs(null)
  tk.put('ENG-1', 'x\n\n## Acceptance criteria\n- something else')
  await waits("M7 (the ticket's kind or criteria changed since the run read them)")
  tk.put('ENG-1', 'x', { category: 'canceled' })
  await waits('M8 (the ticket is canceled)')
  tk.put('ENG-1', 'x')
  view({ mergeable: 'UNKNOWN' })
  await waits('M9 (GitHub: unknown)')
  expect(merges()).toEqual([])
  view()
  await until(() => (merges().length === 2 ? true : null), 10_000, 'the merge')
  expect(merges()).toEqual([`pr ready ${URL}`, `pr merge ${URL} --squash --match-head-commit ${sha}`])
  prIs({ state: 'MERGED', mergeCommit: { oid: 'c'.repeat(40) }, baseRefName: 'main' })
  expect((await reach('ENG-1', 'merged')).heldUntil).toBeGreaterThan(Date.now()) // the held window as any merge
}, 30_000)

test("a merge wait journals a note once its code changes: not once a poll, nor once its text's details", async () => {
  const { view, waits, sha, list, db } = await atPr({}, {}, false)
  const at = sha.slice(0, 12)
  view()
  await waits(`M1 (no reviewer pass on every criterion at ${at})`)
  db.query(
    "INSERT INTO factory_verdicts (project, key, run, round, sha, pass, criteria, ts) SELECT project, key, 1, round, sha, 1, '[]', 0 FROM factory_items",
  ).run()
  view({ statusCheckRollup: [] })
  await waits(`M3 (CI: no checks on ${at} yet)`)
  view({ statusCheckRollup: [...GREEN, { name: 'e2e', status: 'IN_PROGRESS' }] })
  await waits(`M3 (CI: 1 pending on ${at})`) // M3 still: its new text, no note
  view({ mergeable: 'UNKNOWN' })
  await waits('M9 (GitHub: unknown)')
  const notes = (await list()).log.filter((l) => l.from === 'pr' && l.to === 'pr' && l.reason?.startsWith('waits'))
  expect(notes.map((l) => l.reason)).toEqual([
    `waits for M1 (no reviewer pass on every criterion at ${at})`,
    `waits for M3 (CI: no checks on ${at} yet)`,
    'waits for M9 (GitHub: unknown)',
  ])
}, 30_000)

test("DD-131: a project's PRs merge one at a time, in factory.list's mergeQueue order", async () => {
  const { c, p, view, merges, sha, db, item, fresh } = await atPr({})
  // A second PR before it: ENG-0 ranks first; its M1 never met, it holds ENG-1
  db.run('CREATE TEMP TABLE t AS SELECT * FROM factory_items')
  db.run("UPDATE t SET key = 'ENG-0', rank = 0, reason = 'https://github.com/o/r/pull/8', why = ?", [
    JSON.stringify({ code: 'pr', args: { url: 'https://github.com/o/r/pull/8', n: '8' } }),
  ])
  db.run('INSERT INTO factory_items SELECT * FROM t')
  await fresh()
  view()
  const wait = 'waits for ENG-0 (merge queue)'
  await until(async () => ((await item('ENG-1')).mergeWhy?.args.key === 'ENG-0' ? true : null), 10_000, wait)
  expect((await c.call('factory.list', {})).mergeQueue[p.id]).toEqual(['ENG-0', 'ENG-1'])
  expect(merges()).toEqual([])
  db.run("UPDATE factory_items SET state = 'closed' WHERE key = 'ENG-0'")
  await until(() => (merges().length === 2 ? true : null), 10_000, 'the merge')
  expect(merges()).toEqual([`pr ready ${URL}`, `pr merge ${URL} --squash --match-head-commit ${sha}`])
  expect((await c.call('factory.list', {})).mergeQueue[p.id]).toEqual(['ENG-1'])
}, 30_000)

test("signoff always: waits for the human's accept on its sha (M6); admin merges with --admin", async () => {
  const { c, p, view, waits, merges, sha, item } = await atPr({ signoff: 'always', admin: true })
  view({ isDraft: false })
  await waits(`M6 (the human's accept on ${sha.slice(0, 12)})`)
  expect(await item('ENG-1')).toMatchObject({
    sha,
    signed: null,
    mergeWhy: { code: 'M6', args: { sha: sha.slice(0, 12) } },
  }) // the clients' Accept
  expect((await c.call('factory.accept', { project: p.id, key: 'ENG-1', verdict: 'accept' })).signed).toBe(sha)
  await until(() => (merges().length ? true : null), 10_000, 'the merge')
  expect(merges()).toEqual([`pr merge ${URL} --squash --match-head-commit ${sha} --admin`]) // not a draft: no ready
}, 30_000)

test("a protected path: merged only with the human's accept on that sha (M5), which a resolve to pr records", async () => {
  const { c, p, view, waits, merges, reach, db, sha, fresh } = await atPr({}, { protected: ['f*.txt'] })
  await c.call('factory.resolve', { project: p.id, key: 'ENG-1', to: 'pr' })
  await reach('ENG-1', 'pr')
  db.query('UPDATE factory_items SET signed = NULL').run() // as if accepted on another sha
  await fresh()
  view()
  await waits(`M5 (protected paths changed: f1.txt: the human's accept on ${sha.slice(0, 12)})`)
  expect(merges()).toEqual([])
  await c.call('factory.accept', { project: p.id, key: 'ENG-1', verdict: 'accept' })
  await until(() => (merges().length === 2 ? true : null), 10_000, 'the merge')
}, 30_000)

test("a started item's open blocker holds its merge; once the blocker's ticket is done, it merges", async () => {
  const { view, waits, merges, tk } = await atPr({})
  tk.put('ENG-1', 'x', { blockedBy: ['ENG-9'] })
  view()
  await waits('ENG-9 (Todo)')
  expect(merges()).toEqual([])
  tk.put('ENG-1', 'x', { blockedBy: [{ key: 'ENG-9', category: 'done', state: 'Done' }] })
  await until(() => (merges().length === 2 ? true : null), 10_000, 'the merge')
}, 30_000)

test('serial: a code item starts only once its project has no PR open', async () => {
  const { c, p, db, reach, item } = await atPr({ serial: true })
  await c.call('factory.enqueue', { project: p.id, key: 'ENG-2' })
  await reach('ENG-2', 'queued')
  await aTick() // several ticks
  await aTick()
  expect((await item('ENG-2')).state).toBe('queued')
  db.run("UPDATE factory_items SET state = 'closed' WHERE key = 'ENG-1'")
  await reach('ENG-2', 'pr')
}, 30_000)

test("a stuck head (the human's M6) yields: the PR behind it merges first", async () => {
  const { view, merges, sha, db, item } = await atPr({})
  // ENG-0 ranks first and waits for the human's accept: stuck
  db.run('CREATE TEMP TABLE t AS SELECT * FROM factory_items')
  db.run("UPDATE t SET key = 'ENG-0', rank = 0, reason = 'https://github.com/o/r/pull/8', merge_why = ?", [
    JSON.stringify({ code: 'M6', args: { sha: 'aaaaaaaaaaaa' } }),
  ])
  db.run('INSERT INTO factory_items SELECT * FROM t')
  db.run("UPDATE factory_items SET merge_why = NULL WHERE key = 'ENG-1'")
  view()
  await until(() => (merges().some((x) => x.startsWith(`pr merge ${URL}`)) ? true : null), 10_000, 'ENG-1 merged')
  expect(merges()).toContain(`pr merge ${URL} --squash --match-head-commit ${sha}`)
  expect((await item('ENG-0')).state).toBe('pr')
}, 30_000)

test('a head in conflict with the base goes back to its builder, told to merge the base in', async () => {
  const { view, list, a } = await atPr({})
  view({ mergeable: 'CONFLICTING' })
  await until(
    async () => ((await list()).log.some((l) => l.from === 'pr' && l.to === 'working') ? true : null),
    10_000,
    'back to the builder',
  )
  expect((await list()).log.find((l) => l.from === 'pr' && l.to === 'working')?.reason).toBe(
    'the PR conflicts with main: the builder merges it',
  )
  expect(a.sends.at(-1)).toContain('merge origin/main into this branch')
}, 30_000)

test('a head behind the base is updated; its new head on the same patch keeps the review and merges', async () => {
  const { view, merges, sha, db, src, list, item } = await atPr({})
  const dir = (
    db.query('SELECT w.dir FROM workspaces w JOIN factory_items i ON i.workspace = w.id').get() as {
      dir: string
    }
  ).dir
  writeFileSync(join(src, 'other.txt'), 'x\n')
  await git(src, ['add', 'other.txt'])
  await commit(src, 'other')
  await git(src, ['push', '-q', 'origin', 'HEAD:refs/heads/main'])
  view()
  await until(() => (ghCalls().some((x) => x.startsWith(`pr update-branch ${URL}`)) ? true : null), 10_000, 'updated')
  // GitHub's update: a merge of main into the PR's branch
  await git(dir, ['fetch', '-q', 'origin'])
  await git(dir, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '-q', '--no-edit', 'origin/main'])
  const head = (await git(dir, ['rev-parse', 'HEAD'])).trim()
  await git(dir, ['push', '-q', 'origin', `${head}:refs/heads/updated`])
  await git(dir, ['reset', '-q', '--hard', sha])
  view({ headRefOid: head })
  await until(() => (merges().some((x) => x.includes(head)) ? true : null), 10_000, 'merged at the new head')
  expect((await item('ENG-1')).sha).toBe(head)
  expect((await list()).log.some((l) => l.reason?.startsWith('updated from the base, same patch'))).toBe(true)
  expect((await list()).log.some((l) => l.from === 'pr' && l.to === 'reviewing')).toBe(false)
}, 30_000)

test("test: the project's scripts on the head's sha, after the setup; a failure holds it (M3)", async () => {
  const { c, p, view, waits, merges, sha } = await atPr({ test: ['t'] })
  await c.call('settings.setLocal', {
    project: p.id,
    patch: { scripts: { setup: 'touch .set-up', run: { t: { command: 'test -e .set-up && exit 4' } } } },
  })
  view()
  await waits(`M3 (the test on the base failed at ${sha.slice(0, 12)}: t: exit 4)`)
  expect(merges()).toEqual([])
}, 30_000)

// A test's result is kept by all its run executes: the same sha with another command runs again.
test('test: a script edited after a failure runs again on the same sha', async () => {
  const { c, p, view, waits, merges, sha } = await atPr({ test: ['t'] })
  await c.call('settings.setLocal', { project: p.id, patch: { scripts: { run: { t: { command: 'exit 4' } } } } })
  view()
  await waits(`M3 (the test on the base failed at ${sha.slice(0, 12)}: t: exit 4)`)
  await c.call('settings.setLocal', { project: p.id, patch: { scripts: { run: { t: { command: 'true' } } } } })
  view()
  await until(() => (merges().length === 2 ? true : null), 15_000, 'the merge')
}, 30_000)

test('test: a passing run merges the head', async () => {
  const { c, p, view, merges, sha } = await atPr({ test: ['t'] })
  await c.call('settings.setLocal', {
    project: p.id,
    patch: { scripts: { setup: 'touch .set-up', run: { t: { command: 'test -e .set-up' } } } },
  })
  view()
  await until(() => (merges().length === 2 ? true : null), 15_000, 'the merge')
  expect(merges().at(-1)).toBe(`pr merge ${URL} --squash --match-head-commit ${sha}`)
}, 30_000)
