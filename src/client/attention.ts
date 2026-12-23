// What a chat tells the human about: the one set of rules and texts for the desktop's notifications and serve --remote's
// pushes. Read from the chats' rows, which reach every client; a chat's events reach its subscribers alone.
import { type Lang, t } from '../i18n/index.ts'
import { CODEX_PLAN, midTurn, settled, type Session } from '../protocol.ts'
import { type Client, type Key, key, wsLabel } from './types.ts'

export type Attention = 'approval' | 'question' | 'turn' | 'error' | 'message' // message: another chat's waits for Deliver

// What the rules compare, copied: the mock changes its rows in place. An ask by its seq: once the newest is answered, an
// older one shows again, and that is no new ask.
const markOf = (s: Session) => ({
  status: s.status,
  approval: s.approval?.seq ?? 0,
  question: s.question?.seq ?? 0,
  asking: s.asking?.by === 'human',
  pending: s.pending ?? 0,
  bg: s.bg ?? 0,
  plan: s.approval?.tool === CODEX_PLAN, // waits after its turn's end: its answer ends no turn
})

// A chat of the human's, a subchat among them. A factory chat (kind not chat) is the line's: Needs you covers the human's step.
const yours = (s: Session) => s.kind === 'chat'
// A turn's end calls the human for their own chats alone: a subchat's goes to its parent, a factory chat's to the line.
const own = (s: Session) => yours(s) && !s.parent
// How a chat with no turn and no background work rests.
const rest = (s: Pick<Session, 'status' | 'bg'>) =>
  !settled(s.status) || s.bg ? undefined : s.status === 'error' ? 'error' : 'turn'

// Its background work over, the agent may start a turn on what that gave: it shows once the model answers. The chat
// rests only if none came within this.
export const WAKE_MS = 30_000

// The notifications switch that a kind goes by: a question and a message by the approvals'.
export const switchOf = (kind: Attention) => (kind === 'question' || kind === 'message' ? 'approval' : kind)
// A reply after the seen seq, or a message waiting for the human.
export const unread = (s: Session | undefined, seen = 0) => !!s?.pending || (s?.replySeq ?? 0) > seen

// fn: each thing that began in a chat's row. A snapshot (the first, a reconnect's) and a new chat are where it starts.
export function watchAttention(
  client: Pick<Client, 'hosts' | 'on'>,
  fn: (host: string, s: Session, kind: Attention) => void,
) {
  const marks = new Map<Key, ReturnType<typeof markOf>>(),
    turns = new Map<Key, number>() // rows seen mid-turn: a turn came meanwhile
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
    if (midTurn(now.status)) turns.set(k, (turns.get(k) ?? 0) + 1)
    if (!was) return
    if (yours(s) && now.approval > was.approval) fn(u.host, s, 'approval')
    if (yours(s) && now.question > was.question) fn(u.host, s, 'question')
    if (own(s) && now.asking && !was.asking) fn(u.host, s, 'question')
    const to = rest(now)
    if (own(s) && !was.plan && to) {
      if (midTurn(was.status) || (to === 'error' && was.status !== 'error')) fn(u.host, s, to)
      else if (was.bg && settled(was.status)) {
        const turn = turns.get(k)
        setTimeout(() => {
          if (turns.get(k) === turn && marks.has(k) && rest(marks.get(k)!) === to) fn(u.host!, s, to)
        }, WAKE_MS)
      }
    }
    if (now.pending > was.pending) fn(u.host, s, 'message')
  })
}

// What a chat waits for now, the most urgent first: what a push held for the human says once it goes.
export function attentionOf(s: Session): Exclude<Attention, 'message'> | undefined {
  if (yours(s) && s.approval) return 'approval'
  if ((yours(s) && s.question) || (own(s) && s.asking?.by === 'human')) return 'question'
  return own(s) ? rest(s) : undefined
}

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
