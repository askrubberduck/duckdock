// What a chat tells the human about: the one set of rules and texts for the desktop's notifications and serve --remote's
// pushes. Read from the chats' rows, which reach every client; a chat's events reach its subscribers alone.
import { type Lang, t } from '../i18n/index.ts'
import { CODEX_PLAN, midTurn, type Session } from '../protocol.ts'
import { type Client, type Key, key, wsLabel } from './types.ts'

export type Attention = 'approval' | 'question' | 'turn' | 'error' | 'message' // message: another chat's waits for Deliver

// What the rules compare, copied: the mock changes its rows in place. An ask by its seq: once the newest is answered, an
// older one shows again, and that is no new ask.
const markOf = (s: Session) => ({
  status: s.status,
  approval: s.approval?.seq ?? 0,
  question: s.question?.seq ?? 0,
  pending: s.pending ?? 0,
  plan: s.approval?.tool === CODEX_PLAN, // waits after its turn's end: its answer ends no turn
})

// fn: each thing that began in a chat's row. A snapshot (the first, a reconnect's) and a new chat are where it starts.
export function watchAttention(
  client: Pick<Client, 'hosts' | 'on'>,
  fn: (host: string, s: Session, kind: Attention) => void,
) {
  const marks = new Map<Key, ReturnType<typeof markOf>>()
  const start = (host?: string) => {
    for (const h of client.hosts())
      if (!host || h.name === host) for (const s of h.sessions) marks.set(key(h.name, s.id), markOf(s))
  }
  start()
  return client.on((u) => {
    if (u.type !== 'hosts') return
    if (!u.host || !u.change) return start(u.host)
    if ('removed' in u.change) return void marks.delete(key(u.host, u.change.removed))
    if (!('session' in u.change)) return
    const s = u.change.session,
      k = key(u.host, s.id),
      was = marks.get(k),
      now = markOf(s)
    marks.set(k, now)
    if (!was) return
    if (now.approval > was.approval) fn(u.host, s, 'approval')
    if (now.question > was.question) fn(u.host, s, 'question')
    if (midTurn(was.status) && !was.plan && now.status === 'idle') fn(u.host, s, 'turn')
    if (was.status !== 'error' && now.status === 'error') fn(u.host, s, 'error')
    if (now.pending > was.pending) fn(u.host, s, 'message')
  })
}

// What goes to a paired device: no waiting message, and a turn's end of the human's own chats alone.
export const pushes = (s: Pick<Session, 'kind' | 'parent'>, kind: Attention) =>
  kind === 'turn' ? s.kind === 'chat' && !s.parent : kind !== 'message'

// lang: other than the UI's (a push, per device). key: the chat that a click opens.
export function noteOf(host: string, s: Session, kind: Attention, lang?: Lang) {
  const where = [wsLabel(s.workspace), host !== 'local' && host].filter(Boolean).join(' · ')
  const text = t(`notify.${kind}`, kind === 'approval' ? { tool: s.approval?.tool ?? '' } : undefined, lang)
  return {
    title: `${s.title.trim() || s.id} · ${where}`,
    body: kind === 'turn' && s.said ? `${text}\n${s.said}` : text,
    key: key(host, s.id),
  }
}
