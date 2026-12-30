// The way from duckdock to its GitHub: a bug or an idea as an issue form (.github/ISSUE_TEMPLATE), a question as a
// discussion. duckdock sends nothing itself: it opens the page, and the human reads, writes and submits there.
import { VERSION } from '../protocol.ts'
import type { HostState } from './types.ts'

export const REPO = 'https://github.com/askrubberduck/duckdock'
export const FEEDBACK = ['bug', 'idea', 'question'] as const
export type Feedback = (typeof FEEDBACK)[number]

// client: an option of bug.yml's list. host: the open chat's. The issue is public, so of a host only its platform goes
// in: never a name, a path or a text of an error.
export function feedbackUrl(
  kind: Feedback,
  o: { client: 'Desktop app' | 'TUI' | 'Web UI' | 'Phone'; hosts: readonly HostState[]; host?: string },
) {
  if (kind === 'question') return `${REPO}/discussions/new?category=q-a`
  if (kind === 'idea') return `${REPO}/issues/new?template=idea.yml`
  const on = (name?: string) => o.hosts.find((h) => h.name === name)?.platform
  const own = on('local'),
    far = o.host === 'local' ? undefined : on(o.host)
  const q = new URLSearchParams({ template: 'bug.yml', version: VERSION, client: o.client })
  const systems = [own, far && `host: ${far}`].filter(Boolean).join('; ')
  if (systems) q.set('systems', systems)
  return `${REPO}/issues/new?${q}`
}
