// Release by rule ([factory.release], factory.ts cut): on the candidate (origin's main head) in a worktree of its own,
// each missing fact holds the release with its reason on each included ticket; all met, the recipe runs once and the
// tag it makes goes to the tickets. Scripted agents, a fake gh, a real origin.
import { expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { git } from './git.ts'
import { commit, fakeGh, polls, temp, until, shared } from './hostd-harness.ts'

const { landedIs, prIs } = fakeGh()
const h = shared() // after fakeGh: its gh on PATH before this hostd starts

// The line with release's test as the project's run script "t", after a setup that marks the candidate's worktree.
async function tested(mode: 'commit' | 'hang', release: { test?: string; recipe?: string; signoff?: boolean }) {
  const l = await h.line(mode, { release: { ...release, ...(release.test !== undefined && { test: ['t'] }) } })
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
  await l.reach('ENG-1', 'merged')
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
  await l.reach('ENG-1', 'working')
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
  await l.reach('ENG-1', 'merged')
  const status = () => l.tk.asks.filter((x) => x.op === 'comment').at(-1)?.args.text ?? ''
  await until(() => (status().includes(`Release: ready at ${sha.slice(0, 12)}`) ? true : null), 15_000, 'ready')
}, 30_000)

test("all facts met: the recipe runs once in the candidate's own worktree, and its tag goes to the ticket", async () => {
  const marks = await temp()
  const { shows, item, src, list } = await landed({ test: 'true', recipe: `pwd >> ${marks}/ran && git tag v0.2.0` })
  await shows('v0.2.0')
  expect((await item('ENG-1')).state).toBe('merged')
  await polls(5) // polls past it: never again on the same candidate
  const ran = readFileSync(join(marks, 'ran'), 'utf8').trim().split('\n')
  expect(ran.length).toBe(1)
  expect(ran[0]).not.toBe(src) // its own worktree, gone after
  expect(existsSync(ran[0]!)).toBe(false)
  expect((await list()).log.some((x) => x.reason?.startsWith('released in v0.2.0'))).toBe(true) // by rule, or the tag scan (releaseOf) saw the tag first
}, 30_000)

test('no recipe: ready on the ticket once the facts hold; a failing test (R4) and a dirtying one (R3) hold it', async () => {
  const one = await landed({ test: 'false' })
  await one.shows(`waits for R4 (test failed on ${await one.head()}: t: exit 1)`)
  await h.reset()
  const two = await landed({ test: 'touch dirt' })
  await two.shows(`waits for R3 (the test left the candidate's tree at ${await two.head()} dirty)`)
  await h.reset()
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
  expect((await list()).signoff?.[p.id]?.slice(0, 12)).toBe(at) // the clients' Sign off, on the candidate
  expect((await item('ENG-1')).releaseWhy).toEqual({ code: 'R5', args: { sha: at } })
  await c.call('factory.release_signoff', { project: p.id, sha: '0000000' })
  await polls(3)
  await shows(`waits for R5 (the human's sign-off on ${at})`)
  await expect(c.call('factory.release_signoff', { project: p.id, sha: 'x' })).rejects.toThrow(
    'sha must be 7 to 40 hex digits',
  )
  await c.call('factory.release_signoff', { project: p.id, sha: at })
  expect((await list()).signoff?.[p.id]).toBeUndefined()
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
  expect((await list()).releases[p.id]).toEqual({ next: 'v0.1.1', sha: await sha('HEAD'), tags: [first] })
  await c.call('factory.release_signoff', { project: p.id, sha: await head() })
  await shows('v0.2.0')
  const shipped = { tag: 'v0.2.0', sha: await sha('v0.2.0'), n: 1 } // an annotated tag: its commit
  await until(async () => ((await list()).releases[p.id]?.tags[0]?.n === 1 ? true : null), 15_000, 'v0.2.0 in releases')
  expect((await list()).releases[p.id]).toEqual({ next: 'v0.2.1', sha: null, tags: [shipped, first] })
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
  expect((await c.call('factory.settle', { project: p.id, key: 'ENG-1' })).unsettled).toBeUndefined()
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
  await l.reach('ENG-1', 'working')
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
  expect((await l.item('ENG-1')).state).toBe('working')
  await l.c.call('settings.approveOrigin', { project: l.p.id, now: other })
  await l.reach('ENG-1', 'merged')
  landedIs(null)
}, 40_000)
