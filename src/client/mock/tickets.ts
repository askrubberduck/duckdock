import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { originKey } from '../../protocol.ts'
import {
  ISSUE_PREFIX,
  kindOf,
  ticketId,
  TRACKER_SCOPE,
  type Status,
  type Ticket,
  type TicketView,
} from '../../trackers/shared.ts'
import type { Tickets } from '../../trackers/tickets.ts'
import { ago } from './seed.ts'

// Tickets for the Ticket source, badge and tab, whatever trackers.json says.
const ticket = (
  key: string,
  title: string,
  state: string,
  category: Ticket['category'],
  h: number,
  o: Partial<Ticket> = {},
): Ticket => ({
  key,
  title,
  state,
  category,
  tracker: key.startsWith('API') ? 'jira' : 'linear',
  assignee: 'Me',
  updatedAt: ago(h),
  url: key.startsWith('API')
    ? `https://acme.atlassian.net/browse/${key}`
    : `https://linear.app/acme/issue/${key.toLowerCase()}`,
  ...o,
})
const MOCK_TICKETS: Ticket[] = [
  ticket('ENG-142', 'Fix the login redirect loop', 'In Progress', 'started', 2, {
    priority: 2,
    branch: 'eng-142-fix-login-redirect',
  }),
  ticket('ENG-151', 'Rate-limit the webhook endpoint', 'Todo', 'todo', 5, {
    priority: 3,
    branch: 'me/eng-151-rate-limit-the-webhook-endpoint',
  }),
  ticket('API-88', 'Paginate the audit log export', 'To Do', 'todo', 26),
  ticket('API-91', 'Retry failed payouts', 'In Review', 'started', 50),
]
// The issues of a project's own repo: two repos each have a GH-12.
const issue = (repo: string, n: number, title: string, h: number, o: Partial<Ticket> = {}): Ticket => {
  const tracker = repo.startsWith('gitlab.com/') ? 'gitlab' : 'github'
  return ticket(`${ISSUE_PREFIX[tracker]}-${n}`, title, 'Open', 'todo', h, {
    tracker,
    repo,
    url: `https://${repo}/${tracker === 'gitlab' ? '-/' : ''}issues/${n}`,
    ...o,
  })
}
const MOCK_ISSUES: Ticket[] = [
  issue('github.com/me/app', 12, 'Show the build number in the footer', 4),
  issue('github.com/me/app', 15, 'Keep the filter after a reload', 9, { state: 'In progress', category: 'started' }),
  issue('github.com/me/demo', 12, 'Document the logger options', 70, { assignee: undefined }),
  issue('gitlab.com/me/legacy', 12, 'Export dates in ISO 8601', 40),
]
const issuesOf = (origin?: string) => MOCK_ISSUES.filter((x) => origin && x.repo === originKey(origin))
// A ticket's view, as the tracker would give it (the line's mock reads it too, for factory.enqueue): with the edits
// made (mockTickets' edit and link), then those made elsewhere, as <DUCKDOCK_HOME>/duckdock-mock/tracker.json has them
// ({key: {title?, body?}}: a test's stand-in for someone else's write).
type MockEdit = { title?: string; body?: string; blockedBy?: Ticket[] }
const mockEdits = new Map<string, MockEdit>() // by ticketId
const edited = (v: TicketView, e: MockEdit) => {
  const id = ticketId(v.ticket)
  mockEdits.set(id, { ...mockEdits.get(id), ...e })
}
export const mockView = (key: string, origin?: string): TicketView => {
  let ext: { title?: string; body?: string } | undefined
  try {
    ext = JSON.parse(readFileSync(join(process.env.DUCKDOCK_HOME ?? '', 'duckdock-mock', 'tracker.json'), 'utf8'))[key]
  } catch {}
  const v = baseView(key, origin),
    e = { ...mockEdits.get(ticketId(v.ticket)), ...ext }
  return {
    ...v,
    ticket: { ...v.ticket, ...(e.title !== undefined && { title: e.title }) },
    ...(e.body !== undefined && { body: e.body }),
    ...(e.blockedBy && { blockedBy: e.blockedBy }),
  }
}
const baseView = (key: string, origin?: string): TicketView => {
  const own = issuesOf(origin).find((i) => i.key === key)
  if (own)
    return {
      ticket: own,
      body: 'Kind: code\n\n## Acceptance criteria\n- it works as the title says',
      comments: [],
      labels: ['good first issue'],
      reporter: 'Dana',
      createdAt: ago(90),
      // another repo's issue: opened on its site
      ...(own.repo === 'github.com/me/app'
        && key === 'GH-12' && {
          blockedBy: [{ ...issue('github.com/acme/core', 5, 'Publish the build number', 20), key: 'acme/core#5' }],
        }),
      fetchedAt: Date.now(),
    }
  // an epic a breakdown filled: not in the listing (not assigned), its children are
  if (key === 'ENG-150')
    return {
      ticket: ticket('ENG-150', 'Webhooks you can trust', 'In Progress', 'started', 30),
      body: 'Signed, rate-limited, retried webhooks.',
      comments: [],
      children: MOCK_TICKETS.slice(0, 2),
      fetchedAt: Date.now(),
    }
  // an epic whose tickets are all done: the line has nothing of it to put on
  if (key === 'ENG-149')
    return {
      ticket: ticket('ENG-149', 'Cookie hardening', 'In Progress', 'started', 53),
      body: 'The session cookie, hardened.',
      comments: [],
      children: [ticket('ENG-137', 'Harden the session cookie flags', 'Done', 'done', 52)],
      fetchedAt: Date.now(),
    }
  // done: the listing has it no more (open tickets only), its merged PR's card still reads it
  if (key === 'ENG-137')
    return {
      ticket: ticket('ENG-137', 'Harden the session cookie flags', 'Done', 'done', 52),
      body: 'Set `Secure`, `HttpOnly` and `SameSite=Lax` on the session cookie.',
      comments: [{ author: 'Dana', body: 'Shipped in #39.', createdAt: ago(50) }],
      fetchedAt: Date.now(),
    }
  const x = MOCK_TICKETS.find((t) => t.key === key)
  // a factory item's ticket the listing has not (another assignee's): its page reads it
  if (!x && /^ENG-16\d$/.test(key))
    return {
      ticket: ticket(key, 'Export the audit log', 'In Progress', 'started', 20),
      body: '## Acceptance criteria\n- [ ] the export has every column',
      comments: [],
      fetchedAt: Date.now(),
    }
  if (!x) throw new Error(`linear: no issue ${key}`)
  const body = `Kind: code\n\nUsers who sign in from a deep link land on \`/login\` again.\n\n- Repro: open \`/settings\` signed out\n- Expected: back to \`/settings\` after sign-in\n\n## Acceptance criteria\n- a deep link signed out lands back on its page after sign-in`
  return {
    ticket: x,
    body,
    priority: x.priority === 2 ? 'High' : 'Medium',
    labels: ['auth', 'web'],
    reporter: 'Dana',
    createdAt: ago(72),
    comments: [
      { author: 'Dana', body: 'Seen on Safari too.', createdAt: ago(30) },
      { author: 'Me', body: 'Looks like the `next` param is dropped.', createdAt: ago(3) },
    ],
    ...(key === 'ENG-151' && { blockedBy: [MOCK_TICKETS[0]!] }),
    ...(MOCK_TICKETS.slice(0, 2).includes(x) && { parent: 'ENG-150', parentTitle: 'Webhooks you can trust' }),
    fetchedAt: Date.now(),
  }
}
export const mockListed = () => MOCK_TICKETS // the listing, at once: a mock handler cannot wait
const MOCK_STATUSES: Status[] = [
  { id: 's1', name: 'Todo', category: 'todo' },
  { id: 's2', name: 'In Progress', category: 'started' },
  { id: 's3', name: 'Done', category: 'done' },
]
export const mockTickets = (): Tickets => ({
  list: async (origin?: string, q = '') => ({
    tickets: [...MOCK_TICKETS, ...issuesOf(origin)].filter((x) =>
      `${x.key} ${x.title}`.toLowerCase().includes(q.trim().toLowerCase()),
    ),
    fetchedAt: Date.now(),
  }),
  view: async (key: string, origin?: string) => mockView(key, origin),
  test: async (x) => ({
    user: 'Me (mock)',
    ...(TRACKER_SCOPE[kindOf(x)] && {
      parts: [
        { key: 'ENG', name: 'Engineering' },
        { key: 'API', name: 'Public API' },
      ],
    }),
  }),
  comment: async () => ({ id: 'mock' }),
  link: async (key: string, a: { blockedBy: string[]; relates: string[]; unlink: string[] }, origin?: string) => {
    const v = mockView(key, origin),
      on = (v.blockedBy ?? []).filter((x) => !a.unlink.includes(x.key)),
      add = a.blockedBy.filter((k) => !on.some((x) => x.key === k)).map((k) => baseView(k, origin).ticket)
    edited(v, { blockedBy: [...on, ...add] })
    return {}
  },
  edit: async (key: string, e: { title?: string; body?: string }, origin?: string) => (
    edited(mockView(key, origin), e),
    {}
  ),
  release: async (_key: string, version: string) => ({ version }),
  move: async (_key: string, to: 'started' | 'done') => ({ state: to === 'done' ? 'Done' : 'In Progress' }),
  statuses: async () => MOCK_STATUSES,
  moveTo: async (_key: string, status: string) => ({
    state: MOCK_STATUSES.find((x) => x.id === status)?.name ?? 'Todo',
  }),
  mappedRepo: () => true,
  mapped: () => true,
  create: async (items) => ({
    created: items.map((x, i) => ({
      ref: x.ref,
      key: `ENG-${200 + i}`,
      url: `https://linear.app/acme/issue/eng-${200 + i}`,
    })),
  }),
  clear() {},
})
