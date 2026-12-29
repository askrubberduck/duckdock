// GitHub and GitLab Issues through createTickets (tickets-github.ts, tickets-gitlab.ts) on the harness's fakeFetch: one
// site each that keeps its issues' state and labels, so a flow reads what the steps before it wrote.
import { expect, test } from 'bun:test'

import { fakeFetch, type Req } from './hostd/hostd-harness.ts'
import { patchTrackers } from './tickets-config.ts'
import { trackerPace } from './tickets-port.ts'
import { createTickets, type Trackers } from './tickets.ts'

const T = 'tok_SECRETSECRET123'
const ON: Trackers = {
  github: { site: 'https://github.com', token: T },
  gitlab: { site: 'https://git.acme.dev', token: T },
  repos: {
    'github.com/acme/web': { tracker: 'github', scope: 'free' },
    'git.acme.dev/acme/apps/web': { tracker: 'gitlab', scope: 'free' },
  },
}
const GH = 'git@github.com:Acme/Web.git',
  GL = 'https://git.acme.dev/acme/apps/web.git'
type Issue = { n: number; state: string; labels: string[]; who?: string; pr?: true; repo?: string; reason?: string }
let issues: Issue[] = [],
  answer: ((r: Req) => unknown) | null = null
const day = '2026-10-01T00:00:00Z'
const of = (i: Issue) => ({ title: `Issue ${i.n}`, labels: i.labels, created_at: day, updated_at: day })
const hub = (i: Issue) => ({
  ...of(i),
  id: 1000 + i.n,
  number: i.n,
  html_url: `https://github.com/${i.repo ?? 'Acme/Web'}/issues/${i.n}`,
  state: i.state,
  state_reason: i.reason ?? null,
  assignees: i.who ? [{ login: i.who }] : [],
  comments: 0,
  issue_dependencies_summary: { total_blocked_by: 0 }, // it lags its list: a blocker just linked counts as 0
  ...(i.pr && { pull_request: {} }),
})
const lab = (i: Issue) => ({
  ...of(i),
  iid: i.n,
  project_id: 7,
  web_url: `https://git.acme.dev/${i.repo ?? 'Acme/apps/web'}/-/work_items/${i.n}`,
  state: i.state === 'open' ? 'opened' : 'closed',
  assignees: i.who ? [{ id: i.who === 'me' ? 1 : 2, username: i.who }] : [],
})
const gone = () => Response.json({ message: 'Not Found' }, { status: 404 })
function site({ url, method, body }: Req): unknown {
  const u = new URL(url),
    gh = u.hostname === 'api.github.com',
    show: (i: Issue) => object = gh ? hub : lab
  if (u.pathname.endsWith('/user')) return { id: 1, login: 'me', username: 'me' }
  const m = /\/issues(?:\/(\d+)(?:\/(.+))?)?$/.exec(u.pathname)
  if (!m || !/\/repos\/acme\/web\/|\/projects\/acme%2Fapps%2Fweb\//.test(u.pathname)) return gone()
  if (!m[1]) return issues.filter((i) => i.state === 'open' && !i.repo).map(show)
  const i = issues.find((x) => x.n === Number(m[1]) && !x.repo)
  if (!i) return gone()
  const rest = m[2] && decodeURIComponent(m[2])
  if (rest === 'labels') i.labels.push(...body.labels)
  else if (rest?.startsWith('labels/')) i.labels = i.labels.filter((x) => x !== rest.slice(7))
  else if (rest === 'dependencies/blocked_by') return issues.filter((x) => x.repo).map(show)
  else if (rest === 'links')
    return issues.filter((x) => x.repo).map((x) => ({ ...lab(x), issue_link_id: 5, link_type: 'is_blocked_by' })) // prettier-ignore
  else if (rest) return []
  else if (method !== 'GET') {
    if (body.state) ((i.state = body.state), (i.reason = body.state_reason))
    if (body.state_event) i.state = body.state_event === 'close' ? 'closed' : 'open'
    if (body.add_labels) i.labels.push(body.add_labels)
    if (body.remove_labels) i.labels = i.labels.filter((x) => x !== body.remove_labels)
  }
  return show(i)
}
const calls = fakeFetch(/^https:\/\/(api\.github\.com|git\.acme\.dev)\//, (r) => answer?.(r) ?? site(r))
const seed = () => {
  answer = null
  issues = [
    { n: 1, state: 'open', labels: ['bug'], who: 'me' },
    { n: 2, state: 'open', labels: [], pr: true },
    { n: 3, state: 'open', labels: [] },
    { n: 4, state: 'open', labels: [], who: 'ann' },
    { n: 1, state: 'open', labels: [], repo: 'acme/core' }, // blocks this repo's issues
  ]
  return createTickets(() => ON)
}
const why = (p: Promise<unknown>) => p.then(() => 'no refusal', (e: Error) => e.message) // prettier-ignore
test.each([
  ['GH', GH, 'github.com/acme/web'],
  ['GL', GL, 'git.acme.dev/acme/apps/web'],
])(
  "%s: its repo's issues, started is a label, done closes it, another repo's blocker keeps its own key",
  async (x, origin, repo) => {
    const t = seed(),
      github = x === 'GH'
    if (!github) issues = issues.filter((i) => !i.pr) // GitLab numbers its merge requests apart
    // Mine and unassigned, no PR: one tracker's, by the origin's server.
    expect((await t.list(origin)).tickets.map((i) => [i.key, i.repo])).toEqual([[`${x}-1`, repo], [`${x}-3`, repo]]) // prettier-ignore
    expect(calls.every((c) => c.auth === `Bearer ${T}`)).toBe(true)
    expect(await t.move(`${x}-1`, 'started', origin)).toEqual({ state: 'In progress' })
    expect(issues[0]!.labels).toEqual(['bug', 'in progress'])
    const v = await t.view(`${x}-1`, origin, true)
    expect(v.ticket).toMatchObject({ category: 'started', assignee: 'me' })
    expect(v.blockedBy?.map((b) => [b.key, b.category])).toEqual([['acme/core#1', 'todo']])
    expect(await t.move(`${x}-1`, 'done', origin)).toEqual({ state: 'Closed' })
    expect(issues[0]).toMatchObject({ state: 'closed', labels: ['bug'], ...(github && { reason: 'completed' }) })
    // The factory's call on a key that is no issue: nothing to do. On a project of another server: refused.
    expect(await t.move(`${x}-9`, 'done', origin).catch((e: { absent?: boolean }) => e.absent)).toBe(true)
    expect(await why(t.view(`${x}-1`, 'https://example.com/a/b', false, github ? 'github' : 'gitlab'))).toContain(
      'not on',
    )
  },
)

test("a PR's number is no ticket, a moved issue is refused, a 403 limit holds the reads and no write goes twice", async () => {
  const t = seed()
  expect(await why(t.comment('GH-2', 'hi', GH))).toContain('a pull request')
  expect(calls.some((c) => c.method !== 'GET')).toBe(false)
  answer = () => Response.json({ message: 'Moved Permanently' }, { status: 301 })
  expect(await why(t.edit('GH-1', { title: 'x' }, GH))).toBe('github: 301 Moved Permanently')
  calls.splice(0)
  let refuse = 1
  const limit = () => Response.json({ message: `slow down ${T}` }, { status: 403, headers: { 'retry-after': '0.01' } })
  answer = () => (refuse-- > 0 ? limit() : undefined)
  expect((await t.view('GH-3', GH, true)).ticket.key).toBe('GH-3')
  answer = (r) => (r.method === 'POST' ? limit() : undefined)
  const e = await why(t.comment('GH-3', 'hi', GH))
  expect([e.includes('403 slow down'), e.includes(T)]).toEqual([true, false])
  expect(calls.filter((c) => c.method === 'POST').length).toBe(1)
  expect(trackerPace.retries).toBeGreaterThan(0)
  // The saved token never goes to a new site.
  expect(() => patchTrackers(ON, { github: { site: 'https://evil.dev' } })).toThrow('enter it again')
})
