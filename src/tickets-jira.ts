import type { z } from 'zod'

import { jira as JIRA, type Adf, type JiraIssue, type JiraLinks, type JiraType } from './external-tracker-schema.ts'
// Jira Cloud's side of the tickets' ops (tickets-port.ts TrackerPort), over its REST API v3.
import type { Kind, Rel, Req, TrackerPort } from './tickets-port.ts'
import type { Category, Ticket } from './tickets-shared.ts'

const JIRA_CAT: Record<string, Category> = { new: 'todo', indeterminate: 'started', done: 'done' }

// Atlassian Document Format → markdown: paragraphs, headings, lists, code, quotes, links, mentions; any other node
// becomes its text.
export function adfToMd(n: Adf | null | undefined): string {
  if (!n || typeof n !== 'object') return ''
  const kids = (sep = '') => (n.content ?? []).map(adfToMd).join(sep)
  const blocks = () => (n.content ?? []).map(adfToMd).filter(Boolean).join('\n\n')
  switch (n.type) {
    case 'text': {
      let s = n.text ?? ''
      for (const m of n.marks ?? []) {
        if (m.type === 'code') s = `\`${s}\``
        else if (m.type === 'strong') s = `**${s}**`
        else if (m.type === 'em') s = `_${s}_`
        else if (m.type === 'strike') s = `~~${s}~~`
        else if (m.type === 'link' && m.attrs?.href) s = `[${s}](${m.attrs.href})`
      }
      return s
    }
    case 'paragraph':
      return kids()
    case 'heading':
      return `${'#'.repeat(Math.min(6, Math.max(1, Number(n.attrs?.level ?? 1))))} ${kids()}`
    case 'hardBreak':
      return '\n'
    case 'mention':
      return String(n.attrs?.text ?? '')
    case 'emoji':
      return String(n.attrs?.text ?? n.attrs?.shortName ?? '')
    case 'inlineCard':
    case 'blockCard':
      return String(n.attrs?.url ?? '')
    case 'rule':
      return '---'
    case 'codeBlock':
      return `\`\`\`${n.attrs?.language ?? ''}\n${kids()}\n\`\`\``
    case 'blockquote':
      return blocks().replace(/^/gm, '> ')
    case 'bulletList':
    case 'orderedList':
      return (n.content ?? [])
        .map((li, i) => {
          const mark = n.type === 'bulletList' ? '- ' : `${Number(n.attrs?.order ?? 1) + i}. `
          return (
            mark
            + (li.content ?? [])
              .map(adfToMd)
              .filter(Boolean)
              .join('\n')
              .replace(/\n/g, `\n${' '.repeat(mark.length)}`)
          )
        })
        .join('\n')
    // Jira's checklist: its items' text inline; a nested list sits beside them in the list.
    case 'taskList':
      return (n.content ?? [])
        .map((c) => (c.type === 'taskList' ? adfToMd(c).replace(/^/gm, '  ') : adfToMd(c)))
        .filter(Boolean)
        .join('\n')
    case 'taskItem':
      return `- [${n.attrs?.state === 'DONE' ? 'x' : ' '}] ${kids()}`
    default:
      return n.content ? blocks() : (n.text ?? '')
  }
}

// Plain text as an ADF document: a paragraph per blank-line block, its lines joined by hard breaks.
export const adfOf = (text: string) => ({
  type: 'doc',
  version: 1,
  content: text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => ({
      type: 'paragraph',
      content: p
        .split('\n')
        .flatMap((l, i) => [...(i ? [{ type: 'hardBreak' }] : []), ...(l ? [{ type: 'text', text: l }] : [])]),
    })),
})

// Jira's default priorities on Ticket.priority's scale; another name is the middle one.
const JIRA_PRIORITY: Record<string, number> = { Highest: 1, High: 2, Medium: 3, Low: 4, Lowest: 5 }
function jiraTicket(i: JiraIssue, site: string): Ticket {
  const f = i.fields ?? {}
  return {
    key: i.key,
    title: f.summary ?? '',
    url: `${site}/browse/${i.key}`,
    tracker: 'jira',
    state: f.status?.name ?? '',
    category: JIRA_CAT[f.status?.statusCategory?.key ?? ''] ?? 'todo',
    ...(f.assignee?.displayName && { assignee: f.assignee.displayName }),
    ...(f.priority?.name && { priority: JIRA_PRIORITY[f.priority.name] ?? 3 }),
    updatedAt: f.updated ?? '',
    ...(f.created && { createdAt: f.created }),
  }
}
// A link with an outwardIssue reads "this <outward> that" (Blocks: this blocks that), an inwardIssue "this <inward>
// that" (this is blocked by that).
const jiraRels = (i: JiraLinks, site: string): Rel[] =>
  (i.fields?.issuelinks ?? []).flatMap((l) => {
    const kind: Kind | undefined =
      l.type?.name === 'Blocks' || l.type?.outward === 'blocks'
        ? 'blocks'
        : l.type?.name === 'Relates'
          ? 'related'
          : undefined
    const o = l.outwardIssue ?? l.inwardIssue
    return kind && o ? [{ id: l.id, kind, out: !!l.outwardIssue, ticket: jiraTicket(o, site) }] : []
  })

// Comment bodies are ADF (a paragraph per blank-line block); move takes a transition whose target status is in that
// category.
export function jiraTracker({ site }: { site: string }, req: Req): TrackerPort {
  const jira = <S extends z.ZodType>(schema: S, path: string, init?: RequestInit) => req(`${site}${path}`, schema, init)
  const issue = (key: string) => `/rest/api/3/issue/${encodeURIComponent(key)}`

  return {
    name: 'jira',
    tenant: site,
    absent: (status) => status === 404,
    async list(m) {
      const who =
        m?.scope === 'all'
          ? ''
          : m?.scope === 'free'
            ? '(assignee = currentUser() OR assignee is EMPTY)'
            : 'assignee = currentUser()'
      const jql =
        m?.jql
        ?? `${[who, 'statusCategory != Done', m?.project && `project = "${m.project.replace(/"/g, '')}"`].filter(Boolean).join(' AND ')} ORDER BY updated DESC`
      const j = await jira(
        JIRA.search,
        `/rest/api/3/search/jql?${new URLSearchParams({ jql, fields: 'summary,status,assignee,updated,created', maxResults: '100' })}`,
      )
      return j.issues.map((i) => jiraTicket(i, site))
    },

    async view(key) {
      const [i, kids] = await Promise.all([
        jira(
          JIRA.view,
          `${issue(key)}?fields=summary,status,assignee,updated,description,comment,parent,issuelinks,priority,labels,created,reporter`,
        ),
        jira(
          JIRA.children,
          `/rest/api/3/search/jql?${new URLSearchParams({ jql: `parent = "${key.replace(/["\\]/g, '')}" ORDER BY created ASC`, fields: 'summary,status,assignee,updated', maxResults: '100' })}`,
        ),
      ])
      const comments = (i.fields?.comment?.comments ?? []).map((x) => ({
        author: x.author?.displayName ?? '?',
        body: adfToMd(x.body),
        createdAt: x.created ?? '',
      }))
      const children = (kids.issues ?? []).map((x) => jiraTicket(x, site))
      const f = i.fields,
        labels = f?.labels ?? []
      const meta = {
        ...(f?.priority?.name && { priority: f.priority.name }),
        ...(labels.length && { labels }),
        ...(f?.reporter?.displayName && { reporter: f.reporter.displayName }),
        ...(f?.created && { createdAt: f.created }),
      }
      return {
        ticket: jiraTicket(i, site),
        body: adfToMd(f?.description),
        comments,
        ...meta,
        ...(i.fields?.parent?.key && {
          parent: i.fields.parent.key,
          ...(i.fields.parent.fields?.summary && { parentTitle: i.fields.parent.fields.summary }),
        }),
        ...(children.length && { children }),
        rels: jiraRels(i, site),
      }
    },

    editComment: async (key, raw, text) =>
      (
        await jira(JIRA.id, `${issue(key)}/comment/${encodeURIComponent(raw)}`, {
          method: 'PUT',
          body: JSON.stringify({ body: adfOf(text) }),
        })
      ).id ?? raw,
    addComment: async (key, text) =>
      (await jira(JIRA.id, `${issue(key)}/comment`, { method: 'POST', body: JSON.stringify({ body: adfOf(text) }) }))
        .id,

    // Its transitions (id: the transition's).
    async statuses(key) {
      const ts = (await jira(JIRA.transitions, `${issue(key)}/transitions`)).transitions ?? []
      return {
        issue: key,
        list: ts.map((x) => ({
          id: x.id,
          name: x.to?.name ?? x.name,
          category: JIRA_CAT[x.to?.statusCategory?.key ?? ''] ?? 'todo',
          type: x.to?.statusCategory?.key ?? undefined,
        })),
      }
    },
    want: { started: 'indeterminate', done: 'done' },
    lacks: (key, to) => `jira: ${key} has no transition to a ${to} status`,
    async setStatus(key, _issue, id) {
      await jira(JIRA.unread, `${issue(key)}/transitions`, {
        method: 'POST',
        body: JSON.stringify({ transition: { id } }),
      })
    },

    // A fixVersion of the issue's project, made if the project has none of that name.
    async release(key, version) {
      const i = await jira(JIRA.release, `${issue(key)}?fields=project,fixVersions`)
      if ((i.fields?.fixVersions ?? []).some((x) => x?.name === version)) return
      const pid = i.fields?.project?.id
      if (
        !(await jira(JIRA.versions, `/rest/api/3/project/${encodeURIComponent(String(pid))}/versions`)).some(
          (x) => x.name === version,
        )
      )
        await jira(JIRA.unread, '/rest/api/3/version', {
          method: 'POST',
          body: JSON.stringify({ name: version, projectId: Number(pid) }),
        })
      await jira(JIRA.unread, issue(key), {
        method: 'PUT',
        body: JSON.stringify({ update: { fixVersions: [{ add: { name: version } }] } }),
      })
    },

    // The description as ADF, as create's; an empty one clears it.
    async edit(key, e) {
      await jira(JIRA.unread, issue(key), {
        method: 'PUT',
        body: JSON.stringify({
          fields: {
            ...(e.title !== undefined && { summary: e.title }),
            ...(e.body !== undefined && { description: e.body.trim() ? adfOf(e.body) : null }),
          },
        }),
      })
    },

    relations: async (key) => ({
      id: key,
      rels: jiraRels(await jira(JIRA.links, `${issue(key)}?fields=issuelinks`), site),
    }),
    issueId: async (key) => key,
    // Keys. Blocks: the inwardIssue blocks the outwardIssue (which then shows "is blocked by"). The most-cited reading
    // of Jira's inverted naming, not yet confirmed on a live site: check it there.
    async relate(kind, from, to) {
      await jira(JIRA.unread, '/rest/api/3/issueLink', {
        method: 'POST',
        body: JSON.stringify({
          type: { name: kind === 'blocks' ? 'Blocks' : 'Relates' },
          inwardIssue: { key: from },
          outwardIssue: { key: to },
        }),
      })
    },
    async unrelate(id) {
      await jira(JIRA.unread, `/rest/api/3/issueLink/${encodeURIComponent(id)}`, { method: 'DELETE' })
    },

    // The project is the repo's, else the existing parent's key prefix; issue types by hierarchy (1 epic, 0 standard,
    // -1 subtask), one under the parent.
    async create(items, m, ext, ids, created) {
      const project = (m?.project ?? ext?.replace(/-\d+$/, ''))?.toUpperCase() // keys are upper case, a mapping may not be
      if (!project) throw new Error("jira: no project: set this repo's project in Settings › Trackers")
      const j = await jira(JIRA.types, `/rest/api/3/issue/createmeta/${encodeURIComponent(project)}/issuetypes`)
      const types = j.issueTypes ?? j.createMetaIssueType ?? []
      const level = (t: Partial<JiraType>) =>
        t.hierarchyLevel ?? (t.subtask ? -1 : /^epic$/i.test(t.name ?? '') ? 1 : 0)
      const pick = (l: number) =>
        types.find((t) => level(t) === l && /^(task|story|epic|sub-?task)$/i.test(t.name ?? ''))
        ?? types.find((t) => level(t) === l)
      // Every item's type before the first write: a child sits one level under its parent, an existing one read.
      const levels = new Map<string, number>(),
        name = { 1: 'epic', 0: 'standard', [-1]: 'subtask' } as Record<number, string>
      for (const x of items) {
        if (x.parent && !levels.has(x.parent))
          levels.set(
            x.parent,
            level((await jira(JIRA.issuetype, `${issue(x.parent)}?fields=issuetype`)).fields?.issuetype ?? {}),
          )
        const l = x.epic ? 1 : x.parent ? levels.get(x.parent)! - 1 : 0
        if (x.parent && l >= levels.get(x.parent)!) throw new Error(`jira: ${x.ref} can't be an epic under ${x.parent}`)
        if (l === -1 && x.parent && !items.some((y) => y.ref === x.parent) && !x.parent.startsWith(`${project}-`))
          throw new Error(`jira: subtask ${x.ref} must be in ${x.parent}'s project, not ${project}`)
        if (!pick(l)) throw new Error(`jira: project ${project} has no ${name[l] ?? `level ${l}`} issue type`)
        levels.set(x.ref, l)
      }
      for (const x of items) {
        const type = pick(levels.get(x.ref)!)! // every item's checked above
        const parent = x.parent && (ids.get(x.parent) ?? x.parent)
        const r = await jira(JIRA.key, '/rest/api/3/issue', {
          method: 'POST',
          body: JSON.stringify({
            fields: {
              project: { key: project },
              summary: x.title,
              ...(x.body.trim() && { description: adfOf(x.body) }),
              issuetype: { id: type.id },
              ...(parent && { parent: { key: parent } }),
            },
          }),
        })
        ids.set(x.ref, r.key)
        created.push({ ref: x.ref, key: r.key, url: `${site}/browse/${r.key}` })
      }
    },
    found: (key) => jira(JIRA.unread, `${issue(key)}?fields=issuetype`).then(() => true),

    user: async () => (await jira(JIRA.myself, '/rest/api/3/myself')).displayName,
    // ponytail: the 100 projects changed last; a repo's map takes any other key as typed
    // more than a page: none, and the human types the key; a cut list would hide the project they look for
    parts: async () => {
      const r = await jira(JIRA.projects, '/rest/api/3/project/search?maxResults=100&orderBy=-lastIssueUpdatedDate')
      return r.isLast === false ? undefined : r.values
    },
  }
}
