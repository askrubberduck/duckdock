// The factory's landing (factory/release.ts): the merge facts and their serial queue, the held window, a revert's
// escape, the release. Scripted agents, a fake gh, a real origin the test pushes to.
import { afterEach, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { wilson } from '../../lib/stats.ts'
import { git } from '../../node/git.ts'
import {
  because,
  type FactoryLogWhy,
  placeOf,
  type Place,
  AGENT_METHODS,
  type FactoryItem,
  type FactoryMetrics,
  isKind,
  type Result,
  type Session,
  waitOf,
} from '../../protocol.ts'
import { asHelperId } from '../../protocol/ids.ts'
import { openDb } from '../db.ts'
import {
  putAt,
  putLog,
  stood,
  act,
  agent,
  aTick,
  cleanup,
  client,
  commit,
  fakeGh,
  line,
  polls,
  start,
  temp,
  tracker,
  tune,
  until,
  worded,
} from '../hostd-harness.ts'
import { takenRow } from './policy/merge.ts'
import { createFactoryStore } from './store/store.ts'

afterEach(cleanup)
const { apiIs, ghCalls, ghReset, ghViews, landedIs, prIs } = fakeGh()

// Merge by rule ([factory.merge], factory/merge.ts mergeWait, mergeStep): each fact missing holds the pr item with its reason
// on the ticket's status; all met, hostd readies and squash-merges the PR at the run's sha. Scripted agents, a fake gh.
describe('the merge facts', () => {
  const URL = 'https://github.com/o/r/pull/7'
  const GREEN = [{ name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }]

  // The workspace of the one item.
  const treeOf = (db: ReturnType<typeof openDb>['raw']) =>
    db.query('SELECT w.dir, w.archived_at FROM workspaces w JOIN factory_items i ON i.workspace = w.id').get() as {
      dir: string
      archived_at: number | null
    }
  // An item at merge under the rule (none: no [factory.merge], at pr); pass: the reviewer's pass on its sha recorded (M1); view: GitHub's PR.
  async function atPr(merge: object | null, more: object = {}, pass = true) {
    ghReset()
    const l = await line('commit', { ...(merge && { merge: { alone: 'usual', ...merge } }), ...more })
    await l.c.call('project.setTrust', { project: l.p.id, mode: 'trusted' }) // the line comments on tickets of a trusted project
    await l.c.call('factory.enqueue', { project: l.p.id, key: 'ENG-1' })
    await l.reach('ENG-1', more && 'protected' in more ? 'hold' : merge ? 'merge' : 'pr')
    const db = openDb(l.home).raw,
      sha = (db.query('SELECT sha FROM factory_items').get() as { sha: string }).sha
    if (pass)
      db.query(
        "INSERT INTO factory_verdicts (project, key, run, round, sha, pass, criteria, ts) SELECT ?, 'ENG-1', 1, round, ?, 1, '[]', 0 FROM factory_items",
      ).run(l.p.id, sha)
    const view = (o: object = {}, n?: number) =>
      prIs(
        {
          state: 'OPEN',
          headRefOid: sha,
          baseRefName: 'main',
          isDraft: true,
          mergeable: 'MERGEABLE',
          statusCheckRollup: GREEN,
          ...o,
        },
        n,
      )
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

  // The rule's options and what a PR with every other fact met waits for: none, the human's accept (M6 by alone, M5 by
  // a protected path, which a resolve to pr records), then the merge calls it makes.
  test.each<[string, object | null, object, object, string | null, (sha: string) => string[]]>([
    ['no [factory.merge]: a PR with every fact met stays a draft, never merged', null, {}, {}, null, () => []],
    [
      "alone none: waits for the human's accept on its sha (M6); admin merges with --admin",
      { alone: 'none', admin: true },
      {},
      { isDraft: false },
      'M6',
      (sha) => [`pr merge ${URL} --squash --match-head-commit ${sha} --admin`], // not a draft: no ready
    ],
    [
      "a protected path: merged only with the human's accept on that sha (M5), which a resolve to pr records",
      {},
      { protected: ['f*.txt'] },
      {},
      'M5',
      (sha) => [`pr ready ${URL}`, `pr merge ${URL} --squash --match-head-commit ${sha}`],
    ],
  ])(
    '%s',
    async (_, merge, more, pr, fact, want) => {
      const { a, c, p, view, waits, merges, reach, db, sha, fresh, item } = await atPr(merge, more)
      const at = sha.slice(0, 12)
      if ('protected' in more) {
        await act(c, p.id, 'ENG-1', { do: 'accept' })
        await reach('ENG-1', 'merge')
        db.query('UPDATE factory_items SET signed = NULL').run() // as if accepted on another sha
        await fresh()
      }
      const owes: unknown[] = [], // its builder's chat, as each row told it
        chat = (await item('ENG-1')).session
      c.on((m) => void (m.method === 'session' && m.params.id === chat && owes.push(!!m.params.owes)))
      view(pr)
      if (!fact) {
        await polls(8) // several polls
        expect([merges(), (await item('ENG-1')).state]).toEqual([[], merge ? 'merge' : 'pr'])
        return
      }
      await waits(
        fact === 'M6'
          ? `M6 (the human's accept on ${at})`
          : `M5 (protected paths changed: f1.txt: the human's accept on ${at})`,
      )
      expect(await item('ENG-1')).toMatchObject({ sha, signed: null, waits: [{ kind: 'merge', why: { code: fact } }] }) // the clients' Accept
      expect(merges()).toEqual([])
      await until(() => owes.at(-1) === true || null, 5000, 'its chat told that it waits for the human')
      // the human has the builder go on: nothing to accept till that turn is over, in its chat and in the list
      let told = 0
      c.on((m) => void (m.method === 'factory' && told++))
      a.does('held')
      await c.call('session.send', { session: chat!, text: 'fix it' })
      await until(() => owes.at(-1) === false || null, 5000, 'nothing asked while its builder works')
      expect((await item('ENG-1')).waits).toMatchObject([{ kind: 'merge', by: 'line', sign: true }])
      await until(() => told || null, 5000, 'the list said again')
      a.emits.at(-1)!({ type: 'turn_complete', costUsd: 0 })
      await until(() => owes.at(-1) === true || null, 5000, 'asked again once the turn is over')
      // the accept of another sha, one the human saw before a push: refused, nothing signed
      const old = { project: p.id, key: 'ENG-1', wait: 'f'.repeat(40), act: { do: 'sign' } }
      expect(isKind(await c.call('factory.act', old).catch((e: unknown) => e), 'stale')).toBe(true)
      expect((await item('ENG-1')).signed).toBeNull()
      expect((await act(c, p.id, 'ENG-1', { do: 'sign' })).signed).toBe(sha)
      await until(() => owes.at(-1) === false || null, 5000, 'and that it waits no more')
      await until(() => (merges().length === want(sha).length ? true : null), 10_000, 'the merge')
      expect(merges()).toEqual(want(sha))
    },
    30_000,
  )

  // Else a bot merges what the human did not give it, or never gets to ask for it.
  test('a small change of a bot waits for the human; after eight that they took, it asks to merge such ones', async () => {
    const { c, p, db, sha, view, waits, merges, fresh } = await atPr({ alone: 'small' }),
      bot = { id: asHelperId(crypto.randomUUID()), name: 'Watch', prompt: 'watch', agent: 'claude', permission: 'auto' }
    await c.call('helper.put', { helper: bot })
    db.query('UPDATE factory_items SET bot = ?').run(bot.id)
    await fresh().then(() => view())
    await waits(`M6 (Watch may not merge it: the human's accept on ${sha.slice(0, 12)})`)
    const store = createFactoryStore(db)
    for (let n = 1; n < 8; n++) {
      db.query(
        "INSERT INTO factory_items (project, key, prompt, phase, end, bot, created_at, updated_at) VALUES (?, ?, 'x', 'proposed', 'kept', ?, 1, 1)",
      ).run(p.id, `FP-${n}`, bot.id)
      const why = because('mergedSmall', { sha })
      store.log({ project: p.id, key: `FP-${n}`, run: 1 }, 'merge', 'merge', why, { by: 'the human' })
    }
    expect(merges()).toEqual([])
    await act(c, p.id, 'ENG-1', { do: 'sign' })
    await until(() => merges().at(-1)?.startsWith('pr merge') || null, 10_000, 'the merge')
    view({ state: 'MERGED', mergedAt: new Date().toISOString(), mergeCommit: { oid: 'f'.repeat(40) } })
    const state = async () => (await c.call<Result<'helper.list'>>('helper.list')).state[bot.id]!
    const ask = (await until(async () => (await state()).ask, 10_000, 'its card'))!
    expect(ask).toMatchObject({ merged: 8, rules: { may: ['merge-small'] } })
    // The human lowered its limit while the card waited: a yes to merges does not take that back.
    await c.call('helper.put', { helper: { ...bot, maxUsd: 2 } })
    await c.call('helper.decide', { id: bot.id, at: ask.at, helper: ask.helper, rules: true })
    expect((await state()).may).toEqual(['merge-small'])
    expect((await c.call<Result<'helper.list'>>('helper.list')).helpers[0]).toMatchObject({ maxUsd: 2 })
    const row = () => takenRow(store.signedOf(bot.id)).length
    expect(row()).toBe(8)
    store.log({ project: p.id, key: 'FP-7', run: 1 }, 'hold', 'queued', 'sent back', { by: 'the human' })
    expect(row()).toBe(1)
  }, 30_000)

  test('accept signs only the commit that the card showed: one made after the park goes to its PR unsigned', async () => {
    const { c, p, db, reach, item, sha } = await atPr({}, { protected: ['f*.txt'] })
    const { dir } = db.query('SELECT w.dir FROM workspaces w JOIN factory_items i ON i.workspace = w.id').get() as {
      dir: string
    }
    writeFileSync(join(dir, 'late.txt'), 'x\n')
    await git(dir, ['add', 'late.txt'])
    await commit(dir, 'late')
    expect(await item('ENG-1')).toMatchObject({ sha, waits: [{ kind: 'hold' }] })
    db.query("UPDATE factory_items SET check_out = 'ok'").run() // its check passed on that commit
    await act(c, p.id, 'ENG-1', { do: 'accept' })
    const late = (await git(dir, ['rev-parse', 'HEAD'])).trim()
    expect(await reach('ENG-1', 'merge')).toMatchObject({ sha: late, signed: null })
    expect(late).not.toBe(sha)
    expect(db.query('SELECT check_out FROM factory_items').get()).toEqual({ check_out: null }) // not on the late one
  }, 30_000)

  test('a hostd restart at the merge: the item stays there and merges at its sha', async () => {
    const l = await atPr({})
    l.c.close()
    await l.s.stop()
    const c = await client((await start(l.home, agent('hang').factory)).path)
    await tracker(c) // its ticket's links are read again before a merge
    l.view()
    await until(() => (l.merges().some((x) => x.startsWith('pr merge')) ? true : null), 10_000, 'the merge')
    expect(l.merges()).toContain(`pr merge ${URL} --squash --match-head-commit ${l.sha}`)
    expect((await c.call<{ items: FactoryItem[] }>('factory.list', {})).items[0]!.step).toBe('merge')
  }, 30_000)

  test('a merge rule set or removed moves an open PR between its steps', async () => {
    const { c, p, reach, view } = await atPr(null)
    view()
    const rule = (merge: object | null) => c.call('settings.setLocal', { project: p.id, patch: { factory: { merge } } })
    await rule({ alone: 'none' })
    await reach('ENG-1', 'merge')
    await rule(null)
    expect(await reach('ENG-1', 'pr')).toMatchObject({ attempts: 0 })
  })

  test('a hostd restart at the PR, then in the window: the item stays at its step and goes on', async () => {
    const l = await atPr(null)
    const again = async (stop: () => Promise<unknown>) => {
      await stop()
      const s = await start(l.home, agent('hang').factory),
        c = await client(s.path)
      await tracker(c)
      const at = async () => placeOf((await c.call<{ items: FactoryItem[] }>('factory.list', {})).items[0]!)
      return { at, stop: () => (c.close(), s.stop()) }
    }
    const pr = await again(() => (l.c.close(), l.s.stop()))
    expect(await pr.at()).toBe('pr')
    writeFileSync(join(treeOf(l.db).dir, 'left.txt'), 'x\n')
    l.view({ state: 'MERGED', mergedAt: new Date().toISOString(), mergeCommit: { oid: 'f'.repeat(40) } })
    await until(async () => ((await pr.at()) === 'window' ? true : null), 10_000, 'the merge read')
    await polls(2)
    expect(treeOf(l.db).archived_at).toBeNull() // it has work that no commit keeps
    const held = await again(pr.stop)
    expect(await held.at()).toBe('window')
    l.db.query('UPDATE factory_items SET reason = NULL, merged_at = 1').run()
    await until(async () => ((await held.at()) === 'kept' ? true : null), 10_000, 'its window over')
  })

  test("DD-104: M1 is this round's last reviewer's pass: an earlier seat's, or an earlier round's, is not enough", async () => {
    const { view, waits, sha, db } = await atPr({}, {}, false)
    const at = sha.slice(0, 12)
    tune({ classes: { standard: { reviewers: 2 } } })
    const put = (seat: number, round: string) =>
      db
        .query(
          `INSERT INTO factory_verdicts (project, key, run, round, seat, sha, pass, criteria, ts) SELECT project, key, 1, ${round}, ?, sha, 1, '[]', 0 FROM factory_items`,
        )
        .run(seat)
    put(0, 'round')
    put(1, 'round + 1')
    view({ mergeable: 'UNKNOWN' }) // M9, the last fact: no poll after the pass merges
    await waits(`M1 (no reviewer pass on every criterion at ${at})`)
    put(1, 'round')
    view({ headRefOid: 'b'.repeat(40) })
    await waits(`M2 (the PR head is bbbbbbbbbbbb, not ${at})`)
  })

  test("each missing fact holds the merge with its reason, in order; all met: ready, then squash at the run's sha", async () => {
    const { view, waits, merges, sha, db, tk, reach } = await atPr({}, {}, false)
    const at = sha.slice(0, 12)
    // M9, the last fact, is missing till the end: no poll between two steps finds all facts met and merges
    const open = (o: object = {}) => view({ mergeable: 'UNKNOWN', ...o })
    open()
    await waits(`M1 (no reviewer pass on every criterion at ${at})`)
    db.query(
      "INSERT INTO factory_verdicts (project, key, run, round, sha, pass, criteria, ts) SELECT project, key, 1, round, sha, 1, '[]', 0 FROM factory_items",
    ).run()
    open({ headRefOid: 'b'.repeat(40) })
    await waits(`M2 (the PR head is bbbbbbbbbbbb, not ${at})`)
    open({ statusCheckRollup: [] })
    await waits(`M3 (CI: no checks on ${at} yet)`)
    open({
      statusCheckRollup: [
        ...GREEN,
        { name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE' },
        { name: 'e2e', status: 'IN_PROGRESS' },
      ],
    })
    await waits(`M3 (CI: 1 failing, 1 pending on ${at})`)
    open()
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
    await waits('M9 (GitHub: unknown)')
    expect(merges()).toEqual([])
    view()
    await until(() => (merges().length === 2 ? true : null), 10_000, 'the merge')
    expect(merges()).toEqual([`pr ready ${URL}`, `pr merge ${URL} --squash --match-head-commit ${sha}`])
    prIs({ state: 'MERGED', mergeCommit: { oid: 'c'.repeat(40) }, baseRefName: 'main' })
    expect((await reach('ENG-1', 'window')).heldUntil).toBeGreaterThan(Date.now()) // the held window as any merge
    await until(() => treeOf(db).archived_at, 10_000, 'its workspace archived')
  }, 30_000)

  test("DD-131: a project's first ready PR merges: one before it whose CI hangs holds it no more, and says that it is late", async () => {
    const { c, p, view, merges, sha, db, item, fresh } = await atPr({})
    // A second PR before it: ENG-0 ranks first, and its CI never ends
    view({ statusCheckRollup: [] }, 8) // before its row: a poll must not read the default green view for it
    db.run('CREATE TEMP TABLE t AS SELECT * FROM factory_items')
    db.run("UPDATE t SET key = 'ENG-0', rank = 0, reason = 'https://github.com/o/r/pull/8', why = ?", [
      JSON.stringify({ code: 'pr', args: { url: 'https://github.com/o/r/pull/8', n: '8' } }),
    ])
    db.run('INSERT INTO factory_items SELECT * FROM t')
    db.run(
      "INSERT INTO factory_verdicts (project, key, run, round, sha, pass, criteria, ts) SELECT project, 'ENG-0', run, round, sha, pass, criteria, ts FROM factory_verdicts",
    )
    await fresh()
    expect((await c.call<Result<'factory.list'>>('factory.list', {})).projects[p.id]?.mergeQueue).toEqual([
      'ENG-0',
      'ENG-1',
    ])
    view()
    await until(() => (merges().length >= 2 ? true : null), 10_000, 'the merge')
    expect(merges().slice(0, 2)).toEqual([`pr ready ${URL}`, `pr merge ${URL} --squash --match-head-commit ${sha}`])
    db.run("UPDATE factory_log SET ts = 0 WHERE key = 'ENG-0'") // its CI began long ago
    await until(
      async () => (waitOf(await item('ENG-0'), 'merge')?.why?.code === 'M3late' ? true : null),
      10_000,
      'its CI late',
    )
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
    putAt(db, 'closed', "key = 'ENG-1'")
    await reach('ENG-2', 'merge')
  }, 30_000)

  test('a PR in conflict with the base goes back to its builder, told to merge the base in; over its dollars, to another builder, told the same', async () => {
    const { view, list, a, db, stopped } = await atPr({}),
      n = a.sends.length
    db.query('UPDATE factory_items SET cost_usd = 999').run()
    view({ mergeable: 'CONFLICTING' })
    expect((await stopped('ENG-1')).code).toBe('usd')
    expect((await list()).log.find((l) => l.from === 'merge' && l.to === 'build')?.reason).toBe(
      'the PR conflicts with main',
    )
    expect(await until(() => a.sends[n] ?? null, 10_000, 'the next builder told')).toContain(
      'merge origin/main into this branch',
    )
  }, 30_000)

  test("the human's accept on the commit stands for the review, never for CI: a red one goes back to the builder by its jobs' names", async () => {
    const { view, waits, merges, sha, db, list, a } = await atPr({}, {}, false)
    const at = sha.slice(0, 12)
    view({ mergeable: 'UNKNOWN' })
    await waits(`M1 (no reviewer pass on every criterion at ${at})`)
    db.query('UPDATE factory_items SET signed = sha').run() // as the act toPr leaves it
    await waits('M9 (GitHub: unknown)')
    view({
      statusCheckRollup: [
        { name: 'mongo (1)', status: 'COMPLETED', conclusion: 'FAILURE' },
        { name: 'unit', status: 'COMPLETED', conclusion: 'SUCCESS' },
      ],
    })
    const back = await until(
      async () => (await list()).log.find((l) => l.from === 'merge' && l.to === 'build') ?? null,
      10_000,
      'back to the builder',
    )
    expect(back.reason).toBe(`waits for M3 (CI: mongo (1) failed on ${at})`)
    const said = `CI failed on your PR ${URL} at ${at}: mongo (1)`
    await until(() => a.sends.some((x) => x.includes(said)) || null, 10_000, 'the builder told')
    expect(merges()).toEqual([])
  }, 30_000)

  test('a conflict with no attempt and no other builder left: the PR stays and waits for the human, its builder not told', async () => {
    const { view, item, a } = await atPr({}, { retries: 0, swaps: 0 })
    view({ mergeable: 'CONFLICTING' })
    const it = await until(
      async () =>
        ((i) => (i.waits.some((w) => w.kind === 'merge' && w.why?.code === 'conflict') ? i : null))(
          await item('ENG-1'),
        ),
      10_000,
      'its wait',
    )
    expect(it).toMatchObject({ state: 'merge', attempts: 0 })
    expect(a.sends).toHaveLength(1)
  }, 30_000)

  test.each([false, true])(
    'a head behind the base is updated once every other fact is met; its new head on the same patch keeps the review and merges (its workspace archived: %p)',
    async (archived) => {
      const { c, view, waits, merges, sha, db, src, list, item } = await atPr({})
      const { dir } = treeOf(db)
      writeFileSync(join(src, 'other.txt'), 'x\n'.repeat(901)) // the base's lines are not the PR's: it stays a small one
      await git(src, ['add', 'other.txt'])
      await commit(src, 'other')
      await git(src, ['push', '-q', 'origin', 'HEAD:refs/heads/main'])
      // one that waits for another fact is not: each update would run its CI again for nothing
      const updated = () => ghCalls().some((x) => x.startsWith(`pr update-branch ${URL}`))
      view({
        statusCheckRollup: [
          { name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE' },
          { name: 'e2e', status: 'IN_PROGRESS' },
        ],
      })
      await waits('M3 (CI: 1 failing')
      expect(updated()).toBe(false)
      view()
      await until(() => (updated() ? true : null), 10_000, 'updated')
      // GitHub's update: a merge of main into the PR's branch
      await git(dir, ['fetch', '-q', 'origin'])
      await git(dir, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '-q', '--no-edit', 'origin/main'])
      const head = (await git(dir, ['rev-parse', 'HEAD'])).trim()
      await git(dir, ['push', '-q', 'origin', `${head}:refs/heads/updated`])
      await git(dir, ['reset', '-q', '--hard', sha])
      db.query("UPDATE factory_items SET check_out = 'ok'").run() // its check passed on the old head
      const went = (at: string) => JSON.stringify({ scan: { outcome: 'pass', sha: at } })
      db.query('UPDATE factory_items SET went = ?').run(went(sha))
      if (archived) {
        const id = (await item('ENG-1')).workspace
        await expect(c.call('workspace.remove', { id })).rejects.toThrow('a factory item works in it')
        await c.call('workspace.archive', { id }) // its PR is followed without its worktree
      }
      view({ headRefOid: head })
      await until(() => (merges().some((x) => x.includes(head)) ? true : null), 10_000, 'merged at the new head')
      expect((await item('ENG-1')).sha).toBe(head)
      expect(db.query('SELECT check_out, went FROM factory_items').get()).toEqual({ check_out: null, went: went(head) })
      expect((await list()).log.some((l) => l.reason?.startsWith('updated from the base, same patch'))).toBe(true)
      expect((await list()).log.some((l) => l.from === 'merge' && l.to === 'review')).toBe(false)
    },
    30_000,
  )

  test.each(['archive', 'remove'] as const)(
    'a red PR whose workspace the human took off (%s) goes back to a builder at the head of the PR, told what failed, and to merge again',
    async (how) => {
      const { c, p, view, item, reach, a, sha, db, src } = await atPr({})
      const was = (await item('ENG-1')).workspace
      const branch = (db.query('SELECT branch FROM workspaces WHERE id = ?').get(was!) as { branch: string }).branch
      await c.call(`workspace.${how}`, { id: was, force: true })
      // GitHub took main into the PR's branch, which a local copy of it does not have
      writeFileSync(join(src, 'other.txt'), 'x\n')
      await git(src, ['add', 'other.txt'])
      await commit(src, 'other')
      await git(src, ['push', '-q', 'origin', 'HEAD:refs/heads/main'])
      const gh = await temp()
      await git(gh, ['clone', '-q', '-b', branch, (await git(p.path, ['remote', 'get-url', 'origin'])).trim(), 'x'])
      const x = join(gh, 'x')
      await git(x, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '-q', '--no-edit', 'origin/main'])
      const head = (await git(x, ['rev-parse', 'HEAD'])).trim()
      await git(x, ['push', '-q', 'origin', `HEAD:refs/heads/${branch}`])
      if (how === 'remove') await git(p.path, ['branch', branch, sha])
      const n = a.sends.length
      view({
        headRefName: branch,
        headRefOid: head,
        statusCheckRollup: [{ name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE' }],
      })
      const told = await until(() => a.sends.slice(n).find((x) => x.includes('CI failed on your PR')), 10_000, 'told')
      expect(told).toContain('lint')
      // a new builder hears first that the work is there; the old one only what failed
      expect(a.sends.slice(n).findIndex((x) => x.includes('Do not start over'))).toBe(how === 'remove' ? 0 : -1)
      await until(async () => ![sha, head].includes((await item('ENG-1')).sha!), 10_000, 'a new commit')
      const it = await reach('ENG-1', 'merge')
      expect(it.workspace === was).toBe(how === 'archive')
      // its new commits are on the same PR's branch, on top of the old one
      const pushed = await git(p.path, ['ls-remote', 'origin', `refs/heads/${branch}`])
      expect(pushed).toStartWith(it.sha!)
      await git(p.path, ['merge-base', '--is-ancestor', head, it.sha!])
    },
    30_000,
  )

  test("test: the project's scripts on the head's sha, after the setup; no checkout merges nothing; a failure that fails again on its rerun goes back to the builder with its output", async () => {
    const { c, p, view, waits, merges, sha, list, a } = await atPr({ test: ['t'] })
    // t fails as bun test does on src/x.test.ts, a file that fails alone too and marks each run of it
    const t = await temp()
    writeFileSync(
      join(t, 'x.test.ts'),
      `import { test } from 'bun:test'\nimport { appendFileSync } from 'node:fs'\ntest('x', () => {\n  appendFileSync(${JSON.stringify(join(t, 'ran'))}, 'x')\n  throw new Error('boom')\n})\n`,
    )
    await c.call('settings.setLocal', {
      project: p.id,
      patch: {
        scripts: {
          setup: 'touch .set-up',
          run: {
            t: {
              command: `test -e .set-up && mkdir -p src && cp ${t}/x.test.ts src/ && printf 'src/x.test.ts:\\n(fail) x [1ms]\\n\\n 1 fail\\n'; exit 1`,
            },
          },
        },
      },
    })
    const trees = join(p.path, '.git', 'worktrees')
    chmodSync(trees, 0o555) // git cannot add a worktree
    view()
    await waits('M3 (the test on the base did not run').finally(() => chmodSync(trees, 0o755))
    expect(merges()).toEqual([])
    const back = await until(
      async () => (await list()).log.find((l) => l.from === 'merge' && l.to === 'build') ?? null,
      15_000,
      'back to the builder',
    )
    expect(back.reason).toBe(`M3: the test on the base failed at ${sha.slice(0, 12)}: t: exit 1`)
    expect(readFileSync(join(t, 'ran'), 'utf8')).toBe('x') // one rerun of the failed file
    const said = `the merge test failed on your PR at ${sha.slice(0, 12)} (t: exit 1)`
    const told = await until(() => a.sends.find((x) => x.includes(said)), 10_000, 'the builder told')
    expect(told).toContain('src/x.test.ts:\n(fail) x [1ms]\n\n 1 fail')
    expect(merges()).toEqual([])
  }, 30_000)

  // Else a slow host sends finished work back to its builder, again and again (DD-267).
  test('a base test out of its minutes waits for the human, once a commit; run again, its exit code goes to the builder', async () => {
    const { c, p, view, merges, sha, item, list } = await atPr({ test: ['t'], minutes: 0.02 })
    const dir = await temp(),
      ran = join(dir, 'ran'),
      runs = () => (existsSync(ran) ? readFileSync(ran, 'utf8') : '')
    const set = (command: string, factory = {}) =>
      c.call('settings.setLocal', { project: p.id, patch: { factory, scripts: { run: { t: { command } } } } })
    await set(`printf x >> ${ran}; sleep 60`)
    view()
    const stays = async (n: number) => {
      const i = await until(
        async () => ((i) => (waitOf(i, 'merge')?.why?.args.n === n ? i : null))(await item('ENG-1')),
        20_000,
        `out of time after ${n}`,
      )
      const why = { code: 'M3timeout', args: { sha: sha.slice(0, 12), n } }
      expect(i).toMatchObject({ state: 'merge', attempts: 0, waits: [{ kind: 'merge', by: 'human', why }] })
    }
    await stays(0.02)
    // it fails at once, and the rerun of its failed file hangs; neither a poll nor a new limit starts it
    writeFileSync(
      join(dir, 'x.test.ts'),
      `import { appendFileSync } from 'node:fs'\nappendFileSync(${JSON.stringify(ran)}, 'z')\nawait Bun.sleep(60_000)\n`,
    )
    await set(
      `printf y >> ${ran}; mkdir -p src && cp ${dir}/x.test.ts src/ && printf 'src/x.test.ts:\n(fail) x [1ms]\n\n 1 fail\n'; exit 1`,
      { merge: { minutes: 0.08 } },
    )
    await polls(4)
    await stays(0.02)
    expect(runs()).not.toContain('y')
    await act(c, p.id, 'ENG-1', { do: 'retest' })
    await stays(0.08)
    expect(runs()).toEndWith('yz')
    await set('exit 4', { merge: { minutes: 1 } })
    await act(c, p.id, 'ENG-1', { do: 'retest' })
    const back = await until(
      async () => (await list()).log.find((l) => l.from === 'merge' && l.to === 'build') ?? null,
      15_000,
      'back to the builder',
    )
    expect(back.reason).toBe(`M3: the test on the base failed at ${sha.slice(0, 12)}: t: exit 4`)
    expect((await item('ENG-1')).attempts).toBe(1)
    expect(merges()).toEqual([])
  }, 60_000)

  test('a failed base test with no attempt and no other builder left stays in pr, and holds no PR behind it', async () => {
    const { c, p, view, merges, sha, db, item, fresh } = await atPr({ test: ['t'] }, { swaps: 0 }, false)
    const script = (command: string) =>
      c.call('settings.setLocal', { project: p.id, patch: { scripts: { run: { t: { command } } } } })
    await script('exit 4')
    view({ statusCheckRollup: [] }, 7) // before the view of every PR: a poll between the two would read ENG-1 as green
    // ENG-0 ranks first, has its reviewer's pass and no attempt left; ENG-1 waits for its CI
    db.run('CREATE TEMP TABLE t AS SELECT * FROM factory_items')
    db.run("UPDATE t SET key = 'ENG-0', rank = 0, attempts = 99, reason = 'https://github.com/o/r/pull/8', why = ?", [
      JSON.stringify({ code: 'pr', args: { url: 'https://github.com/o/r/pull/8', n: '8' } }),
    ])
    db.run('INSERT INTO factory_items SELECT * FROM t')
    const pass = (key: string) =>
      db
        .query(
          "INSERT INTO factory_verdicts (project, key, run, round, sha, pass, criteria, ts) SELECT project, key, 1, round, ?, 1, '[]', 0 FROM factory_items WHERE key = ?",
        )
        .run(sha, key)
    await fresh() // a gh that found no view of 7 may still read the one of every PR
    pass('ENG-0')
    pass('ENG-1')
    view()
    const stuck = {
      state: 'merge',
      waits: [{ kind: 'merge', why: { code: 'M3test', args: { sha: sha.slice(0, 12), how: 't: exit 4' } } }],
    }
    await until(
      async () => (waitOf(await item('ENG-0'), 'merge')?.why?.code === 'M3test' ? true : null),
      15_000,
      'ENG-0 stuck',
    )
    await fresh() // not its turn, it keeps its wait: no flip back to the queue
    expect(await item('ENG-0')).toMatchObject(stuck)
    await script('true')
    view({}, 7)
    await until(() => (merges().some((x) => x.startsWith(`pr merge ${URL}`)) ? true : null), 15_000, 'ENG-1 merged')
    expect(merges()).toContain(`pr merge ${URL} --squash --match-head-commit ${sha}`)
  }, 30_000)
})

// The factory line's outcomes (factory/factory.ts prPoll's held window, escape, metrics): on scripted agents, a fake gh and
// a real origin the test pushes reverts to.
describe('the held window', () => {
  const DAY = 86_400_000

  // An item through to merged, with SHA as its landed commit; pr: more of GitHub's view (its base branch, origin's main by
  // default; absent: the workspace's). base: where reverts go.
  async function merged(
    o: object = {},
    sha = 'a'.repeat(40),
    pr: { baseRefName?: string; mergedAt?: string } = { baseRefName: 'main' },
  ) {
    const l = await line('commit', o)
    await l.c.call('factory.enqueue', { project: l.p.id, key: 'ENG-1' })
    await l.reach('ENG-1', 'pr')
    prIs({ state: 'MERGED', mergeCommit: { oid: sha }, ...pr })
    const it = await l.reach('ENG-1', 'window')
    prIs(null)
    const base = pr.baseRefName ?? (await l.c.call<Session[]>('session.list'))[0]!.workspace.baseBranch!
    // A commit on origin's base branch, committed at `at`: a revert of sha unless msg says otherwise.
    const revert = async (at = new Date(), to = base, msg = `Revert "x"\n\nThis reverts commit ${sha}.`) => {
      await git(l.src, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', msg], {
        GIT_COMMITTER_DATE: at.toISOString(),
      })
      await git(l.src, ['push', '-q', 'origin', `HEAD:refs/heads/${to}`])
      return (await git(l.src, ['rev-parse', 'HEAD'])).trim()
    }
    const end = (ms: number) =>
      openDb(l.home)
        .raw.query('UPDATE factory_items SET merged_at = ?')
        .run(ms - 7 * DAY)
    return { ...l, it, sha, revert, end }
  }

  test("merged is held for heldDays from GitHub's merge time; once the window passes without a revert it is kept", async () => {
    const at = new Date(Date.now() - 2 * DAY).toISOString() // merged while hostd was down
    const { it, reach, list, c, p } = await merged({ heldDays: 3 }, undefined, { baseRefName: 'main', mergedAt: at })
    expect(it.heldUntil).toBe(Date.parse(at) + 3 * DAY)
    await polls(3) // polls past it: in its window
    expect((await list()).items[0]!.state).toBe('window')
    // heldDays changed: the window's end moves with it, longer, then shorter than its age
    await c.call('settings.setLocal', { project: p.id, patch: { factory: { heldDays: 5 } } })
    await until(
      async () => ((await list()).items[0]!.heldUntil === Date.parse(at) + 5 * DAY ? true : null),
      5_000,
      'held 5d',
    )
    await c.call('settings.setLocal', { project: p.id, patch: { factory: { heldDays: 1 } } })
    await reach('ENG-1', 'kept')
    expect((await list()).log.map((l) => l.to).slice(-2)).toEqual(['window', 'kept'])
  }, 30_000)

  type Merged = Awaited<ReturnType<typeof merged>>
  // A revert of the landed SHA within the window escapes it, the revert named, wherever its base is read from.
  test.each([
    [
      'a revert of the landed SHA on the base branch within the window escapes it, with the revert named',
      { baseRefName: 'main' },
      'main',
      null,
    ],
    [
      "its workspace gone, a revert on origin's default branch still escapes it", // a PR base that GitHub did not name
      {},
      'main', // origin's HEAD
      async (l: Merged) => {
        // a clone with no origin/HEAD, and a fetch that makes none (git before 2.48)
        await git(l.src, ['config', 'remote.origin.followRemoteHEAD', 'never'])
        await git(l.src, ['remote', 'set-head', 'origin', '-d']).catch(() => {})
        openDb(l.home).raw.run("UPDATE factory_items SET workspace = 'gone'")
      },
    ],
    ["the PR's own base is searched, not its workspace's", { baseRefName: 'develop' }, 'develop', null],
  ] as const)(
    '%s',
    async (_, pr, to, before) => {
      const l = await merged({}, undefined, pr)
      await before?.(l)
      const sha = await l.revert(new Date(), to)
      expect((await l.reach('ENG-1', 'escaped')).reason).toBe(`revert ${sha}`)
    },
    30_000,
  )

  test('an origin it cannot fetch decides nothing: merged past its window, noted once; escape refused past it', async () => {
    const { c, p, src, end, item, list, reach } = await merged()
    const url = (await git(src, ['remote', 'get-url', 'origin'])).trim()
    await git(src, ['remote', 'set-url', 'origin', '/nonexistent/origin'])
    await c.call('settings.approveOrigin', { project: p.id, now: '/nonexistent/origin' }) // the human's: unfetchable, not moved
    end(Date.now() - 1000)
    await polls(8) // several polls
    expect((await item('ENG-1')).state).toBe('window')
    expect((await list()).log.filter((l) => l.reason?.startsWith('held check: git fetch')).length).toBe(1)
    await expect(act(c, p.id, 'ENG-1', { do: 'escape', reason: 'late' })).rejects.toThrow(
      'ENG-1 is past its held window',
    )
    await git(src, ['remote', 'set-url', 'origin', url])
    await c.call('settings.approveOrigin', { project: p.id, now: url })
    await reach('ENG-1', 'kept')
  }, 30_000)

  test('a key enqueued again over its held run: a kept run keeps its outcome and dollars; a merged one is still watched, and a revert or an escape ends that run, not the new one', async () => {
    const { c, p, end, reach, revert, list, item } = await merged()
    const halt = (on: boolean) => c.call('factory.halt', { project: p.id, on })
    // the key again, its new run waiting
    const again = async () => (
      await halt(true),
      (await c.call<{ items: FactoryItem[] }>('factory.enqueue', { project: p.id, key: 'ENG-1' })).items[0]!
    )
    const metrics = async () => (await c.call<FactoryMetrics[]>('factory.metrics', { project: p.id }))[0]!
    // the waiting run on through its PR to merged at sha
    const land = async (sha: string) => {
      await halt(false)
      await reach('ENG-1', 'pr')
      prIs({ state: 'MERGED', mergeCommit: { oid: sha }, baseRefName: 'main' })
      await reach('ENG-1', 'window')
      prIs(null)
    }
    // run 1 kept: its outcome and dollars stay in the metrics
    end(Date.now() - 1000)
    await reach('ENG-1', 'kept')
    await again()
    const kept = await metrics()
    expect([kept.closed.kept, kept.usdPerKept]).toEqual([1, 0.5])
    // run 2 merged, the key again: a revert escapes run 2, run 3 goes on
    const two = 'b'.repeat(40)
    await land(two)
    expect((await again()).run).toBe(3)
    const sha = await revert(new Date(), 'main', `Revert "x"\n\nThis reverts commit ${two}.`)
    const escaped = async () => (await list()).log.find((x) => x.to === 'escaped')
    await until(async () => (await escaped()) ?? null, 10_000, 'run 2 escaped')
    expect(await escaped()).toMatchObject({ run: 2, from: 'window', reason: `revert ${sha}` })
    expect(await item('ENG-1')).toMatchObject({ run: 3, state: 'queued' })
    expect(await metrics()).toMatchObject({ closed: { kept: 1, escaped: 1 }, inWindow: 0 })
    // run 3 merged with no landed SHA, the key again: the act escapes run 3, run 4 goes on
    await land('')
    await again()
    const it = await act(c, p.id, 'ENG-1', { do: 'escape', reason: 'broke the login' })
    expect([it.run, it.state]).toEqual([4, 'queued'])
    expect((await list()).log.at(-1)).toMatchObject({
      run: 3,
      from: 'window',
      to: 'escaped',
      reason: 'broke the login',
    })
    await expect(act(c, p.id, 'ENG-1', { do: 'escape', reason: 'again' })).rejects.toThrow(
      'ENG-1 is queued; only a merged run',
    )
  }, 60_000)
  test("escape: the user's, merged to escaped with a reason; refused otherwise", async () => {
    expect(AGENT_METHODS).not.toContain('factory.act')
    const { c, p, end, reach } = await merged({}, '')
    await expect(act(c, p.id, 'ENG-1', { do: 'escape', reason: ' ' })).rejects.toThrow(
      'reason must be a non-empty string',
    )
    const it = worded(await act(c, p.id, 'eng-1', { do: 'escape', reason: 'broke the login' }))
    expect([it.state, it.reason]).toEqual(['escaped', 'broke the login'])
    await expect(act(c, p.id, 'ENG-1', { do: 'escape', reason: 'again' })).rejects.toThrow(
      'ENG-1 is escaped; only a merged run',
    )
    end(1)
    await polls(3)
    expect((await reach('ENG-1', 'escaped')).state).toBe('escaped') // off the window: never kept after
  }, 30_000)

  test("an item's spend keeps what the fresh limits reset", async () => {
    const { c, p, reach, home, list } = await line('noop', { retries: 0, swaps: 0 })
    await c.call('factory.enqueue', { project: p.id, key: 'ENG-1' })
    await reach('ENG-1', 'deferred') // no commits: put off, with new limits for its next go
    expect([(await list()).items[0]!.costUsd, openDb(home).raw.query('SELECT spent FROM factory_items').get()]).toEqual(
      [0, { spent: 0.5 }],
    )
  }, 30_000)

  test("metrics from the line's tables: held rate with its interval, $/kept, first pass, limits, human minutes, in window", async () => {
    const { c, p, home } = await line('hang')
    const db = openDb(home).raw,
      now = Date.now(),
      m = 60_000
    const item = (key: string, state: Place, cost: number, ask: string | null = null) =>
      db
        .query(
          'INSERT INTO factory_items (project, key, phase, step, end, hold, prompt, spent, merged_at, ask, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)',
        )
        .run(
          p.id,
          key,
          ...stood(state === 'hold' ? 'build' : state),
          Number(state === 'hold'),
          key,
          cost,
          state === 'window' ? now : null,
          ask,
        )
    const log = (key: string, moves: [string | null, string, FactoryLogWhy, number][]) => {
      for (const [from, to, why, ago] of moves) putLog(db, p.id, key, now - ago, from, to, why)
    }
    const path = (
      end: string,
      at: number,
      extra: [string | null, string, FactoryLogWhy, number][] = [],
    ): [string | null, string, FactoryLogWhy, number][] => [
      [null, 'queued', null, at + 9 * m],
      ['queued', 'build', null, at + 8 * m],
      ...extra,
      ['build', 'check', 's', at + 5 * m],
      ['check', 'review', null, at + 4 * m],
      ['review', 'pr', 'u', at + 3 * m],
      ['pr', 'window', 's', at + 2 * m],
      ['window', end, null, at],
    ]
    ;(item('A-1', 'kept', 2),
      log('A-1', [
        ...path('kept', m),
        ['build', 'build', { code: 'questionAsked', text: 'question asked' }, 12 * m],
        ['build', 'build', { code: 'questionOver', text: 'question answered after 5m' }, 7 * m],
        // notes, no moves: no second round, no merge
        ['review', 'review', 'provider: overloaded; waiting', 3.5 * m],
        ['window', 'window', 'held check: git fetch: offline', 1.5 * m],
      ]))
    ;(item('B-1', 'kept', 3),
      log(
        'B-1',
        path('kept', m, [
          ['build', 'check', 's', 7.5 * m],
          ['check', 'review', null, 7 * m],
          ['review', 'build', 'review failed: c1', 6 * m],
        ]),
      ))
    ;(item('C-1', 'escaped', 1), log('C-1', path('escaped', m)))
    ;(item('D-1', 'dropped', 4),
      log('D-1', [
        [null, 'queued', null, 60 * m],
        ['queued', 'build', null, 50 * m],
        ['build', 'hold', because('turns', { n: 30 }), 40 * m],
        ['hold', 'dropped', 'by the human', 30 * m],
      ]))
    ;(item('E-1', 'window', 1), log('E-1', path('window', m).slice(0, -1)))
    ;(item('F-1', 'kept', 9),
      log('F-1', [...path('kept', 30 * DAY), ['window', 'window', 'held check: git fetch: offline', DAY]])) // before the period, its note in it
    ;(item('G-1', 'hold', 2),
      log('G-1', [
        [null, 'queued', null, 30 * m],
        ['queued', 'build', null, 25 * m],
        ['build', 'hold', because('usd', { usd: 10 }), 20 * m],
      ])) // parked now
    log('A-1', [['kept', 'kept', because('released', { tag: 'v1.2.0' }), m / 2]])
    const [x] = await c.call<FactoryMetrics[]>('factory.metrics', { project: p.id })
    const [lo, hi] = wilson(2, 3)
    // fpy: of A, B, C, E merged then, A kept clean (B sent back by its review, C escaped, E still held); limited: D and G of the six that moved
    expect(x).toEqual({
      project: p.id,
      days: 7,
      closed: { kept: 2, escaped: 1, closed: 0, dropped: 1 },
      held: { k: 2, n: 3, lo, hi },
      usdPerKept: 5,
      fpy: { k: 1, n: 4 },
      lead: { n: 4, median: 7, p90: 7 }, // the go to the merge of A, B, C and E
      // B went two times to build and review; D and G stopped at build, D's park ended, G's goes on
      stays: [
        { place: 'queued', n: 6, median: 1, p90: 10 },
        { place: 'build', n: 7, median: 3, p90: 10 },
        { place: 'check', n: 5, median: 1, p90: 1 },
        { place: 'review', n: 5, median: 1, p90: 1 },
        { place: 'pr', n: 4, median: 1, p90: 1 },
        { place: 'hold', n: 1, median: 10, p90: 10 },
      ],
      limited: { k: 2, n: 6 },
      humanMin: 5 + 10 + 20,
      inWindow: 1,
      usd: 10,
      // A released then; B inspected again; A, B, C and E went to pr then, B's two inspections
      released: 1,
      reinspects: 1,
      rounds: { prs: 4, n: 5 },
      you: 0,
    })
    expect((await c.call<FactoryMetrics[]>('factory.metrics', { project: p.id, days: 60 }))[0]!.closed.kept).toBe(3)
    await expect(c.call('factory.metrics', { days: 0 })).rejects.toThrow('days must be a number over 0')
  })

  test("the human's decisions in the period, no rule's", async () => {
    const { c, p, home } = await line('hang')
    const store = createFactoryStore(openDb(home).raw),
      now = Date.now(),
      of = (key: string) => ({ project: p.id, key, run: 1 })
    for (const [key, ago] of [
      ['A', 0],
      ['B', 30 * DAY],
    ] as const)
      // B: before the period
      store.journalHuman(of(key), 'gate', 'm', 'go', null, null, '', now - ago)
    store.putWrite(of('C'), 'm', 'r', 'rule 1', now)
    expect((await c.call<FactoryMetrics[]>('factory.metrics', { project: p.id }))[0]!.you).toBe(1)
  })

  test("the history is walked whole: a merge's revert in the window is found under later commits dated before the merge; a revert dated before it is not its", async () => {
    const {
      reach,
      src,
      sha: landed,
    } = await merged({}, undefined, { baseRefName: 'main', mergedAt: new Date(Date.now() - 2 * DAY).toISOString() }) // GitHub's time, not hostd's
    const at = async (msg: string, date: Date) => {
      await git(src, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', msg], {
        GIT_COMMITTER_DATE: date.toISOString(),
      })
      return (await git(src, ['rev-parse', 'HEAD'])).trim()
    }
    // a merge's revert (git revert -m: "…, reversing"), a day after the merge: before hostd saw it
    const sha = await at(
      `Revert "Merge x"\n\nThis reverts commit ${landed}, reversing\nchanges made to ${'c'.repeat(40)}.`,
      new Date(Date.now() - DAY),
    )
    for (let i = 0; i < 8; i++) await at(`rebased in ${i}`, new Date(Date.now() - 3 * DAY)) // past the slop git's --since walks
    await at(`Revert "x"\n\nThis reverts commit ${landed}.`, new Date(Date.now() - 3 * DAY)) // on top, before the merge: not its revert
    await git(src, ['push', '-q', 'origin', 'HEAD:refs/heads/main']) // at once: no poll sees the revert alone on top
    expect((await reach('ENG-1', 'escaped')).reason).toBe(`revert ${sha}`)
  }, 30_000)
})

// Release by rule ([factory.release], factory/cut.ts): on the candidate (origin's main head) in a worktree of its own,
// each missing fact holds the release with its reason on each included ticket; all met, the recipe runs once and the
// tag it makes goes to the tickets. Scripted agents, a fake gh, a real origin.
describe('the release', () => {
  // The line with release's test as the project's run script "t", after a setup that marks the candidate's worktree.
  async function tested(mode: 'commit' | 'hang', release: { test?: string; recipe?: string; signoff?: boolean }) {
    const l = await line(mode, { release: { ...release, ...(release.test !== undefined && { test: ['t'] }) } })
    if (release.test !== undefined)
      await l.c.call('settings.setLocal', {
        project: l.p.id,
        patch: {
          scripts: {
            setup: 'touch .set-up',
            run: { t: { command: `test -e .set-up && rm .set-up && { ${release.test}; }` } },
          },
        },
      })
    return l
  }

  // v0.1.0 on origin's main, then ENG-1 merged as a real commit on it (its landed SHA), held. release: the rule; byHand:
  // that commit tagged v0.1.1 before the merge is seen (released by hand).
  async function landed(
    release: { test?: string; recipe?: string; signoff?: boolean },
    byHand = false,
    before?: (src: string) => Promise<unknown>,
  ) {
    const l = await tested('commit', release)
    await l.c.call('project.setTrust', { project: l.p.id, mode: 'trusted' }) // the line comments on tickets of a trusted project
    const push = async (msg: string) => {
      await commit(l.src, msg, '--allow-empty')
      await git(l.src, ['push', '-q', 'origin', 'HEAD:refs/heads/main'])
      return (await git(l.src, ['rev-parse', 'HEAD'])).trim()
    }
    await git(l.src, ['tag', 'v0.1.0'])
    await git(l.src, ['push', '-q', 'origin', 'v0.1.0'])
    await l.c.call('factory.enqueue', { project: l.p.id, key: 'ENG-1' })
    await l.reach('ENG-1', 'pr')
    const sha = await push("ENG-1's squash")
    if (byHand) (await git(l.src, ['tag', 'v0.1.1']), await git(l.src, ['push', '-q', 'origin', 'v0.1.1']))
    await before?.(l.src) // before the merge is seen: no poll has a candidate yet
    prIs({ state: 'MERGED', mergeCommit: { oid: sha }, baseRefName: 'main' })
    await l.reach('ENG-1', 'window')
    prIs(null)
    const status = () => l.tk.asks.filter((x) => x.op === 'comment').at(-1)?.args.text ?? ''
    const shows = (s: string) =>
      until(() => (status().includes(`Release: ${s}`) ? status() : null), 15_000, `Release: ${s}`)
    const head = async () => (await git(l.src, ['rev-parse', 'HEAD'])).trim().slice(0, 12)
    return { ...l, sha, push, status, shows, head }
  }

  test('a run whose work landed outside the line, from working: its merge joins the release candidate', async () => {
    const l = await tested('hang', { test: 'true' })
    await l.c.call('project.setTrust', { project: l.p.id, mode: 'trusted' })
    await l.c.call('factory.enqueue', { project: l.p.id, key: 'ENG-1' })
    await l.reach('ENG-1', 'build')
    await commit(l.src, "ENG-1's squash", '--allow-empty')
    await git(l.src, ['push', '-q', 'origin', 'HEAD:refs/heads/main'])
    const sha = (await git(l.src, ['rev-parse', 'HEAD'])).trim()
    landedIs([
      {
        number: 9,
        mergeCommit: { oid: sha },
        mergedAt: new Date().toISOString(),
        baseRefName: 'main',
        isCrossRepository: false,
      },
    ])
    await l.reach('ENG-1', 'window')
    const status = () => l.tk.asks.filter((x) => x.op === 'comment').at(-1)?.args.text ?? ''
    await until(() => (status().includes(`Release: ready at ${sha.slice(0, 12)}`) ? true : null), 15_000, 'ready')
  }, 30_000)

  test("all facts met: the recipe runs once in the candidate's own worktree, and its tag goes to the ticket", async () => {
    const marks = await temp()
    const { shows, item, src, list } = await landed({ test: 'true', recipe: `pwd >> ${marks}/ran && git tag v0.2.0` })
    await shows('v0.2.0')
    expect((await item('ENG-1')).state).toBe('window')
    await polls(5) // polls past it: never again on the same candidate
    const ran = readFileSync(join(marks, 'ran'), 'utf8').trim().split('\n')
    expect(ran.length).toBe(1)
    expect(ran[0]).not.toBe(src) // its own worktree, gone after
    expect(existsSync(ran[0]!)).toBe(false)
    expect((await list()).log.some((x) => x.reason?.startsWith('released in v0.2.0'))).toBe(true) // by rule, or the tag scan (releaseOf) saw the tag first
  }, 30_000)

  test('a hostd restart in the middle of the recipe: the release says it was cut off, and never runs it again', async () => {
    const marks = await temp()
    const l = await landed({ test: 'true', recipe: `echo x >> ${marks}/ran && sleep 30` })
    await until(() => (existsSync(join(marks, 'ran')) ? true : null), 15_000, 'the recipe')
    l.c.close()
    await l.s.stop()
    const c = await client((await start(l.home, agent('hang').factory)).path)
    await tracker(c)
    const why = async () =>
      waitOf((await c.call<{ items: FactoryItem[] }>('factory.list', {})).items[0]!, 'release')?.why ?? null
    await until(async () => ((await why())?.code === 'recipeFailed' ? true : null), 15_000, 'the cut-off recipe')
    expect((await why())!.args).toEqual({ sha: await l.head(), how: 'cut off by a hostd restart' })
    await polls(3)
    expect(readFileSync(join(marks, 'ran'), 'utf8')).toBe('x\n')
  }, 40_000)

  test('no recipe: ready on the ticket once the facts hold; a failing test (R4) and a dirtying one (R3) hold it', async () => {
    const one = await landed({ test: 'false' })
    await one.shows(`waits for R4 (test failed on ${await one.head()}: t: exit 1)`)
    await cleanup()
    const two = await landed({ test: 'touch dirt' })
    await two.shows(`waits for R3 (the test left the candidate's tree at ${await two.head()} dirty)`)
    await cleanup()
    const three = await landed({ test: 'true' })
    await three.shows(`ready at ${await three.head()}`)
  }, 60_000)

  test('R3: origin moves on past the candidate before its recipe: no recipe there; the new head is the candidate', async () => {
    const marks = await temp()
    const once = `[ -e ${marks}/pushed ] || { touch ${marks}/pushed && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m later && git push -q origin HEAD:main; }`
    const { shows, sha, src } = await landed({
      test: once,
      recipe: `git rev-parse HEAD >> ${marks}/ran && git tag v0.2.0`,
    })
    await shows('v0.2.0')
    const later = (await git(src, ['rev-parse', 'v0.2.0'])).trim()
    expect(later).not.toBe(sha) // the head the test pushed, not the first candidate
    expect(readFileSync(join(marks, 'ran'), 'utf8').trim().split('\n')).toEqual([later])
  }, 30_000)

  test("R3: the candidate's tree dirty before the test (a checkout hook writes into it): held, the test never runs", async () => {
    const marks = await temp(),
      hooks = await temp()
    const { shows, head } = await landed(
      { test: `touch ${marks}/tested`, recipe: `touch ${marks}/ran` },
      false,
      async (src) => {
        mkdirSync(hooks, { recursive: true })
        writeFileSync(join(hooks, 'post-checkout'), '#!/bin/sh\ntouch dirt\n')
        chmodSync(join(hooks, 'post-checkout'), 0o755)
        await git(src, ['config', 'core.hooksPath', hooks]) // every checkout of the repo's, the candidate's worktree too
      },
    )
    await shows(`waits for R3 (the candidate's tree at ${await head()} is not clean)`)
    expect([existsSync(join(marks, 'tested')), existsSync(join(marks, 'ran'))]).toEqual([false, false])
  }, 30_000)

  test("signoff: waits for the human's sign-off on the candidate (R5), a wrong sha signs nothing", async () => {
    const { c, p, shows, head, list, item } = await landed({ test: 'true', recipe: 'git tag v0.2.0', signoff: true })
    const at = await head()
    await shows(`waits for R5 (the human's sign-off on ${at})`)
    expect((await list()).projects[p.id]?.signoff?.slice(0, 12)).toBe(at) // the clients' Sign off, on the candidate
    expect(waitOf(await item('ENG-1'), 'release')?.why).toEqual({ code: 'R5', args: { sha: at } })
    await c.call('factory.release_signoff', { project: p.id, sha: '0000000' })
    await polls(3)
    await shows(`waits for R5 (the human's sign-off on ${at})`)
    await expect(c.call('factory.release_signoff', { project: p.id, sha: 'x' })).rejects.toThrow(
      'sha must be 7 to 40 hex digits',
    )
    await c.call('factory.release_signoff', { project: p.id, sha: at })
    expect((await list()).projects[p.id]?.signoff).toBeUndefined()
    await shows('v0.2.0')
    // the journal's: one candidate, each sign-off, a wait once a change (never once a poll, nor once an item)
    const ev = (await list()).events
    expect(ev.filter((e) => e.what === 'candidate').map((e) => e.text)).toEqual([at])
    expect(ev.filter((e) => e.what.startsWith('signed')).map((e) => [e.what, e.text, e.by])).toEqual([
      ['signed-other', '0000000', 'the human'],
      ['signed', at, 'the human'],
    ])
    const waits = ev.filter((e) => e.what === 'wait').map((e) => e.text)
    expect(waits[0]).toBe(`waits for R5 (the human's sign-off on ${at})`)
    expect(waits.filter((w, n) => w === waits[n - 1])).toEqual([])
  }, 30_000)

  test('factory.list releases: the candidate with its next tag while runs join it, then the tag it shipped in', async () => {
    const { c, p, shows, head, list, src } = await landed({
      test: 'true',
      recipe: 'git tag -a -m rel v0.2.0',
      signoff: true,
    })
    await shows(`waits for R5 (the human's sign-off on ${await head()})`)
    const sha = async (ref: string) => (await git(src, ['rev-parse', `${ref}^{commit}`])).trim()
    const first = { tag: 'v0.1.0', sha: await sha('v0.1.0'), n: 0 }
    expect((await list()).projects[p.id]?.releases).toEqual({ next: 'v0.1.1', sha: await sha('HEAD'), tags: [first] })
    await c.call('factory.release_signoff', { project: p.id, sha: await head() })
    await shows('v0.2.0')
    const shipped = { tag: 'v0.2.0', sha: await sha('v0.2.0'), n: 1 } // an annotated tag: its commit
    await until(
      async () => ((await list()).projects[p.id]?.releases?.tags[0]?.n === 1 ? true : null),
      15_000,
      'v0.2.0 in releases',
    )
    expect((await list()).projects[p.id]?.releases).toEqual({ next: 'v0.2.1', sha: null, tags: [shipped, first] })
  }, 30_000)

  test('a revert in the held window escapes the item and blocks the release (R2) till it is settled', async () => {
    // signoff: without it the merge's own candidate may be cut (v0.2.0) before the revert is pushed
    const { c, p, shows, push, sha, reach, item, head } = await landed({
      test: 'true',
      recipe: 'git tag v0.2.0',
      signoff: true,
    })
    await push(`Revert "x"\n\nThis reverts commit ${sha}.`)
    await reach('ENG-1', 'escaped')
    await shows('waits for R2 (ENG-1 escaped: settle it)')
    expect((await item('ENG-1')).unsettled).toBe(true) // the clients' Settle
    expect((await act(c, p.id, 'ENG-1', { do: 'settle' })).unsettled).toBeUndefined()
    await shows(`waits for R5 (the human's sign-off on ${await head()})`)
    await c.call('factory.release_signoff', { project: p.id, sha: await head() })
    await shows('v0.2.0')
  }, 30_000)

  test('a failing git read decides nothing: no recipe till the last tag reads again', async () => {
    const marks = await temp(),
      bin = await temp(),
      path = process.env.PATH
    // git for-each-ref (the tags merged) fails while marks/fail exists: the last tag unknown, the range since it is too.
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh\nif [ "$1 $2" = "for-each-ref refs/tags" ] && [ -e ${marks}/fail ]; then echo boom >&2; exit 1; fi\nexec ${Bun.which('git')} "$@"\n`,
    )
    chmodSync(join(bin, 'git'), 0o755)
    writeFileSync(join(marks, 'fail'), '')
    process.env.PATH = `${bin}:${path}`
    try {
      const { shows } = await landed({ test: 'true', recipe: `touch ${marks}/ran && git tag v0.2.0` })
      await polls(8) // several polls
      expect(existsSync(join(marks, 'ran'))).toBe(false)
      rmSync(join(marks, 'fail'))
      await shows('v0.2.0')
    } finally {
      process.env.PATH = path
    }
  }, 30_000)

  test('nothing of the line merged since the last tag (R1): no release', async () => {
    const marks = await temp()
    const { push } = await landed({ test: 'true', recipe: `touch ${marks}/ran` }, true)
    await push("a commit of the human's")
    await polls(8) // several polls
    expect(existsSync(join(marks, 'ran'))).toBe(false)
  }, 30_000)

  // The agent's set-url target: another repository to hostd, a copy of the origin's commits.
  async function elsewhere(src: string) {
    const other = await temp()
    await git(other, ['clone', '-q', '--bare', (await git(src, ['remote', 'get-url', 'origin'])).trim(), '.'])
    await git(src, ['remote', 'set-url', 'origin', other])
    return other
  }

  test('an origin off the approved one: no cut (said as its wait) till the human confirms it', async () => {
    const marks = await temp()
    let other = ''
    const l = await landed({ test: 'true', recipe: `touch ${marks}/ran && git tag v0.2.0` }, false, async (src) => {
      other = await elsewhere(src)
    })
    await until(
      async () => ((await l.list()).events.some((e) => e.text?.includes('origin changed')) ? true : null),
      15_000,
      'the wait said',
    )
    await polls(3) // several polls
    expect(existsSync(join(marks, 'ran'))).toBe(false)
    await l.c.call('settings.approveOrigin', { project: l.p.id, now: other })
    await l.shows('v0.2.0')
  }, 40_000)

  test('a PR merged outside the line on an unapproved origin lands nothing till the human confirms it', async () => {
    const l = await tested('hang', { test: 'true' })
    await l.c.call('project.setTrust', { project: l.p.id, mode: 'trusted' })
    await l.c.call('factory.enqueue', { project: l.p.id, key: 'ENG-1' })
    await l.reach('ENG-1', 'build')
    await commit(l.src, "ENG-1's squash", '--allow-empty')
    await git(l.src, ['push', '-q', 'origin', 'HEAD:refs/heads/main'])
    const sha = (await git(l.src, ['rev-parse', 'HEAD'])).trim()
    const other = await elsewhere(l.src)
    landedIs([
      {
        number: 9,
        mergeCommit: { oid: sha },
        mergedAt: new Date().toISOString(),
        baseRefName: 'main',
        isCrossRepository: false,
      },
    ])
    await polls(5) // several polls
    expect((await l.item('ENG-1')).state).toBe('build')
    await l.c.call('settings.approveOrigin', { project: l.p.id, now: other })
    await l.reach('ENG-1', 'window')
    landedIs(null)
  }, 40_000)
})
