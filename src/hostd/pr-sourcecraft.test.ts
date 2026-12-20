import { afterAll, afterEach, expect, test } from 'bun:test'

import { FORGES, type PrDetail, type Project, type Result } from '../protocol.ts'
import { setEnv } from '../test-hostd.ts'
import { git } from './git.ts'
import { cleanup, client, mainRepo, realTemp, start } from './hostd-harness.ts'

afterEach(cleanup)

// SourceCraft's API, as its Swagger has it: answers by "<METHOD> <path>" (refused: { refused: <status>, message });
// each request kept, its token header too.
const calls: { m: string; path: string; body?: unknown; auth: string | null }[] = []
let answers: Record<string, unknown> = {}
const api = Bun.serve({
  port: 0,
  async fetch(req) {
    const u = new URL(req.url),
      path = u.pathname + u.search,
      text = await req.text()
    calls.push({ m: req.method, path, ...(text && { body: JSON.parse(text) }), auth: req.headers.get('authorization') })
    const a = answers[`${req.method} ${path}`] ?? answers[`${req.method} ${u.pathname}`]
    if (a === undefined) return Response.json({ message: `no ${path}` }, { status: 404 })
    const no = a as { refused?: number; message?: string }
    return no.refused ? Response.json({ message: no.message }, { status: no.refused }) : Response.json(a)
  },
})
const keys = ['SOURCECRAFT_TOKEN', 'SOURCECRAFT_API'],
  was = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
afterAll(() => (api.stop(true), keys.forEach((k) => setEnv(k, was[k]))))

const P = '/repos/org/repo/pulls'
const pull = (slug: string, o: object = {}) => ({
  slug,
  title: `PR ${slug}`,
  author: { slug: 'ann' },
  status: 'open',
  source_branch: `feat-${slug}`,
  target_branch: 'main',
  source: { ref: `feat-${slug}`, sha: 'a'.repeat(40) },
  updated_at: '2026-12-09T00:00:00Z',
  ...o,
})

test('a SourceCraft project: its PRs listed and viewed over REST with the token, a thread resolved, a merge; no log, no rerun', async () => {
  answers = {
    'GET /repos/org/repo': { default_branch: 'main', web_url: 'https://sourcecraft.dev/org/repo' },
    [`GET ${P}?filter=${encodeURIComponent('status=open or status=draft or status=merging')}&page_size=100`]: {
      pull_requests: [
        pull('7', { status: 'draft' }),
        // merging, from a fork: its source repository is not the target's
        pull('8', { status: 'merging', source: { label: 'fork/repo:feat-8' }, target: { label: 'org/repo:main' } }),
      ],
    },
    [`GET ${P}?filter=${encodeURIComponent('status=merged')}&sort_by=-updated_at&page_size=20`]: {
      pull_requests: [pull('5', { status: 'merged', merge_info: { merge_commit_hash: 'b'.repeat(40) } })],
    },
    [`GET ${P}/7`]: pull('7', { description: 'body', created_at: '2026-12-08T00:00:00Z' }),
    [`GET ${P}/7/comments?page_size=100`]: {
      pull_request_comments: [
        { id: 'c1', body: 'looks fine', author: { slug: 'bob' } },
        {
          id: 'c2',
          body: 'rename it',
          author: { slug: 'bob' },
          resolution_state: 'no_resolution_needed',
          anchor: { path: 'a.ts', position: { to: 3 }, hunk: { patch: '@@ -1 +1 @@' } },
        },
        { id: 'c3', body: 'done', parent_id: 'c2', author: { slug: 'ann' } },
        // on the whole PR, to be resolved: a thread too
        { id: 'c4', body: 'split it', author: { slug: 'bob' }, resolution_state: 'awaiting_resolution' },
      ],
    },
    [`GET ${P}/7/reviewers?page_size=100`]: { reviewers: [{ user: { slug: 'bob' }, review_decision: 'block' }] },
    [`GET ${P}/7/files?page_size=100`]: { files: [{ filename: 'a.ts', additions: '2', deletions: '1' }] },
    [`GET ${P}/7/merge-checks`]: {
      ci_workflows: [
        { status: 'failed', workflow_slug: 'test' },
        { status: 'processing', workflow_slug: 'lint' },
      ],
      conflicts: { status: 'success' },
    },
    'GET /user': { username: 'me' },
    'GET /pull_comments/id:c2': { id: 'c2', resolution_state: 'no_resolution_needed' },
    'PATCH /pull_comments/id:c2': { id: 'c2' },
    [`PATCH ${P}/7`]: pull('7', { target_branch: 'next' }),
    [`POST ${P}/7/merge`]: { operation_id: 'op1', status: 'scheduled' },
    'GET /operations/merge/id:op1': { operation_id: 'op1', status: 'success' },
    [`POST ${P}/7/comments`]: { refused: 403, message: 'bearer sc-token is not allowed here' }, // it echoes the token
  }
  process.env.SOURCECRAFT_TOKEN = 'sc-token'
  process.env.SOURCECRAFT_API = api.url.origin
  const src = await mainRepo()
  await git(src, ['remote', 'add', 'origin', 'git@git.sourcecraft.dev:org/repo.git'])
  const { call } = await client((await start(await realTemp())).path)
  const p = await call<Project>('project.add', { path: src })
  expect(p.forge).toEqual({ kind: 'sourcecraft', caps: [...FORGES.sourcecraft.caps], supported: true })

  const l = await call<Result<'pr.list'>>('pr.list', { project: p.id })
  expect(l.error).toBeUndefined()
  expect(l.prs.map((x) => [x.number, x.state, x.draft, x.crossRepo, x.url, x.forge])).toEqual([
    [7, 'open', true, false, 'https://sourcecraft.dev/org/repo/pulls/7', 'sourcecraft'],
    [8, 'open', false, true, 'https://sourcecraft.dev/org/repo/pulls/8', 'sourcecraft'], // merging: still open
    [5, 'merged', false, false, 'https://sourcecraft.dev/org/repo/pulls/5', 'sourcecraft'],
  ])
  expect(calls.every((c) => c.auth === 'Bearer sc-token')).toBe(true)

  const v = await call<PrDetail>('pr.view', { project: p.id, number: 7 })
  expect(v.error).toBeUndefined()
  expect([v.body, v.viewer, v.reviewers, v.notes.map((x) => x.id)]).toEqual([
    'body',
    'me',
    [{ login: 'bob', state: 'changes' }],
    ['c1'],
  ])
  expect(v.threads.map((x) => [x.id, x.path, x.line, x.resolved, x.comments.map((c) => c.id)])).toEqual([
    ['7:c2', 'a.ts', 3, false, ['c2', 'c3']],
    ['7:c4', '', undefined, false, ['c4']],
  ])
  expect(v.checks.map((c) => [c.name, c.state, !!c.actions])).toEqual([
    ['test', 'fail', false],
    ['lint', 'pending', false],
  ])
  expect(v.files).toEqual([{ path: 'a.ts', added: 2, removed: 1 }])

  // a thread that needs no resolution goes through awaiting it, then resolved
  calls.length = 0
  await call('pr.resolve', { project: p.id, number: 7, thread: '7:c2', resolved: true })
  expect(calls.filter((c) => c.m === 'PATCH').map((c) => c.body)).toEqual([
    { resolution_state: 'awaiting_resolution' },
    { resolution_state: 'resolved' },
  ])
  await call('pr.edit', { project: p.id, number: 7, base: 'next' })
  expect(calls.find((c) => c.m === 'PATCH' && c.path === `${P}/7`)?.body).toEqual({ target_branch: 'next' })
  await call('pr.merge', { project: p.id, number: 7 })
  expect(calls.slice(-2)).toMatchObject([
    { m: 'POST', path: `${P}/7/merge`, body: { squash: true } },
    { m: 'GET', path: '/operations/merge/id:op1' }, // followed to its end
  ])
  // a refusal that echoes the token says it masked
  await expect(call('pr.comment', { project: p.id, number: 7, body: 'hi' })).rejects.toThrow(
    `SourceCraft POST ${P}/7/comments: bearer *** is not allowed here`,
  )
  // no cap: refused before any request
  const n = calls.length
  await expect(call('pr.rerun', { project: p.id, number: 7 })).rejects.toMatchObject({ kind: 'forge' })
  expect(calls.length).toBe(n)

  // SourceCraft's refusal is the list's error, its own message in it
  answers = {}
  const off = await call<Result<'pr.list'>>('pr.list', { project: p.id, refresh: true })
  expect(off.error).toContain('SourceCraft GET /repos/org/repo: no /repos/org/repo')
})
