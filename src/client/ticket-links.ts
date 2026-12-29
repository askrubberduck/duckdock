// A ticket key in chat text as a link (DD-177), the app's and the TUI's: which keys link and what they show, read off
// the ticket listings the clients already load (the lists domain, loadTickets) and the trackers' repo map; nothing is
// fetched per key.
import { createContext, createElement, useContext, type ReactNode } from 'react'

import { originKey } from '../protocol.ts'
import {
  configured,
  kindOf,
  prefixOf,
  ticketAt,
  ticketId,
  ticketIn,
  ticketPrefixes,
  TRACKER_NAME,
  trackerName,
  type Ticket,
  type TicketAt,
  type Tracker,
  type Trackers,
  type TrackersView,
} from '../tickets-shared.ts'
import { peekLists, scope, useDomainValue } from './scope.ts'

// A key in text: DD-151 or #DD-151, upper case; none before a "…", where a cut row may have lost digits. TICKET_KEY: a whole string that is one.
const KEY_IN_TEXT = /#?\b([A-Z][A-Z0-9]*-\d+)\b(?!…)/g
export const TICKET_KEY = /^[A-Z][A-Z0-9]*-\d+$/
// No prose: a fenced block (to its fence or the end), an indented block (after a blank line), inline code (within a
// paragraph), a markdown link, an autolink, a URL with a scheme, www. or a host's path (linear.app/acme/ENG-12).
const NOT_PROSE = new RegExp(
  [
    /^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1[ \t]*$|(?![\s\S]))/,
    /^(?<!\S[^\n]*\n)(?: {4}|\t)[^\n]*(?:\n(?: {4}|\t)[^\n]*)*/, // ^: a line's start (m), after a blank line or the text's
    // to the next backtick run, closed only by one as long; \2: its group in the whole
    { source: '(?<!`)(`+)(?:(?!\\n[ \\t]*\\n)[^`])+\\2(?!`)' },
    /\[[^\]\n]*\]\([^)\s]*\)/,
    /<[^>\s]+>/,
    /\bhttps?:\/\/\S+|\bwww\.\S+|(?<![\w-])[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\/\S*/, // one start per run: linear
  ]
    .map((r) => r.source)
    .join('|'),
  'gm',
)

// The Linear teams and Jira projects mapped to repos (Trackers.repos, the lists domain's repos): their keys link with
// no ticket listed. The app sets it from trackers.get and each trackers.set, the TUI from trackers.json.
// Each tracker's name goes with them (trackerLabel).
export const setTrackers = (c: TrackersView | Trackers) => {
  void scope.emit('lists.repos', c.repos ?? {}).catch(() => {})
  void scope.emit('lists.names', Object.fromEntries(configured(c).map((x) => [x, trackerName(c, x)]))).catch(() => {})
}
export const trackerLabel = (x: Tracker) => peekLists().names[x] ?? TRACKER_NAME[kindOf(x)]

// The index below is built once per listings and map: the domain replaces each on a change.
type Lists = ReturnType<typeof peekLists>
let index:
  | { tickets: Lists['tickets']; repos: Lists['repos']; byId: Map<string, Ticket>; prefixes: Set<string> }
  | undefined
function indexed() {
  const { tickets, repos } = peekLists()
  if (index?.tickets !== tickets || index.repos !== repos) {
    const byId = new Map<string, Ticket>()
    for (const l of Object.values(tickets))
      for (const x of l.tickets) if (!byId.has(ticketId(x))) byId.set(ticketId(x), x)
    index = { tickets, repos, byId, prefixes: ticketPrefixes(byId.values(), repos) }
  }
  return index
}

// ticket: the listed one (its title, status, tracker); absent: its prefix is a tracker's, the ticket is not listed.
// id: ticketId's, what opens it.
export interface TicketRef {
  key: string
  id: string
  ticket?: Ticket
}
// The id of the ticket a project's text, chat or factory item calls key (origin: Project.approvedOrigin). of: the ticket
// that the text is of or that a workspace links; a key with its prefix is on its tracker, whatever the repo maps now.
export function ticketIdIn(key: string, origin: string | null | undefined, of?: TicketAt | null): string {
  const { tickets, repos, byId } = indexed(),
    repo = originKey(origin ?? ''),
    listed = origin ? tickets[origin]?.tickets : undefined
  return ticketId(
    of?.tracker && prefixOf(of.key) === prefixOf(key)
      ? ticketAt(key, of.tracker, repo)
      : ticketIn(key, repo, repos, listed, byId.values()),
  )
}
// A key links only with a prefix the connected trackers use (ticketPrefixes): SHA-256 and UTF-8 do not. origin: the
// project's the text is in; of: as ticketIdIn's.
export function ticketRef(key: string, origin?: string | null, of?: TicketAt): TicketRef | undefined {
  const { byId, prefixes } = indexed(),
    id = ticketIdIn(key, origin, of),
    ticket = byId.get(id)
  return ticket ? { key, id, ticket } : prefixes.has(prefixOf(key)) ? { key, id } : undefined
}

// The text cut at its keys that link (known: ticketRef, or a board's own); raw: as written (#DD-1 keeps its #). Code,
// links and URLs stay text, each a string of its own (md.ts ticketMd links a URL in inline code).
type TicketSpan = string | { raw: string; ref: TicketRef }
export function ticketSpans(
  text: string,
  known: (key: string) => TicketRef | undefined = (k) => ticketRef(k),
): TicketSpan[] {
  if (!/[A-Z]-\d|`/.test(text)) return [text]
  const out: TicketSpan[] = []
  let at = 0
  const prose = (to: number) => {
    const s = text.slice(at, to)
    let from = 0
    for (const m of s.matchAll(KEY_IN_TEXT)) {
      const ref = known(m[1]!)
      if (!ref) continue
      if (m.index > from) out.push(s.slice(from, m.index))
      out.push({ raw: m[0], ref })
      from = m.index + m[0].length
    }
    if (from < s.length) out.push(s.slice(from))
  }
  for (const m of text.matchAll(NOT_PROSE)) {
    prose(m.index)
    out.push(m[0])
    at = m.index + m[0].length
  }
  prose(text.length)
  return out
}

// One subscription for a transcript: its ticket texts re-render when a listing or the map lands (a key may link now),
// not on every change. Outside one, a text links by what is there when it renders.
const Seen = createContext<unknown>(undefined)
const seenOf = (s: Lists) => [s.tickets, s.repos] // one function: eddy keeps an equal value only for the same selector
export const TicketsSeen = ({ children }: { children: ReactNode }) =>
  createElement(Seen.Provider, { value: useDomainValue('lists', seenOf) }, children)
export const useTicketsSeen = () => useContext(Seen)
