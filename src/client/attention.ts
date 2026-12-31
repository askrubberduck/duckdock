// What a chat or a terminal tells the human about: the one set of rules and texts for the desktop's notifications and
// serve --remote's pushes. Read from the chats' rows, which reach every client; a chat's events reach its subscribers alone.
import { type Lang, t } from '../i18n/index.ts'
import { type HostTerm, ownChat, restOf, type Session, watchRest } from '../protocol.ts'
import { programWord, type Said, termLabel } from './look.ts'
import { shellPane } from './spaces.ts'
import { type Client, type Key, key, wsLabel } from './types.ts'

// message: another chat's waits for Deliver; back: a snoozed chat is back at its term
export type Attention = 'approval' | 'question' | 'turn' | 'error' | 'message' | 'back'

// What the rules compare, copied: the mock changes its rows in place. An ask by its seq: once the newest is answered, an
// older one shows again, and that is no new ask.
const markOf = (s: Session) => ({
  approval: s.approval?.seq ?? 0,
  question: s.question?.seq ?? 0,
  asking: s.asking?.by === 'human',
  pending: s.pending ?? 0,
  back: s.back ?? 0,
})

// A chat of the human's, a subchat among them. A factory chat (kind not chat) is the line's: Needs you covers the human's step.
const yours = (s: Session) => s.kind === 'chat'

// The notifications switch that a kind goes by: a question, a message and a chat back at its term by the approvals'.
export const switchOf = (kind: Attention) =>
  kind === 'question' || kind === 'message' || kind === 'back' ? 'approval' : kind
// A snoozed chat says nothing till its term but what brings it back (protocol/away.ts backBy).
const silent = (s: Session, kind: Attention) => s.away?.until !== undefined && (kind === 'turn' || kind === 'message')
// A reply after the seen seq, or a message waiting for the human.
export const unread = (s: Session | undefined, seen = 0) => !!s?.pending || (s?.replySeq ?? 0) > seen

// tell: each thing that began in a chat's row. A snapshot (the first, a reconnect's) and a new chat are where it starts.
export function watchAttention(
  client: Pick<Client, 'hosts' | 'on'>,
  tell: (host: string, s: Session, kind: Attention) => void,
) {
  const fn: typeof tell = (host, s, kind) => void (silent(s, kind) || tell(host, s, kind))
  const marks = new Map<Key, ReturnType<typeof markOf>>(),
    rests = watchRest<Key>((k, s, to) => fn(k.slice(0, -s.id.length - 1), s, to))
  const start = (host?: string) => {
    for (const h of client.hosts())
      if (!host || h.name === host)
        for (const s of h.sessions) {
          const k = key(h.name, s.id)
          marks.set(k, markOf(s))
          rests.start(k, s)
        }
  }
  start()
  return client.on((u) => {
    if (u.type !== 'hosts') return
    if (!u.host || !u.change) return start(u.host)
    if ('removed' in u.change) {
      const k = key(u.host, u.change.removed)
      marks.delete(k)
      return rests.drop(k)
    }
    if (!('session' in u.change)) return
    const s = u.change.session,
      k = key(u.host, s.id),
      was = marks.get(k),
      now = markOf(s)
    marks.set(k, now)
    if (!was) return rests.see(k, s)
    if (yours(s) && now.approval > was.approval) fn(u.host, s, 'approval')
    if (yours(s) && now.question > was.question) fn(u.host, s, 'question')
    if (ownChat(s) && now.asking && !was.asking) fn(u.host, s, 'question')
    rests.see(k, s)
    if (now.pending > was.pending) fn(u.host, s, 'message')
    if (now.back > was.back) fn(u.host, s, 'back')
  })
}

// What a chat waits for now, the most urgent first: what a push held for the human says once it goes.
export function attentionOf(s: Session): Exclude<Attention, 'message'> | undefined {
  if (s.away) return // a new ask brings it back first
  if (yours(s) && s.approval) return 'approval'
  if ((yours(s) && s.question) || (ownChat(s) && s.asking?.by === 'human')) return 'question'
  return s.back ? 'back' : ownChat(s) ? restOf(s) : undefined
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

// What a terminal's program says to the human now: its notification till seen, else its status; done and error go once
// seen too. seen: when its last seen call was (the seen marks, by its pane).
export function termSaid({ status, call }: HostTerm, seen = 0): Said | undefined {
  const fresh = !!call && call.at > seen
  if (call?.note && fresh && status?.state !== 'error') return { state: 'note' }
  return call && !fresh && (status?.state === 'done' || status?.state === 'error') ? undefined : status
}

export type TermCall = { host: string; row: HostTerm; terms: HostTerm[] } // terms: its host's
// The notifications switch that a terminal's call goes by, as a chat's: it waits, it is done, it failed.
export const callSwitch = ({ row: { status, call } }: TermCall) =>
  switchOf(call?.note || status?.state === 'blocked' ? 'approval' : status?.state === 'error' ? 'error' : 'turn')

// fn: each call of a terminal that began while its host was up here. read: the host's list, asked as the host comes and
// each time it says that a program said something new. last: each terminal's row as last read.
export function watchCalls(
  client: Pick<Client, 'hosts' | 'on'>,
  read: (host: string) => Promise<HostTerm[]>,
  fn: (pane: string, x: TermCall) => void,
) {
  const last = new Map<string, TermCall>(),
    known = new Set<string>() // hosts whose first list came: those calls are where it starts
  const reads = new Map<string, Promise<void>>() // by host, one after another: an older list never lands last
  const look = (host: string) => {
    const next = (reads.get(host) ?? Promise.resolve()).then(() => lookNow(host))
    reads.set(host, next)
  }
  const lookNow = async (host: string) => {
    const terms = await read(host).catch(() => undefined) // no terminals for this client, or its link dropped: none
    if (!terms) return
    const first = !known.has(host)
    known.add(host)
    const was = new Map(last)
    for (const [k, x] of was) if (x.host === host) last.delete(k)
    for (const row of terms) {
      const pane = shellPane(host, row),
        x = { host, row, terms }
      last.set(pane, x)
      if (!first && (row.call?.at ?? 0) > (was.get(pane)?.row.call?.at ?? 0)) fn(pane, x)
    }
  }
  const up = new Set<string>()
  const start = () => {
    const now = client.hosts().flatMap((h) => (h.connected ? [h.name] : []))
    for (const h of up) if (!now.includes(h)) (up.delete(h), known.delete(h))
    for (const h of now) if (!up.has(h)) (up.add(h), look(h))
  }
  start()
  const off = client.on((u) => {
    if (u.type === 'terms') look(u.host)
    else if (u.type === 'hosts' && !u.change) start()
  })
  // again: a host's list read now
  return { last, off, again: (host: string) => (look(host), reads.get(host)!) }
}

// Never the program's own words: they may hold a secret. key: its pane.
export function noteOfCall(pane: string, { host, row, terms }: TermCall, lang?: Lang) {
  return {
    title: [
      termLabel(
        terms.filter((x) => x.workspace === row.workspace),
        row,
      ),
      host !== 'local' && host,
    ]
      .filter(Boolean)
      .join(' · '),
    body: programWord(row.call?.note ? { state: 'note' } : row.status, lang),
    key: pane,
  }
}
