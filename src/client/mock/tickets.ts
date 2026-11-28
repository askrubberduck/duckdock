import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Status, Ticket, TicketView } from '../../tickets-shared.ts'
import type { Tickets } from '../../tickets.ts'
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
// A ticket's view, as the tracker would give it (the line's mock reads it too, for factory.enqueue): with the edits
// made (mockTickets' edit and link), then those made elsewhere, as <DUCKDOCK_HOME>/duckdock-mock/tracker.json has them
// ({key: {title?, body?}}: a test's stand-in for someone else's write).
const mockEdits = new Map<string, { title?: string; body?: string; blockedBy?: Ticket[] }>()
export const mockView = (key: string): TicketView => {
  let ext: { title?: string; body?: string } | undefined
  try {
    ext = JSON.parse(readFileSync(join(process.env.DUCKDOCK_HOME ?? '', 'duckdock-mock', 'tracker.json'), 'utf8'))[key]
  } catch {}
  const e = { ...mockEdits.get(key), ...ext },
    v = baseView(key)
  return {
    ...v,
    ticket: { ...v.ticket, ...(e.title !== undefined && { title: e.title }) },
    ...(e.body !== undefined && { body: e.body }),
    ...(e.blockedBy && { blockedBy: e.blockedBy }),
  }
}
const baseView = (key: string): TicketView => {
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
  list: async (_origin?: string, q = '') => ({
    tickets: MOCK_TICKETS.filter((x) => `${x.key} ${x.title}`.toLowerCase().includes(q.trim().toLowerCase())),
    fetchedAt: Date.now(),
  }),
  view: async (key: string) => mockView(key),
  test: async () => ({ user: 'Me (mock)' }),
  comment: async () => ({ id: 'mock' }),
  link: async (key: string, a: { blockedBy: string[]; relates: string[]; unlink: string[] }) => {
    const on = (mockView(key).blockedBy ?? []).filter((x) => !a.unlink.includes(x.key))
    const add = a.blockedBy.filter((k) => !on.some((x) => x.key === k)).map((k) => baseView(k).ticket)
    mockEdits.set(key, { ...mockEdits.get(key), blockedBy: [...on, ...add] })
    return {}
  },
  edit: async (key: string, e: { title?: string; body?: string }) => (
    mockEdits.set(key, { ...mockEdits.get(key), ...e }),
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
