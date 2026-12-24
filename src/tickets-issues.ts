// What the issue trackers share (tickets-github.ts, tickets-gitlab.ts): an issue has no status but open and closed, so
// under way is a label, and its number is its repo's alone, so a port serves the one repo of its call (Project.origin).
import { originKey } from './protocol.ts'
import { ISSUE_PREFIX, ticketAt, type Category, type Status, type Ticket, type IssueTracker } from './tickets-shared.ts'

export const IN_PROGRESS = 'in progress' // the label's name; read in any case

// The repo's path on the tracker's site, undefined: the origin is another server's.
export function repoOn(site: string, origin: string | null | undefined): string | undefined {
  const key = origin && originKey(origin),
    host = `${new URL(site).hostname}/`
  return key && key.startsWith(host) ? key.slice(host.length) : undefined
}

// The path of a port's URL as gh and glab take it: under the API's root.
export const apiPath = (url: string) => {
  const u = new URL(url)
  return u.pathname.replace(/^\/api\/v[34](?=\/)/, '') + u.search
}

// By id, as statuses lists them and setStatus takes them; type: what move('started' | 'done') wants.
export const ISSUE_STATUS = {
  open: { id: 'open', name: 'Open', category: 'todo', type: 'open' },
  started: { id: 'started', name: 'In progress', category: 'started', type: 'started' },
  done: { id: 'done', name: 'Closed', category: 'done', type: 'done' },
  not_planned: { id: 'not_planned', name: 'Not planned', category: 'canceled', type: 'canceled' },
} as const satisfies Record<string, Status & { type: string }>
type IssueStatus = keyof typeof ISSUE_STATUS
export const issueStatus = (id: string): IssueStatus => {
  if (Object.hasOwn(ISSUE_STATUS, id)) return id as IssueStatus // checked: tsc does not narrow a string by hasOwn
  throw new Error(`no status ${id}`)
}
export const issueState = (s: IssueStatus): { state: string; category: Category } => ({
  state: ISSUE_STATUS[s].name,
  category: ISSUE_STATUS[s].category,
})
export const progressLabels = (labels: readonly string[]) => labels.filter((x) => x.toLowerCase() === IN_PROGRESS)

// One tracker's keys in one repo. path: the repo's, undefined on another server.
export function issueKeys(tracker: IssueTracker, site: string, path: string | undefined) {
  const host = new URL(site).hostname,
    prefix = `${ISSUE_PREFIX[tracker]}-`,
    moved = (to: string) => new Error(`${tracker}: moved to ${to}: set the project's origin to it`),
    none = (key: string, why = 'no issue') => Object.assign(new Error(`${tracker}: ${why} ${key}`), { absent: true })
  const repo = () => {
    if (!path) throw new Error(`${tracker}: this project is not on ${host}`)
    return path
  }
  return {
    none,
    repo,
    // What the server answered for this repo is this repo's: gh and glab follow a moved one's redirect.
    own<I>(i: I, of: (i: I) => string, url: (i: I) => string): I {
      if (of(i).toLowerCase() !== repo()) throw moved(url(i))
      return i
    },
    // The issue's number; a key of another tracker, or a project on another server, has none here.
    num(key: string): string {
      if (!path || !key.startsWith(prefix)) throw none(key)
      return key.slice(prefix.length)
    },
    // An issue's key and repo by its number and its own repo's path: another repo's is owner/repo#5, never this one's GH-5.
    at(n: number, of: string): Pick<Ticket, 'key' | 'repo'> {
      const own = of.toLowerCase()
      return own === path
        ? ticketAt(prefix + n, tracker, `${host}/${own}`)
        : { key: `${of}#${n}`, repo: `${host}/${own}` }
    },
  }
}

// A listing's pages in turn, till a short one or three.
export async function pages<T>(read: (page: number) => Promise<T[]>): Promise<T[]> {
  const out: T[] = []
  for (let p = 1; p <= 3; p++) {
    const got = await read(p)
    out.push(...got)
    if (got.length < 100) break
  }
  return out
}
