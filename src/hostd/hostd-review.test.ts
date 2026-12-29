// Review in the chat (review.ts): a reviewer chat of the other family on HEAD, its factory_verdict as the reviewed
// chat's card, rounds stacked, findings fixed by commit or dismissed. Scripted agents (the reviewer held) and a fake gh.
import { afterEach, expect, test } from 'bun:test'

import { git } from '../node/git.ts'
import type { Review, Session, SessionEvent, Workspace } from '../protocol.ts'
import {
  agent,
  cleanup,
  client,
  fakeGh,
  moveRig,
  start,
  temp,
  until,
  waitStatus,
  type Reviewer,
  ids,
} from './hostd-harness.ts'

afterEach(cleanup)
const { ghCalls, ghReset } = fakeGh()

async function rig() {
  const a = agent('commit')
  const s = await start(await temp(), a.factory)
  const c = await client(s.path)
  const { src } = await moveRig()
  const p = await c.call('project.add', { path: src })
  const w = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
  const chat = await c.call<Session>('session.create', {
    workspace: w.id,
    agent: 'claude',
    permission: 'bypass',
    prompt: 'fix the login\n\n## Acceptance criteria\n- the login works',
  })
  await waitStatus(c, chat.id, 'idle')
  const card = async () =>
    (await c.call<SessionEvent[]>('session.events', { session: chat.id, since: 0 })).findLast(
      (e) => e.type === 'review',
    ) as Extract<SessionEvent, { type: 'review' }> | undefined
  return { a, c, w, chat, card }
}
const reviewer = (revs: Reviewer[], n: number) =>
  until(() => (revs[n]?.sends.length ? revs[n]! : null), 10_000, "the reviewer's prompt")
const pass = (prompt: string, fail: string[] = []) =>
  ids(prompt).map((id) => ({ id, pass: !fail.includes(id), evidence: `read ${id}` }))

test('a review: the other family, read-only, on HEAD; its verdict a card in the chat, on the workspace and the PR; a second round stacks with what changed', async () => {
  ghReset()
  const { a, c, w, chat, card } = await rig()
  const r1 = await c.call<Session>('workspace.review', { id: w.id })
  expect([r1.agent, r1.reviewOf, r1.permission]).toEqual(['codex', chat.id, 'bypass'])
  const i1 = await reviewer(a.revs, 0)
  const head = (await git(i1.cwd, ['rev-parse', 'HEAD'])).trim()
  expect(i1.sends[0]).toContain(`at commit ${head}`)
  expect(i1.sends[0]).toContain('fix the login')
  expect(ids(i1.sends[0]!)).toEqual(['c1', 'c2', 'c3'])
  expect((await card())!.review.rounds[0]!.pass).toBeNull()
  await expect(c.call('workspace.review', { id: w.id })).rejects.toThrow('review r1 of this chat is running')
  await expect(c.call('factory.verdict', { token: a.tokens[0], criteria: pass(i1.sends[0]!) })).rejects.toThrow(
    'reviews no item now',
  ) // the reviewed chat's own token
  await expect(
    c.call('factory.verdict', {
      token: i1.token,
      criteria: pass(i1.sends[0]!),
      findings: [{ file: '../x', line: 1, text: 'no' }],
    }),
  ).rejects.toThrow('each finding is')
  await c.call('factory.verdict', {
    token: i1.token,
    criteria: pass(i1.sends[0]!, ['c1']),
    findings: [
      { file: 'f2.txt', line: 1, text: 'wrong' },
      { file: 'README.md', line: 1, text: 'typo' },
    ],
  })
  await expect(c.call('factory.verdict', { token: i1.token, criteria: pass(i1.sends[0]!) })).rejects.toThrow(
    'reviews no round now',
  ) // once
  const marked = (await c.call<Session[]>('session.list')).find((s) => s.id === r1.id)!
  expect([r1.check, marked.check]).toEqual([
    { round: 1, pass: null },
    { round: 1, pass: false },
  ])
  let v = (await card())!.review
  expect([
    v.rounds.length,
    v.rounds[0]!.pass,
    v.rounds[0]!.sha,
    v.rounds[0]!.findings.map((f) => `${f.id} ${f.file}:${f.line} ${f.state}`),
  ]).toEqual([1, false, head, ['r1f1 f2.txt:1 open', 'r1f2 README.md:1 open']])
  expect((await c.call<Workspace[]>('workspace.list')).find((x) => x.id === w.id)!.review).toEqual({
    session: chat.id,
    round: 1,
    pass: false,
  })
  await until(
    () => (ghCalls().some((l) => l.startsWith('pr comment duckdock/')) ? true : null),
    10_000,
    'the PR comment',
  )
  expect(ghCalls().find((l) => l.startsWith('pr comment'))).toContain('duckdock review r1 at')
  await until(async () => ((await card())!.review.rounds[0]!.posted ? true : null), 10_000, 'posted')

  const d = await c.call<Review>('workspace.review_dismiss', {
    session: chat.id,
    finding: 'r1f2',
    reason: 'upstream text',
  })
  expect(d.rounds[0]!.findings[1]).toMatchObject({ state: 'dismissed', reason: 'upstream text' })
  await expect(c.call('workspace.review_dismiss', { session: chat.id, finding: 'r1f1', reason: ' ' })).rejects.toThrow(
    'needs a reason',
  )

  await c.call('session.send', { session: chat.id, text: 'fix f2' }) // commits f2.txt
  await until(
    async () => ((await git(i1.cwd, ['rev-parse', 'HEAD'])).trim() !== head ? true : null),
    10_000,
    'a new commit',
  )
  await waitStatus(c, chat.id, 'idle')
  i1.emits.at(-1)!({ type: 'turn_complete' })
  await waitStatus(c, r1.id, 'idle')
  await c.call('workspace.review', { id: w.id, session: chat.id })
  const i2 = await reviewer(a.revs, 1)
  expect(i2.sends[0]).toContain('f2.txt:1 wrong') // r1f1: f2.txt touched, a candidate fix; r1f2 dismissed
  expect(i2.sends[0]).not.toContain('README.md:1 typo')
  v = (await card())!.review
  expect(v.rounds.map((r) => r.round)).toEqual([1, 2])
  expect(v.rounds[1]!.since).toBe('1 commit(s), 1 file(s)')
  const fix = (await git(i1.cwd, ['rev-parse', 'HEAD'])).trim()
  expect(v.rounds[0]!.findings[0]).toMatchObject({ state: 'open', sha: fix })
  await c.call('factory.verdict', { token: i2.token, criteria: pass(i2.sends[0]!) }) // not given again: fixed by that commit
  v = (await card())!.review
  expect([v.rounds[1]!.pass, v.rounds[0]!.findings[0]]).toMatchObject([true, { state: 'fixed', sha: fix }])
})

test("a reviewer's turn without a verdict is reminded once, then its round has none; a dirty tree is not reviewed", async () => {
  const { a, c, w, card } = await rig()
  const r = await c.call<Session>('workspace.review', { id: w.id })
  const i = await reviewer(a.revs, 0)
  i.emits.at(-1)!({ type: 'turn_complete' })
  await until(() => (i.sends.length === 2 ? true : null), 10_000, 'the reminder')
  expect(i.sends[1]).toContain('no verdict yet')
  // the brief and the reminder: the review's, shown without their prefix (DD-167)
  const said = (await c.call<SessionEvent[]>('session.events', { session: r.id, since: 0 })).flatMap((e) =>
    e.type === 'user' ? [e.origin] : [],
  )
  expect(said).toEqual([
    { kind: 'review', body: i.sends[0]!.slice('duckdock review: '.length) },
    { kind: 'review', remind: true, body: i.sends[1]!.slice('duckdock review: '.length) },
  ])
  i.emits.at(-1)!({ type: 'turn_complete' })
  await until(
    async () => ((await card())!.review.rounds[0]!.error === 'the reviewer gave no verdict' ? true : null),
    10_000,
    'no verdict',
  )
  await Bun.write(`${i.cwd}/dirty.txt`, 'x')
  await expect(c.call('workspace.review', { id: w.id })).rejects.toThrow('uncommitted change')
})

test('a finding given again stays open; HEAD moved during the review voids its verdict; a second start at once is refused; the reviewer is the other family whatever the reviewer setting', async () => {
  const { a, c, w, chat, card } = await rig()
  await c.call('settings.setLocal', {
    project: chat.workspace.projectId,
    patch: { tasks: { review: { models: [{ agent: 'claude' }, { agent: 'codex', model: 'gpt-r' }] } } },
  }) // claude reviewing claude: not taken, the row's next is
  const [r1, again] = await Promise.allSettled([
    c.call<Session>('workspace.review', { id: w.id }),
    c.call('workspace.review', { id: w.id }),
  ])
  expect(r1.status === 'fulfilled' && r1.value.agent).toBe('codex')
  expect(r1.status === 'fulfilled' && r1.value.model).toBe('gpt-r')
  expect(again.status === 'rejected' && String(again.reason)).toContain('is starting')
  const i1 = await reviewer(a.revs, 0)
  await c.call('factory.verdict', {
    token: i1.token,
    criteria: pass(i1.sends[0]!),
    findings: [{ file: 'f2.txt', line: 1, text: 'wrong' }],
  })
  i1.emits.at(-1)!({ type: 'turn_complete' })
  await c.call('session.send', { session: chat.id, text: 'more' }) // commits f2.txt
  await waitStatus(c, chat.id, 'idle')
  await waitStatus(c, (r1 as PromiseFulfilledResult<Session>).value.id, 'idle')
  const r2 = await c.call<Session>('workspace.review', { id: w.id })
  const i2 = await reviewer(a.revs, 1)
  await c.call('factory.verdict', {
    token: i2.token,
    criteria: pass(i2.sends[0]!),
    findings: [{ file: 'f2.txt', line: 2, text: 'still wrong' }],
  })
  expect((await card())!.review.rounds[0]!.findings[0]).toMatchObject({ state: 'open' })
  expect((await card())!.review.rounds[0]!.findings[0]!.sha).toBeUndefined()
  i2.emits.at(-1)!({ type: 'turn_complete' })
  await waitStatus(c, r2.id, 'idle')
  await c.call('workspace.review', { id: w.id })
  const i3 = await reviewer(a.revs, 2)
  await c.call('session.send', { session: chat.id, text: 'even more' })
  await waitStatus(c, chat.id, 'idle')
  await expect(c.call('factory.verdict', { token: i3.token, criteria: pass(i3.sends[0]!) })).rejects.toThrow(
    'worktree moved',
  )
  expect((await card())!.review.rounds[2]!.error).toContain('the worktree moved during the review')
})

test("an older review's dismissal leaves the workspace showing the newer review of another chat", async () => {
  const { a, c, w, chat } = await rig()
  await c.call('workspace.review', { id: w.id, session: chat.id })
  const i1 = await reviewer(a.revs, 0)
  await c.call('factory.verdict', {
    token: i1.token,
    criteria: pass(i1.sends[0]!),
    findings: [{ file: 'f1.txt', line: 1, text: 'x' }],
  })
  const other = await c.call<Session>('session.create', { workspace: w.id, agent: 'codex', permission: 'bypass' })
  await c.call('session.send', { session: other.id, text: 'more' })
  await waitStatus(c, other.id, 'idle')
  const r2 = await c.call<Session>('workspace.review', { id: w.id, session: other.id })
  expect(r2.agent).toBe('claude')
  const ws = async () => (await c.call<Workspace[]>('workspace.list')).find((x) => x.id === w.id)!.review
  expect(await ws()).toEqual({ session: other.id, round: 1, pass: null })
  await c.call('workspace.review_dismiss', { session: chat.id, finding: 'r1f1', reason: 'fine' })
  expect(await ws()).toEqual({ session: other.id, round: 1, pass: null })
})

test("a reviewer's ticket writes are refused, even in a trusted project", async () => {
  const { a, c, w } = await rig()
  await c.call('workspace.review', { id: w.id })
  const i = await reviewer(a.revs, 0)
  await expect(
    c.call('tracker.call', { token: i.token, op: 'move', args: { key: 'DD-1', state: 'done' } }),
  ).rejects.toThrow('reviewer chat')
})
