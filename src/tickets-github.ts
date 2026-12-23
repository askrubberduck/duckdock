import type { z } from 'zod'

import { github as GH, type GithubIssue } from './external-tracker-schema.ts'
import {
  IN_PROGRESS,
  ISSUE_STATUS,
  issueKeys,
  issueState,
  issueStatus,
  pages,
  progressLabels,
  repoOn,
} from './tickets-issues.ts'
import { otherRepo, type Ticket, type Trackers } from './tickets-shared.ts'
// GitHub Issues' side of the tickets' ops (tickets.ts TrackerPort), over its REST API: github.com or an Enterprise Server.
import type { Rel, Req, TrackerPort } from './tickets.ts'

const label = (x: GithubIssue['labels'][number]) => (typeof x === 'string' ? x : (x.name ?? ''))
const pathOf = (i: GithubIssue) => new URL(i.html_url).pathname.split('/').slice(1, 3).join('/')

export function githubTracker(c: Trackers, req: Req, origin: string | undefined): TrackerPort {
  const { site } = c.github!,
    api = site === 'https://github.com' ? 'https://api.github.com' : `${site}/api/v3`,
    keys = issueKeys('github', site, repoOn(site, origin))
  // manual: a moved issue's 301 is a refusal, never a read or a write in the repo it went to
  const gh = <S extends z.ZodType>(schema: S, path: string, method = 'GET', body?: object) =>
    req(api + path, schema, { method, redirect: 'manual', ...(body && { body: JSON.stringify(body) }) })
  const at = (key: string) => `/repos/${keys.repo()}/issues/${keys.num(key)}`
  const absent =
    <T>(none: T) =>
    (e: Error & { absent?: boolean }) =>
      e.absent ? none : Promise.reject(e)

  const ticket = (i: GithubIssue): Ticket => {
    const labels = i.labels.map(label)
    const s =
      i.state === 'closed'
        ? i.state_reason && i.state_reason !== 'completed'
          ? 'not_planned' // a duplicate too
          : 'done'
        : progressLabels(labels).length
          ? 'started'
          : 'open'
    return {
      ...keys.at(i.number, pathOf(i)),
      title: i.title,
      url: i.html_url,
      tracker: 'github',
      ...issueState(s),
      ...(i.assignees?.length && { assignee: i.assignees.map((x) => x.login).join(', ') }),
      updatedAt: i.updated_at,
      createdAt: i.created_at,
    }
  }
  // GitHub numbers issues and PRs as one: a PR's number is no ticket.
  const issue = async (key: string) => {
    const i = keys.own(await gh(GH.issue, at(key)), pathOf, (x) => x.html_url)
    if (i.pull_request) throw keys.none(key, 'a pull request, no issue:')
    return i
  }
  // A dependency's id: the blocked issue's API path and the blocker's id. total 0: nothing to ask for; unsaid (an older
  // Enterprise Server): asked, and its 404 is none.
  const some = (path: string, total: number | null | undefined) =>
    total === 0 ? Promise.resolve([]) : gh(GH.list, `${path}?per_page=100`).catch(absent([]))
  const relsOf = async (i: GithubIssue, key: string): Promise<Rel[]> => {
    const n = i.issue_dependencies_summary,
      own = at(key)
    const [by, blocks] = await Promise.all([
      some(`${own}/dependencies/blocked_by`, n?.total_blocked_by),
      some(`${own}/dependencies/blocking`, n?.total_blocking),
    ])
    return [
      ...by.map((x) => ({ id: `${own} ${x.id}`, kind: 'blocks' as const, out: false, ticket: ticket(x) })),
      ...blocks.map((x) => ({
        id: `/repos/${pathOf(x)}/issues/${x.number} ${i.id}`,
        kind: 'blocks' as const,
        out: true,
        ticket: ticket(x),
      })),
    ]
  }
  const idOf = (key: string, i: GithubIssue) => `${at(key)} ${i.id}` // what relate takes: a path to write at, an id to name
  const two = (id: string) => id.split(' ') as [path: string, id: string]
  const unlabel = async (key: string, i: GithubIssue) => {
    for (const x of progressLabels(i.labels.map(label)))
      await gh(GH.unread, `${at(key)}/labels/${encodeURIComponent(x)}`, 'DELETE').catch(absent(null)) // gone already
  }
  const user = async () => (await gh(GH.user, '/user')).login

  return {
    name: 'github',
    tenant: site,
    auth: (_, s) => `Bearer ${s.GITHUB}`,
    absent: (status) => status === 404 || status === 410,
    // Its limits are a 403 too: Retry-After, or none left till a time.
    limited: (status, h) => {
      if (status !== 403 && status !== 429) return undefined
      const reset = h.get('x-ratelimit-remaining') === '0' && Number(h.get('x-ratelimit-reset'))
      return h.get('retry-after') ?? (reset ? String(Math.max(1, reset - Date.now() / 1000)) : undefined)
    },
    // Its listing holds PRs too, so a page can be short of issues. No scope: mine; its filter takes one login, not "or".
    async list(m) {
      const repo = keys.repo(),
        me = m?.scope === 'all' ? '' : await user()
      const q = {
        state: 'open',
        sort: 'updated',
        per_page: '100',
        ...(me && m?.scope !== 'free' && { assignee: me }),
      }
      const got = await pages((p) =>
        gh(GH.list, `/repos/${repo}/issues?${new URLSearchParams({ ...q, page: String(p) })}`),
      )
      if (got[0]) keys.own(got[0], pathOf, (x) => x.html_url)
      return got
        .filter((i) => !i.pull_request)
        .filter((i) => !me || !i.assignees?.length || i.assignees.some((x) => x.login === me))
        .map(ticket)
    },

    async view(key) {
      const i = await issue(key),
        last = Math.max(1, Math.ceil(i.comments / 100)) // oldest first: the last page has the newest
      const [comments, rels, kids, parent] = await Promise.all([
        i.comments ? gh(GH.comments, `${at(key)}/comments?per_page=100&page=${last}`) : [],
        relsOf(i, key),
        some(`${at(key)}/sub_issues`, i.sub_issues_summary?.total),
        i.parent_issue_url ? gh(GH.issue, `${at(key)}/parent`).catch(absent(null)) : null,
      ])
      const labels = i.labels.map(label).filter(Boolean)
      return {
        ticket: ticket(i),
        body: i.body ?? '',
        comments: comments.map((x) => ({ author: x.user?.login ?? '?', body: x.body ?? '', createdAt: x.created_at })),
        ...(labels.length && { labels }),
        ...(i.user && { reporter: i.user.login }),
        createdAt: i.created_at,
        ...(parent && {
          parent: ticket(parent).key,
          parentTitle: parent.title,
          ...(otherRepo(ticket(parent).key) && { parentUrl: parent.html_url }),
        }),
        ...(kids.length && { children: kids.map(ticket) }),
        rels,
      }
    },

    async editComment(key, raw, text) {
      await issue(key)
      const to = `/repos/${keys.repo()}/issues/comments/${encodeURIComponent(raw)}`
      return (await gh(GH.id, to, 'PATCH', { body: text })).id
    },
    async addComment(key, text) {
      await issue(key)
      return (await gh(GH.id, `${at(key)}/comments`, 'POST', { body: text })).id
    },

    async statuses(key) {
      await issue(key)
      return { issue: key, list: Object.values(ISSUE_STATUS) }
    },
    want: { started: 'started', done: 'done' },
    lacks: (key, to) => `github: ${key} has no ${to} status`,
    async setStatus(key, _issue, id) {
      const s = issueStatus(id),
        i = await issue(key)
      if (s === 'started' || s === 'open') {
        if (i.state === 'closed') await gh(GH.unread, at(key), 'PATCH', { state: 'open' })
        // GitHub makes a label the repo has not
        if (s === 'started') await gh(GH.unread, `${at(key)}/labels`, 'POST', { labels: [IN_PROGRESS] })
      } else
        await gh(GH.unread, at(key), 'PATCH', {
          state: 'closed',
          state_reason: s === 'done' ? 'completed' : 'not_planned',
        })
      if (s !== 'started') await unlabel(key, i)
    },

    async release(key, version) {
      const i = await issue(key)
      if (i.labels.map(label).includes(version)) return
      await gh(GH.unread, `${at(key)}/labels`, 'POST', { labels: [version] })
    },

    async edit(key, e) {
      await issue(key)
      await gh(GH.unread, at(key), 'PATCH', e)
    },

    async relations(key) {
      const i = await issue(key)
      return { id: idOf(key, i), rels: await relsOf(i, key) }
    },
    issueId: async (key) => idOf(key, await issue(key)),
    async relate(kind, from, to) {
      if (kind === 'related') throw new Error('github: issues have no "relates to" link; name the issue in the text')
      await gh(GH.unread, `${two(to)[0]}/dependencies/blocked_by`, 'POST', { issue_id: Number(two(from)[1]) })
    },
    async unrelate(id) {
      const [path, blocker] = two(id)
      await gh(GH.unread, `${path}/dependencies/blocked_by/${blocker}`, 'DELETE')
    },

    // A parent takes sub-issues; an epic is any issue. No "relates to": refused before the first write.
    async create(items, _m, ext, ids, created) {
      const repo = keys.repo()
      if (items.some((x) => x.relates?.length))
        throw new Error('github: issues have no "relates to" link; name the issue in the text')
      if (ext) ids.set(ext, idOf(ext, await issue(ext)))
      for (const x of items) {
        const i = await gh(GH.issue, `/repos/${repo}/issues`, 'POST', { title: x.title, body: x.body }),
          t = ticket(i)
        ids.set(x.ref, idOf(t.key, i))
        created.push({ ref: x.ref, key: t.key, url: t.url })
        const parent = x.parent && ids.get(x.parent)
        if (parent) await gh(GH.unread, `${two(parent)[0]}/sub_issues`, 'POST', { sub_issue_id: i.id })
      }
    },
    found: (key) => issue(key).then(() => true),
    user,
  }
}
