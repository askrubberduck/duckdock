import type { z } from 'zod'

import { gitlab as GL, type GitlabIssue } from './external-tracker-schema.ts'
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
import type { Ticket, Trackers } from './tickets-shared.ts'
// GitLab Issues' side of the tickets' ops (tickets.ts TrackerPort), over its REST API v4: gitlab.com or your own server.
import type { Kind, Rel, Req, TrackerPort } from './tickets.ts'

// Its web_url is <site>/<group>/<project>/-/issues/12 (or /-/work_items/12).
const pathOf = (i: GitlabIssue) => decodeURIComponent(new URL(i.web_url).pathname.split('/-/')[0]!.slice(1))

export function gitlabTracker(c: Trackers, req: Req, origin: string | undefined): TrackerPort {
  const { site } = c.gitlab!,
    keys = issueKeys('gitlab', site, repoOn(site, origin))
  // manual: as tickets-github.ts, a moved project's 301 is a refusal
  const gl = <S extends z.ZodType>(schema: S, path: string, method = 'GET', body?: object) =>
    req(`${site}/api/v4${path}`, schema, { method, redirect: 'manual', ...(body && { body: JSON.stringify(body) }) })
  const project = () => `/projects/${encodeURIComponent(keys.repo())}`
  const at = (key: string) => `${project()}/issues/${keys.num(key)}`

  const ticket = (i: GitlabIssue): Ticket => ({
    ...keys.at(i.iid, pathOf(i)),
    title: i.title,
    url: i.web_url,
    tracker: 'gitlab',
    ...issueState(i.state === 'closed' ? 'done' : progressLabels(i.labels ?? []).length ? 'started' : 'open'),
    ...(i.assignees?.length && { assignee: i.assignees.map((x) => x.username).join(', ') }),
    updatedAt: i.updated_at,
    createdAt: i.created_at,
  })
  const issue = async (key: string) => keys.own(await gl(GL.issue, at(key)), pathOf, (x) => x.web_url)
  // A link's id: the issue it was read on and its own.
  const relsOf = async (key: string): Promise<Rel[]> =>
    (await gl(GL.links, `${at(key)}/links`)).map((x) => ({
      id: `${at(key)}/links/${x.issue_link_id}`,
      kind: x.link_type === 'relates_to' ? 'related' : 'blocks',
      out: x.link_type === 'blocks',
      ticket: ticket(x),
    }))
  // from, to: issueId's, "<project id> <number>".
  const relate = async (kind: Kind, from: string, to: string) => {
    const [id, iid] = from.split(' '),
      [target_project_id, target_issue_iid] = to.split(' ')
    await gl(GL.unread, `/projects/${id}/issues/${iid}/links`, 'POST', {
      target_project_id,
      target_issue_iid,
      link_type: kind === 'blocks' ? 'blocks' : 'relates_to',
    }).catch((e: Error & { status?: number }) => {
      if (kind === 'blocks' && e.status === 403)
        throw new Error(`${e.message} ("blocks" links need GitLab Premium or Ultimate)`)
      throw e
    })
  }
  const idOf = (i: GitlabIssue) => `${i.project_id} ${i.iid}`
  const me = () => gl(GL.user, '/user')

  return {
    name: 'gitlab',
    tenant: site,
    auth: (_, s) => `Bearer ${s.GITLAB}`,
    absent: (status) => status === 404 || status === 410,
    // No scope: mine; its filter has no "or", so mine and unassigned are picked here.
    async list(m) {
      const own = project(),
        free = m?.scope === 'free' ? (await me()).id : undefined
      const q = {
        state: 'opened',
        order_by: 'updated_at',
        per_page: '100',
        scope: m?.scope ? 'all' : 'assigned_to_me',
      }
      const got = await pages((p) => gl(GL.list, `${own}/issues?${new URLSearchParams({ ...q, page: String(p) })}`))
      if (got[0]) keys.own(got[0], pathOf, (x) => x.web_url)
      return got
        .filter((i) => free === undefined || !i.assignees?.length || i.assignees.some((x) => x.id === free))
        .map(ticket)
    },

    async view(key) {
      const to = at(key) // refused before a request is under way
      const [i, notes, rels] = await Promise.all([
        issue(key),
        gl(GL.notes, `${to}/notes?sort=desc&order_by=created_at&per_page=100`),
        relsOf(key),
      ])
      return {
        ticket: ticket(i),
        body: i.description ?? '',
        comments: notes
          .filter((x) => !x.system)
          .map((x) => ({ author: x.author?.username ?? '?', body: x.body ?? '', createdAt: x.created_at }))
          .reverse(),
        ...(i.labels?.length && { labels: i.labels }),
        ...(i.author && { reporter: i.author.username }),
        createdAt: i.created_at,
        rels,
      }
    },

    editComment: async (key, raw, text) =>
      (await gl(GL.id, `${at(key)}/notes/${encodeURIComponent(raw)}`, 'PUT', { body: text })).id,
    addComment: async (key, text) => (await gl(GL.id, `${at(key)}/notes`, 'POST', { body: text })).id,

    async statuses(key) {
      await issue(key)
      const { not_planned: _, ...own } = ISSUE_STATUS // GitLab closes without a reason
      return { issue: key, list: Object.values(own) }
    },
    want: { started: 'started', done: 'done' },
    lacks: (key, to) => `gitlab: ${key} has no ${to} status`,
    // GitLab makes a label the project has not.
    async setStatus(key, _issue, id) {
      const s = issueStatus(id),
        i = await issue(key),
        event = s === 'done' ? i.state !== 'closed' && 'close' : i.state === 'closed' && 'reopen',
        had = progressLabels(i.labels ?? [])
      const e = {
        ...(event && { state_event: event }),
        ...(s === 'started' ? { add_labels: IN_PROGRESS } : had.length && { remove_labels: had.join(',') }),
      }
      if (Object.keys(e).length) await gl(GL.unread, at(key), 'PUT', e)
    },

    release: async (key, version) => void (await gl(GL.unread, at(key), 'PUT', { add_labels: version })),
    edit: async (key, e) =>
      void (await gl(GL.unread, at(key), 'PUT', {
        ...(e.title !== undefined && { title: e.title }),
        ...(e.body !== undefined && { description: e.body }),
      })),

    relations: async (key) => ({ id: idOf(await issue(key)), rels: await relsOf(key) }),
    issueId: async (key) => idOf(await issue(key)),
    relate,
    unrelate: async (id) => void (await gl(GL.unread, id, 'DELETE')),

    // An issue has no parent issue in GitLab: a parent is a "relates to" link.
    async create(items, _m, ext, ids, created) {
      const own = project()
      if (ext) ids.set(ext, idOf(await issue(ext)))
      for (const x of items) {
        const i = await gl(GL.issue, `${own}/issues`, 'POST', { title: x.title, description: x.body }),
          t = ticket(i)
        ids.set(x.ref, idOf(i))
        created.push({ ref: x.ref, key: t.key, url: t.url })
        const parent = x.parent && ids.get(x.parent)
        if (parent) await relate('related', idOf(i), parent)
      }
    },
    found: (key) => issue(key).then(() => true),
    user: async () => (await me()).username,
  }
}
