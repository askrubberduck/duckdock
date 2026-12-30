import { afterAll, afterEach, expect, test } from 'bun:test'

import { bitbucketForge } from '../../forges/bitbucket.ts'
import { git } from '../../node/git.ts'
import { FORGES, type PrDetail, type Project, type Result } from '../../protocol.ts'
import { setEnv } from '../../test-hostd.ts'
import { cleanup, client, mainRepo, realTemp, start } from '../hostd-harness.ts'

afterEach(cleanup)

// Bitbucket Cloud's REST API 2.0, as its OpenAPI has it: answers by "<METHOD> <path>" (refused: { refused: <status>,
// message }); each request kept, its auth header too.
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
    if (a === undefined) return Response.json({ type: 'error', error: { message: `no ${path}` } }, { status: 404 })
    if (a instanceof URL) return Response.redirect(a.href, 307)
    const no = a as { refused?: number; message?: string }
    return no.refused
      ? Response.json({ type: 'error', error: { message: no.message } }, { status: no.refused })
      : Response.json(a)
  },
})
const keys = ['BITBUCKET_TOKEN', 'BITBUCKET_EMAIL', 'BITBUCKET_API'],
  was = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
afterAll(() => (api.stop(true), keys.forEach((k) => setEnv(k, was[k]))))

const R = '/repositories/ws/repo'
const P = `${R}/pullrequests`
const end = (branch: string, hash: string, repo = 'ws/repo') => ({
  branch: { name: branch },
  commit: { hash },
  repository: { full_name: repo },
})
const pull = (id: number, o: object = {}) => ({
  id,
  title: `PR ${id}`,
  state: 'OPEN',
  author: { nickname: 'ann' },
  source: end(`feat-${id}`, 'a'.repeat(12)), // a PR's hashes are short
  destination: end('main', 'e'.repeat(12)),
  updated_on: '2026-12-09T00:00:00Z',
  ...o,
})
const MANY = encodeURIComponent('+values.closed_on')
const WEB = 'https://bitbucket.org/ws/repo/pull-requests'

test('a Bitbucket project: its PRs listed and viewed over REST with the token, a thread resolved, a merge at its head; no rerun', async () => {
  const next = (q: string) => `${api.url.origin}${P}/7/comments?${q}`
  answers = {
    [`GET ${P}?state=OPEN&pagelen=50&fields=${MANY}`]: {
      values: [
        pull(7, { draft: true }), // a list has no participants
        pull(8, { source: end('feat-8', 'b'.repeat(12), 'fork/repo') }), // from a fork
      ],
    },
    [`GET ${P}?state=MERGED&sort=-updated_on&pagelen=20&fields=${MANY}`]: {
      values: [pull(5, { state: 'MERGED', closed_on: '2026-12-09T01:00:00Z', merge_commit: { hash: 'c'.repeat(12) } })],
    },
    [`GET ${P}/7`]: pull(7, {
      summary: { raw: 'body' },
      participants: [
        { user: { nickname: 'bob' }, role: 'REVIEWER', state: 'changes_requested' },
        { user: { nickname: 'cy' }, role: 'REVIEWER', state: null },
        { user: { nickname: 'dee' }, role: 'PARTICIPANT', state: null },
      ],
    }),
    [`GET ${R}/commit/${'a'.repeat(12)}`]: { hash: 'a'.repeat(40) },
    // two pages: the next one by its absolute URL
    [`GET ${P}/7/comments?pagelen=100`]: {
      values: [
        { id: 1, content: { raw: 'looks fine' }, user: { nickname: 'bob' }, created_on: '2026-12-09T01:00:00Z' },
        { id: 2, content: { raw: 'rename it' }, user: { nickname: 'bob' }, inline: { path: 'a.ts', to: 3 } },
      ],
      next: next('page=2'),
    },
    [`GET ${P}/7/comments?page=2`]: {
      values: [
        { id: 3, content: { raw: 'done' }, user: { nickname: 'ann' }, parent: { id: 2 } },
        // a deleted root: its live reply still shows, in its thread
        { id: 6, deleted: true, user: { nickname: 'bob' }, inline: { path: 'b.ts', to: 1 } },
        { id: 7, content: { raw: 'still here' }, user: { nickname: 'ann' }, parent: { id: 6 } },
        // a reply to a general comment: a note too
        {
          id: 5,
          content: { raw: 'agreed' },
          user: { nickname: 'ann' },
          parent: { id: 1 },
          created_on: '2026-12-09T02:00:00Z',
        },
        { id: 4, content: { raw: 'draft' }, user: { nickname: 'ann' }, pending: true }, // not posted
      ],
    },
    [`GET ${P}/7/diffstat?pagelen=100`]: {
      values: [{ new: { path: 'a.ts' }, old: { path: 'a.ts' }, lines_added: 2, lines_removed: 1 }],
    },
    [`GET ${P}/7/commits?pagelen=100`]: {
      values: [{ hash: 'a'.repeat(40), message: 'one\n\nbody', author: { raw: 'Ann <a@x>' } }],
    },
    [`GET ${R}/commit/${'a'.repeat(40)}/statuses?refname=feat-7&pagelen=100`]: {
      values: [
        { key: 'p1', name: 'Pipeline #4', state: 'FAILED', url: 'https://bitbucket.org/ws/repo/pipelines/results/4' },
        { key: 'ci', state: 'INPROGRESS' },
      ],
    },
    'GET /user': { refused: 403, message: 'no account scope' }, // an access token: no viewer, the view stands
    [`POST ${P}/7/comments/2/resolve`]: { type: 'comment_resolution' },
    [`POST ${P}/7/merge`]: pull(7, { state: 'MERGED' }),
    [`POST ${P}/7/comments`]: { refused: 403, message: 'token secret-tok may not post' }, // it echoes the token
  }
  process.env.BITBUCKET_TOKEN = 'secret-tok'
  process.env.BITBUCKET_API = api.url.origin
  setEnv('BITBUCKET_EMAIL', undefined)
  const src = await mainRepo()
  await git(src, ['remote', 'add', 'origin', 'git@bitbucket.org:ws/repo.git'])
  const { call } = await client((await start(await realTemp())).path)
  const p = await call<Project>('project.add', { path: src })
  expect(p.forge).toEqual({ kind: 'bitbucket', caps: [...FORGES.bitbucket.caps] })

  const l = await call<Result<'pr.list'>>('pr.list', { project: p.id })
  expect(l.error).toBeUndefined()
  expect(l.prs.map((x) => [x.number, x.state, x.draft, x.crossRepo, x.review, x.url, x.mergedAt])).toEqual([
    [7, 'open', true, false, null, `${WEB}/7`, undefined],
    [8, 'open', false, true, null, `${WEB}/8`, undefined],
    [5, 'merged', false, false, null, `${WEB}/5`, '2026-12-09T01:00:00Z'],
  ])
  expect(calls.every((c) => c.auth === 'Bearer secret-tok')).toBe(true) // an access token alone

  const v = await call<PrDetail>('pr.view', { project: p.id, number: 7 })
  expect(v.error).toBeUndefined()
  expect([v.body, v.viewer, v.reviewers, v.notes.map((x) => x.id)]).toEqual([
    'body',
    '',
    [
      { login: 'bob', state: 'changes' },
      { login: 'cy', state: 'requested' },
    ],
    ['7:5', '7:1'],
  ])
  expect(v.threads.map((x) => [x.id, x.path, x.line, x.resolved, x.comments.map((c) => c.id)])).toEqual([
    ['7:2', 'a.ts', 3, false, ['7:2', '7:3']],
    ['7:6', 'b.ts', 1, false, ['7:7']],
  ])
  expect(v.checks.map((c) => [c.name, c.state, c.url])).toEqual([
    ['Pipeline #4', 'fail', 'https://bitbucket.org/ws/repo/pipelines/results/4'],
    ['ci', 'pending', undefined],
  ])
  expect([v.files, v.commits.map((c) => c.headline)]).toEqual([[{ path: 'a.ts', added: 2, removed: 1 }], ['one']])

  calls.length = 0
  await call('pr.resolve', { project: p.id, number: 7, thread: '7:2', resolved: true })
  expect(calls.map((c) => [c.m, c.path])).toEqual([['POST', `${P}/7/comments/2/resolve`]])
  await call('pr.merge', { project: p.id, number: 7 })
  expect(calls.at(-1)).toMatchObject({ m: 'POST', path: `${P}/7/merge`, body: { merge_strategy: 'squash' } })

  // an API token goes with its account's email, as Basic
  process.env.BITBUCKET_EMAIL = 'me@x.io'
  await expect(call('pr.comment', { project: p.id, number: 7, body: 'hi' })).rejects.toThrow(
    `Bitbucket POST ${P}/7/comments: token *** may not post`, // the token masked
  )
  expect(calls.at(-1)?.auth).toBe(`Basic ${Buffer.from('me@x.io:secret-tok').toString('base64')}`)
  // a pipeline's log is its last failed step's, read where Bitbucket keeps it, without the token
  const L = `${R}/pipelines/4/steps`,
    step = (uuid: string, name: string) => ({ uuid, started_on: '2026-12-09T00:00:00Z', state: { result: { name } } })
  const auths: (string | null)[] = []
  const store = Bun.serve({
    port: 0,
    fetch: (req) => (auths.push(req.headers.get('authorization')), new Response('+ bun test\n\nboom\n')),
  })
  try {
    Object.assign(answers, {
      [`GET ${L}?pagelen=100`]: { values: [step('{a}', 'SUCCESSFUL'), step('{b}', 'FAILED'), { uuid: '{c}' }] },
      [`GET ${L}/%7Bb%7D/log`]: store.url,
    })
    const url = v.checks[0]!.url!
    expect(await call<Result<'pr.checkLog'>>('pr.checkLog', { project: p.id, number: 7, url })).toEqual({
      tail: '+ bun test\nboom',
    })
    expect(auths).toEqual([null])
  } finally {
    void store.stop(true)
  }
  // no cap: refused before any request
  const n = calls.length
  await expect(call('pr.rerun', { project: p.id, number: 7 })).rejects.toMatchObject({ kind: 'forge' })
  expect(calls.length).toBe(n)
})

test("a branch with a quote in its name: its merged PRs by the name's longest part, compared here", async () => {
  const head = 'fix/"a"-thing'
  const q = encodeURIComponent('source.branch.name~"-thing"')
  answers = {
    [`GET ${P}?state=MERGED&q=${q}&pagelen=50&fields=${MANY}`]: {
      values: [
        pull(5, { state: 'MERGED', source: end(head, 'a'.repeat(40)), merge_commit: { hash: 'c'.repeat(40) } }),
        pull(6, { state: 'MERGED', source: end('other-thing', 'b'.repeat(40)) }),
      ],
    },
  }
  const env = { BITBUCKET_TOKEN: 't', BITBUCKET_API: api.url.origin }
  const l = await bitbucketForge.landed({ cwd: '/', env, repo: 'bitbucket.org/ws/repo', onOrigin: true }, head)
  expect(l.map((x) => [x.number, x.mergeSha])).toEqual([[5, 'c'.repeat(40)]])
})
