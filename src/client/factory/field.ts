// The Factory page's one field: what the human's words are (a ticket, a task, a question), what the factory does with
// them, and whose project they are for.
import { t } from '../../i18n/index.ts'
import { HostError, originKey } from '../../protocol.ts'
import { ISSUE_PREFIX, ownersOf, prefixOf } from '../../trackers/shared.ts'
import { peekLists } from '../scope.ts'
import { msg } from '../store.ts'
import type { Client } from '../types.ts'
import { doAct, enqueueAll } from './act.ts'
import type { ScreenProject } from './screen.ts'

// repo: an issue's own (its originKey), whose number it is. link: one that names no ticket, never a task by itself.
export type Field =
  | { is: 'ticket'; key: string; repo?: string }
  | { is: 'task'; title: string; body: string }
  | { is: 'question' }
  | { is: 'link' }
export type Given = Extract<Field, { is: 'ticket' | 'task' }>
const KEY = /^[a-z][a-z0-9]*-\d+$/i
// What a link names: GitLab's issue, GitHub's, or the key that a tracker's page has in its path or its query.
function linked(s: string): Field {
  const u = new URL(s),
    [, repo, lab, n] = /^(.+?)(\/-)?\/(?:issues|work_items)\/(\d+)\/?$/.exec(u.pathname) ?? []
  if (repo && n)
    return { is: 'ticket', key: `${ISSUE_PREFIX[lab ? 'gitlab' : 'github']}-${n}`, repo: originKey(u.origin + repo)! }
  const parts = u.pathname.split('/'),
    at = parts.findIndex((x) => x === 'issue' || x === 'browse'), // a title after it may look like a key
    key = [u.searchParams.get('selectedIssue') ?? '', ...parts.slice(at + 1)].find((x) => KEY.test(x))
  return key ? { is: 'ticket', key: key.toUpperCase() } : { is: 'link' }
}
export function fieldOf(text: string): Field | null {
  const s = text.trim()
  if (!s) return null
  if (KEY.test(s)) return { is: 'ticket', key: s.toUpperCase() }
  if (/^https?:\/\/\S+$/i.test(s) && URL.canParse(s)) return linked(s)
  if (s.endsWith('?')) return { is: 'question' }
  const [title = '', ...rest] = s.split('\n')
  return { is: 'task', title: title.trim(), body: rest.join('\n').trim() }
}
export const fieldVerb = (f: Field | null) => t(f?.is === 'question' ? 'factory.chat.send' : 'factory.page.take')
export const fieldHint = (f: Field | null) =>
  !f ? '' : f.is === 'ticket' ? t('factory.page.hint.ticket', { key: f.key }) : t(`factory.page.hint.${f.is}`)

// The projects that the words may be for, among those with a factory: one is taken, several are asked about. A ticket is
// for the one that has it already, else for those whose tickets have its prefix.
export function fieldFor(f: Given, projects: readonly ScreenProject[]): readonly ScreenProject[] {
  const on = projects.filter((p) => p.config)
  if (f.is === 'ticket' && f.repo) return on.filter((p) => p.origin && originKey(p.origin) === f.repo)
  if (f.is !== 'ticket' || on.length < 2) return on
  const mine = on.filter((p) => p.items.some((i) => i.key === f.key))
  if (mine.length) return mine
  const { tickets, repos } = peekLists(),
    like = (key: string) => prefixOf(key) === prefixOf(f.key)
  const near = on.filter(
    (p) =>
      p.items.some((i) => i.url && like(i.key))
      || (p.origin
        && ((tickets[p.origin]?.tickets ?? []).some((x) => like(x.key))
          || ownersOf(repos, originKey(p.origin), f.key).length > 0)),
  )
  return near.length ? near : on
}
// The tickets made of a task that the factory has not taken yet, by its words: a second press never makes another.
const made = new Map<string, Promise<string>>()
// Gives the factory a ticket, or a task that becomes one first. create: the frontend's own way to the tracker, and the
// new ticket's key.
export async function giveTask(
  call: Client['call'],
  f: Given,
  p: ScreenProject,
  create: (d: { title: string; body: string }, origin: string) => Promise<string>,
): Promise<string> {
  if (f.is === 'ticket') {
    await take(call, p, f.key)
    // one made of a task before: those words are a new task again
    for (const [id, ticket] of made) void ticket.then((key) => key === f.key && made.delete(id)).catch(() => {})
    return f.key
  }
  const { origin } = p
  if (!origin) throw new HostError('refused', t('factory.page.noTracker', { name: p.name }))
  const id = JSON.stringify([p.host, p.id, f.title, f.body]),
    ticket = made.get(id) ?? create({ title: f.title, body: f.body }, origin)
  made.set(id, ticket)
  const key = await ticket.catch((e: unknown) => {
    made.delete(id)
    throw e
  })
  await take(call, p, key).catch((e: unknown) => {
    throw new Error(t('factory.page.notTaken', { key, why: msg(e) }))
  })
  made.delete(id)
  return key
}
async function take(call: Client['call'], p: ScreenProject, key: string): Promise<string> {
  const at = p.items.find((i) => i.key === key)
  // one that it put off: the human's word lets it go
  if (at?.phase === 'deferred') await doAct(call, p.host, at, { do: 'go' })
  else await enqueueAll(call, p.host, p.id, [key])
  return key
}
