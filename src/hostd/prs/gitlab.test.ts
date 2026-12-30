import { afterEach, expect, test } from 'bun:test'
import { chmodSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { git } from '../../node/git.ts'
import { FORGES, type Project, type PrDetail, type Result } from '../../protocol.ts'
import { setEnv } from '../../test-hostd.ts'
import { cleanup, client, mainRepo, realTemp, start } from '../hostd-harness.ts'

afterEach(cleanup)

// glab on PATH runs fixtures/fake-glab.ts with data; its log: each call's argv and what it read.
const keys = ['PATH', 'FAKE_GLAB_DATA', 'FAKE_GLAB_LOG', 'FAKE_GLAB_AUTH'],
  was = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
afterEach(() => keys.forEach((k) => setEnv(k, was[k])))
async function glab(data: object) {
  const bin = await realTemp()
  writeFileSync(
    join(bin, 'glab'),
    `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dir, '../fixtures/fake-glab.ts')}" "$@"\n`,
  )
  chmodSync(join(bin, 'glab'), 0o755)
  process.env.PATH = `${bin}:${was.PATH}`
  process.env.FAKE_GLAB_DATA = join(bin, 'data.json')
  process.env.FAKE_GLAB_LOG = join(bin, 'log')
  writeFileSync(process.env.FAKE_GLAB_DATA, JSON.stringify(data))
  writeFileSync(process.env.FAKE_GLAB_LOG, '')
  return () =>
    readFileSync(process.env.FAKE_GLAB_LOG!, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { argv: string[]; stdin?: string })
}

const P = 'projects/grp%2Fsub%2Fr'
const mr = (iid: number, o: object = {}) => ({
  iid,
  title: `MR ${iid}`,
  web_url: `https://gitlab.com/grp/sub/r/-/merge_requests/${iid}`,
  author: { username: 'ann' },
  state: 'opened',
  source_branch: `feat-${iid}`,
  target_branch: 'main',
  source_project_id: 1,
  target_project_id: 1,
  sha: 'a'.repeat(40),
  detailed_merge_status: 'mergeable',
  updated_at: '2026-12-09T00:00:00Z',
  ...o,
})

test('a GitLab project: its MRs listed and viewed through glab api, a thread resolved, a merge at its head; no branch update', async () => {
  const log = await glab({
    [`GET ${P}/merge_requests?state=opened&per_page=100`]: [
      mr(7, { draft: true, detailed_merge_status: 'need_rebase' }),
      mr(8, { has_conflicts: true, source_project_id: 2 }),
      mr(9, { state: 'locked' }), // GitLab's state while it merges: still open, never closed
    ],
    [`GET ${P}/merge_requests?state=merged&order_by=updated_at&per_page=20`]: [
      mr(5, { state: 'merged', merged_at: '2026-12-01T00:00:00Z' }),
    ],
    [`GET ${P}/merge_requests/7`]: mr(7, {
      description: 'body',
      labels: ['bug'],
      head_pipeline: { id: 90, project_id: 99 },
    }),
    [`GET ${P}/merge_requests/7/discussions?per_page=100&page=1`]: [
      { id: 'd1', individual_note: true, notes: [{ id: 1, body: 'looks fine', author: { username: 'bob' } }] },
      { id: 'd3', notes: [{ id: 3, body: 'and the docs?', resolvable: true, resolved: true }] }, // a general thread
      {
        id: 'd2',
        notes: [
          { id: 2, body: 'rename it', resolvable: true, resolved: false, position: { new_path: 'a.ts', new_line: 3 } },
        ],
      },
    ],
    [`GET ${P}/merge_requests/7/reviewers`]: [{ user: { username: 'bob' }, state: 'requested_changes' }],
    [`GET ${P}/merge_requests/7/commits?per_page=100&page=1`]: [
      { id: 'c2', title: 'two' },
      { id: 'c1', title: 'one' },
    ],
    [`GET ${P}/merge_requests/7/diffs?per_page=30&page=1`]: [{ new_path: 'a.ts', diff: '@@\n+x\n+y\n-z\n' }],
    // the source project's pipeline (a fork's)
    'GET projects/99/pipelines/90/jobs?per_page=100&page=1': [
      { id: 501, name: 'test', status: 'failed', web_url: 'https://gitlab.com/grp/sub/r/-/jobs/501' },
      { id: 502, name: 'lint', status: 'failed', allow_failure: true },
    ],
    'GET user': { username: 'me' },
    [`PUT ${P}/merge_requests/7/discussions/d2`]: {},
    [`PUT ${P}/merge_requests/7/merge`]: {},
  })
  const src = await mainRepo()
  await git(src, ['remote', 'add', 'origin', 'git@gitlab.com:grp/sub/r.git'])
  const { call } = await client((await start(await realTemp())).path)
  const p = await call<Project>('project.add', { path: src })
  expect(p.forge).toEqual({ kind: 'gitlab', caps: [...FORGES.gitlab.caps] })

  const l = await call<Result<'pr.list'>>('pr.list', { project: p.id })
  expect(l.error).toBeUndefined()
  expect(l.prs.map((x) => [x.number, x.state, x.draft, x.mergeable, !!x.behind, x.crossRepo, x.forge])).toEqual([
    [7, 'open', true, 'blocked', true, false, 'gitlab'],
    [8, 'open', false, 'conflict', false, true, 'gitlab'],
    [9, 'open', false, 'clean', false, false, 'gitlab'],
    [5, 'merged', false, 'clean', false, false, 'gitlab'],
  ])

  const v = await call<PrDetail>('pr.view', { project: p.id, number: 7 })
  expect(v.error).toBeUndefined()
  expect([v.body, v.labels, v.viewer, v.reviewers]).toEqual([
    'body',
    [{ name: 'bug', color: '' }],
    'me',
    [{ login: 'bob', state: 'changes' }],
  ])
  expect(v.notes.map((x) => [x.id, x.body])).toEqual([['7:1', 'looks fine']])
  expect(v.threads.map((x) => [x.id, x.path, x.line, x.resolved])).toEqual([
    ['7:d3', '', undefined, true],
    ['7:d2', 'a.ts', 3, false],
  ])
  expect(v.checks.map((c) => [c.name, c.state, !!c.actions])).toEqual([
    ['test', 'fail', true],
    ['lint', 'skipped', false], // allowed to fail, and no page to read its log on
  ])
  expect(v.commits.map((c) => c.sha)).toEqual(['c1', 'c2']) // oldest first
  expect(v.files).toEqual([{ path: 'a.ts', added: 2, removed: 1 }])

  await call('pr.resolve', { project: p.id, number: 7, thread: '7:d2', resolved: true })
  expect(log().at(-1)).toEqual({
    argv: [
      'api',
      '--hostname',
      'gitlab.com',
      '-X',
      'PUT',
      `${P}/merge_requests/7/discussions/d2`,
      '-H',
      'Content-Type: application/json',
      '--input',
      '-',
    ],
    stdin: '{"resolved":true}',
  })
  await call('pr.merge', { project: p.id, number: 7 })
  expect(log().at(-1)?.stdin).toBe('{"squash":true}')
  // no cap: refused before any glab call
  const n = log().length
  await expect(call('pr.updateBranch', { project: p.id, number: 7 })).rejects.toMatchObject({ kind: 'forge' })
  expect(log().length).toBe(n)

  process.env.FAKE_GLAB_AUTH = 'none'
  const off = await call<Result<'pr.list'>>('pr.list', { project: p.id, refresh: true })
  expect([off.prs, off.error]).toEqual([[], 'glab is not logged in; run `glab auth login` on this host'])
})
