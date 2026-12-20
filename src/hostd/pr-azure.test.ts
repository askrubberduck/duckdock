import { afterAll, afterEach, expect, test } from 'bun:test'

import { FORGES, type PrDetail, type Project, type Result } from '../protocol.ts'
import { setEnv } from '../test-hostd.ts'
import { git } from './git.ts'
import { cleanup, client, mainRepo, realTemp, start } from './hostd-harness.ts'

afterEach(cleanup)

// Azure DevOps' REST API (7.1): answers by "<METHOD> <path>" (refused: { refused: <status>, message }); each request
// kept, its auth header too.
const calls: { m: string; path: string; v: string; body?: unknown; auth: string | null }[] = []
let answers: Record<string, unknown> = {}
const api = Bun.serve({
  port: 0,
  async fetch(req) {
    const u = new URL(req.url),
      v = u.searchParams.get('api-version') ?? '',
      path = u.pathname + u.search.replace(/[?&]api-version=[^&]+$/, ''),
      text = await req.text()
    calls.push({
      m: req.method,
      path,
      v,
      ...(text && { body: JSON.parse(text) }),
      auth: req.headers.get('authorization'),
    })
    const a = answers[`${req.method} ${path}`] ?? answers[`${req.method} ${u.pathname}`]
    if (a === undefined) return Response.json({ message: `no ${path}` }, { status: 404 })
    const { refused, message, token } = a as { refused?: number; message?: string; token?: string }
    return refused
      ? Response.json({ message }, { status: refused })
      : Response.json(a, { headers: token ? { 'x-ms-continuationtoken': token } : {} })
  },
})
const keys = ['AZURE_DEVOPS_EXT_PAT', 'AZURE_DEVOPS_API'],
  was = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
afterAll(() => (api.stop(true), keys.forEach((k) => setEnv(k, was[k]))))

const R = '/org/my%20proj/_apis/git/repositories/repo'
const P = `${R}/pullrequests`
const pull = (id: number, o: object = {}) => ({
  pullRequestId: id,
  title: `PR ${id}`,
  createdBy: { uniqueName: 'ann@x.io' },
  status: 'active',
  sourceRefName: `refs/heads/feat-${id}`,
  targetRefName: 'refs/heads/main',
  creationDate: '2026-12-08T00:00:00Z',
  lastMergeSourceCommit: { commitId: 'a'.repeat(40) },
  lastMergeCommit: { commitId: 'c'.repeat(40) }, // the trial merge while open
  repository: { project: { id: 'pid' } },
  ...o,
})
const WEB = 'https://dev.azure.com/org/my%20proj/_git/repo/pullrequest'

test('an Azure DevOps project: its PRs listed and viewed over REST with the PAT, a thread resolved, a merge at its head', async () => {
  answers = {
    [`GET ${P}?searchCriteria.status=active&$top=100&$skip=0`]: {
      value: [
        pull(7, { isDraft: true, reviewers: [{ uniqueName: 'bob@x.io', vote: -10 }], mergeStatus: 'conflicts' }),
        pull(8, { forkSource: { repository: {} }, reviewers: [{ uniqueName: 'bob@x.io', vote: 10 }] }),
        pull(9, { mergeStatus: 'succeeded' }), // no conflict, but a policy still runs
      ],
    },
    [`GET ${P}?searchCriteria.status=completed&$top=20`]: {
      value: [
        pull(5, {
          status: 'completed',
          closedDate: '2026-12-09T00:00:00Z',
          lastMergeCommit: { commitId: 'b'.repeat(40) },
        }),
      ],
    },
    [`GET ${P}/7`]: pull(7, { description: 'body', reviewers: [{ uniqueName: 'bob@x.io', vote: -10 }] }),
    [`GET ${P}/7/threads`]: {
      value: [
        { id: 1, status: 'active', comments: [{ id: 1, content: 'looks fine', author: { uniqueName: 'bob@x.io' } }] },
        {
          id: 2,
          status: 'active',
          threadContext: { filePath: '/a.ts', rightFileStart: { line: 3 } },
          comments: [
            { id: 1, content: 'rename it', author: { uniqueName: 'bob@x.io' } },
            { id: 2, content: 'done', author: { uniqueName: 'ann@x.io' } },
          ],
        },
        { id: 3, comments: [{ id: 1, content: 'Ann voted', commentType: 'system' }] },
      ],
    },
    [`GET ${P}/7/iterations`]: { value: [{ id: 1 }, { id: 2 }] },
    // two pages
    [`GET ${P}/7/iterations/2/changes?$top=2000&$skip=0`]: {
      changeEntries: [{ item: { path: '/a.ts' } }],
      nextSkip: 1,
    },
    [`GET ${P}/7/iterations/2/changes?$top=2000&$skip=1`]: { changeEntries: [{ item: { path: '/b.ts' } }] },
    [`GET ${P}/7/commits?$top=1000`]: {
      value: [
        { commitId: 'a'.repeat(40), comment: 'second\n\nbody', author: { name: 'Ann', date: '2026-12-08T02:00:00Z' } },
      ],
      token: 'p 2', // the next page's, in a header
    },
    [`GET ${P}/7/commits?$top=1000&continuationToken=p%202`]: {
      value: [{ commitId: 'd'.repeat(40), comment: 'first', author: { name: 'Ann', date: '2026-12-08T01:00:00Z' } }],
    },
    [`GET ${P}/7/statuses`]: {
      value: [
        { state: 'pending', context: { genre: 'ci', name: 'lint' }, creationDate: '2026-12-08T01:00:00Z' },
        // another context of the same shown name: not the lint one
        { state: 'succeeded', context: { name: 'ci/lint' }, creationDate: '2026-12-08T04:00:00Z' },
        {
          state: 'failed',
          iterationId: 2,
          context: { genre: 'ci', name: 'lint' },
          creationDate: '2026-12-08T02:00:00Z',
        },
        // build ran on iteration 1 only: its result for iteration 2 is still to come
        {
          state: 'succeeded',
          iterationId: 1,
          context: { genre: 'ci', name: 'build' },
          creationDate: '2026-12-08T01:00:00Z',
        },
        // a later pass of the earlier iteration: its head is gone
        {
          state: 'succeeded',
          iterationId: 1,
          context: { genre: 'ci', name: 'lint' },
          creationDate: '2026-12-08T03:00:00Z',
        },
      ],
    },
    'GET /org/my%20proj/_apis/policy/evaluations': {
      value: [
        {
          status: 'running',
          configuration: { type: { displayName: 'Build' }, settings: { displayName: 'test' } },
          context: { buildId: 42 },
        },
        // optional: it never holds the merge
        { status: 'rejected', configuration: { isBlocking: false, type: { displayName: 'Comments' } } },
      ],
    },
    'GET /org/_apis/connectionData': { authenticatedUser: { properties: { Account: { $value: 'me@x.io' } } } },
    [`PATCH ${P}/7/threads/2`]: { id: 2 },
    [`PATCH ${P}/7`]: pull(7, { status: 'completed' }),
    [`POST ${P}/7/threads`]: {
      refused: 403,
      message: `the PAT secret-pat (${Buffer.from(':secret-pat').toString('base64')}) may not post`,
    }, // it echoes it
  }
  process.env.AZURE_DEVOPS_EXT_PAT = 'secret-pat'
  process.env.AZURE_DEVOPS_API = api.url.origin
  const src = await mainRepo()
  await git(src, ['remote', 'add', 'origin', 'https://org@dev.azure.com/org/my%20proj/_git/repo'])
  const { call } = await client((await start(await realTemp())).path)
  const p = await call<Project>('project.add', { path: src })
  expect(p.forge).toEqual({ kind: 'azure', caps: [...FORGES.azure.caps], supported: true })

  const l = await call<Result<'pr.list'>>('pr.list', { project: p.id })
  expect(l.error).toBeUndefined()
  expect(l.prs.map((x) => [x.number, x.state, x.draft, x.crossRepo, x.review, x.mergeable, x.url])).toEqual([
    [7, 'open', true, false, 'changes', 'conflict', `${WEB}/7`],
    [8, 'open', false, true, 'approved', 'unknown', `${WEB}/8`],
    [9, 'open', false, false, null, 'blocked', `${WEB}/9`],
    [5, 'merged', false, false, null, 'unknown', `${WEB}/5`],
  ])
  const basic = `Basic ${Buffer.from(':secret-pat').toString('base64')}`
  expect(calls.every((c) => c.auth === basic)).toBe(true)

  calls.length = 0
  const v = await call<PrDetail>('pr.view', { project: p.id, number: 7 })
  expect(v.error).toBeUndefined()
  expect([v.body, v.viewer, v.reviewers, v.notes.map((x) => x.id)]).toEqual([
    'body',
    'me@x.io',
    [{ login: 'bob@x.io', state: 'changes' }],
    ['7:1:1'],
  ])
  expect(v.threads.map((x) => [x.id, x.path, x.line, x.resolved, x.comments.map((c) => c.id)])).toEqual([
    ['7:2', 'a.ts', 3, false, ['7:2:1', '7:2:2']],
  ])
  expect(v.checks.map((c) => [c.name, c.state, c.url])).toEqual([
    ['ci/lint', 'fail', undefined], // its latest status of the latest iteration
    ['ci/lint', 'pass', undefined],
    ['ci/build', 'pending', undefined],
    ['test', 'pending', 'https://dev.azure.com/org/my%20proj/_build/results?buildId=42'],
    ['Comments', 'skipped', undefined],
  ])
  expect(calls.filter((c) => /policy|connectionData/.test(c.path)).map((c) => c.v)).toEqual([
    '7.1-preview.1',
    '7.1-preview.1',
  ])
  expect([v.commits.map((c) => c.headline), v.files.map((f) => f.path)]).toEqual([
    ['first', 'second'],
    ['a.ts', 'b.ts'],
  ])

  calls.length = 0
  await call('pr.resolve', { project: p.id, number: 7, thread: '7:2', resolved: true })
  expect(calls.map((c) => [c.m, c.body])).toEqual([['PATCH', { status: 'fixed' }]])
  // the head read now pins the merge
  await call('pr.merge', { project: p.id, number: 7 })
  expect(calls.at(-1)).toMatchObject({
    m: 'PATCH',
    path: `${P}/7`,
    body: {
      status: 'completed',
      lastMergeSourceCommit: { commitId: 'a'.repeat(40) },
      completionOptions: { mergeStrategy: 'squash' },
    },
  })
  expect(calls.at(-1)?.body).not.toHaveProperty('completionOptions.bypassPolicy')
  // a refusal that echoes the token says it masked
  await expect(call('pr.comment', { project: p.id, number: 7, body: 'hi' })).rejects.toThrow(
    `Azure DevOps POST ${P}/7/threads: the PAT *** (***) may not post`,
  )
  // a build's log is its last failed task's; run again, the build retries
  const B = '/org/my%20proj/_apis/build/builds/42',
    url = 'https://dev.azure.com/org/my%20proj/_build/results?buildId=42'
  const task = (id: number, result: string, at: string) => ({ type: 'Task', result, finishTime: at, log: { id } })
  Object.assign(answers, {
    [`GET ${B}/timeline`]: {
      records: [
        { type: 'Job', result: 'failed', finishTime: '2026-12-08T05:00:00Z', log: { id: 9 } }, // all its tasks' together
        task(5, 'succeeded', '2026-12-08T04:00:00Z'), // a cleanup after the failure
        task(4, 'failed', '2026-12-08T03:00:00Z'),
      ],
    },
    [`GET ${B}/logs/4`]: { count: 2, value: ['2026-12-08T03:00:00Z \u001b[31mboom\u001b[0m', ''] },
    [`PATCH ${B}?retry=true`]: { id: 42 },
  })
  expect(await call<Result<'pr.checkLog'>>('pr.checkLog', { project: p.id, number: 7, url })).toEqual({
    tail: '2026-12-08T03:00:00Z boom',
  })
  await call('pr.rerun', { project: p.id, number: 7, url })
  expect(calls.at(-1)).toMatchObject({ m: 'PATCH', path: `${B}?retry=true` })
  // another build of the project may be another repository's: never asked for, as one of another organization
  for (const other of [url.replace('=42', '=43'), url.replace('/org/', '/other/')]) {
    const e = await call('pr.checkLog', { project: p.id, number: 7, url: other }).catch((x: Error) => x)
    expect(e).toMatchObject({ message: expect.stringContaining('not a CI job of this PR') })
  }
  expect(calls.some((c) => /builds\/43|\/other\//.test(c.path))).toBe(false)
  // no cap: refused before any request
  const n = calls.length
  await expect(call('pr.updateBranch', { project: p.id, number: 7 })).rejects.toMatchObject({ kind: 'forge' })
  expect(calls.length).toBe(n)
})
