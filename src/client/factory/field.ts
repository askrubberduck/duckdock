// The Factory page's one field: what the human's words are (a ticket, a task, a question), what the factory does with
// them, and whose project they are for.
import { t } from '../../i18n/index.ts'
import { HostError, originKey } from '../../protocol.ts'
import { ownersOf, prefixOf } from '../../trackers/shared.ts'
import { peekLists } from '../scope.ts'
import type { Client } from '../types.ts'
import { doAct, enqueueAll } from './act.ts'
import type { ScreenProject } from './screen.ts'

export type Field = { is: 'ticket'; key: string } | { is: 'task'; title: string; body: string } | { is: 'question' }
// A key alone, or a link to a ticket.
const KEY = /^(?:https?:\/\/\S*\/)?([a-z][a-z0-9]*-\d+)(?:[/?#]\S*)?$/i
export function fieldOf(text: string): Field | null {
  const s = text.trim()
  if (!s) return null
  const key = KEY.exec(s)?.[1]
  if (key) return { is: 'ticket', key: key.toUpperCase() }
  if (s.endsWith('?')) return { is: 'question' }
  const [title = '', ...rest] = s.split('\n')
  return { is: 'task', title: title.trim(), body: rest.join('\n').trim() }
}
export const fieldVerb = (f: Field | null) => t(f?.is === 'question' ? 'factory.chat.send' : 'factory.page.take')
export const fieldHint = (f: Field | null) =>
  !f
    ? ''
    : f.is === 'ticket'
      ? t('factory.page.hint.ticket', { key: f.key })
      : t(f.is === 'question' ? 'factory.page.hint.question' : 'factory.page.hint.task')

// The projects that the words may be for, among those with a factory: one is taken, several are asked about. A ticket is
// for the one that has it already, else for those whose tickets have its prefix.
export function fieldFor(f: Field, projects: readonly ScreenProject[]): readonly ScreenProject[] {
  const on = projects.filter((p) => p.config)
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
// Gives the factory a ticket, or a task that becomes one first. create: the frontend's own way to the tracker, and the
// new ticket's key.
export async function giveTask(
  call: Client['call'],
  f: Exclude<Field, { is: 'question' }>,
  p: ScreenProject,
  create: (d: { title: string; body: string }, origin: string) => Promise<string>,
): Promise<string> {
  let key = f.is === 'ticket' ? f.key : ''
  if (f.is === 'task') {
    if (!p.origin) throw new HostError('refused', t('factory.page.noTracker', { name: p.name }))
    key = await create({ title: f.title, body: f.body }, p.origin)
  }
  const at = p.items.find((i) => i.key === key)
  // one that it put off: the human's word lets it go
  if (at?.phase === 'deferred') await doAct(call, p.host, at, { do: 'go' })
  else await enqueueAll(call, p.host, p.id, [key])
  return key
}
