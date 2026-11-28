// A ticket key in chat text as a link (DD-177), the app's and the TUI's: which keys link and what they show, read off
// the ticket listings the clients already load (the lists domain, loadTickets) and the trackers' repo map; nothing is
// fetched per key.
import { createContext, createElement, useContext, useSyncExternalStore, type ReactNode } from 'react'

import { prefixOf, ticketPrefixes, type RepoMap, type Ticket } from '../tickets-shared.ts'
import { peekLists } from './scope.ts'
import { bump, state, subscribe } from './store.ts'

// A key in text: DD-151 or #DD-151, upper case. TICKET_KEY: a whole string that is one.
export const KEY_IN_TEXT = /#?\b([A-Z][A-Z0-9]*-\d+)\b/g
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

// The Linear teams and Jira projects mapped to repos (Trackers.repos, state.trackerRepos): their keys link with no
// ticket listed. The app sets it from trackers.get and each trackers.set, the TUI from trackers.json.
let reposAt = 0
export function setTicketRepos(r: Record<string, RepoMap>) {
  ;((state.trackerRepos = r), reposAt++, bump('lists'))
}

// What the listings and the map are now; the index below is built once per one.
const stamp = () =>
  `${reposAt}:${Object.values(peekLists().tickets)
    .map((l) => l.fetchedAt)
    .join()}`
let index: { at: string; byKey: Map<string, Ticket>; prefixes: Set<string> } | undefined
function indexed() {
  const at = stamp()
  if (index?.at !== at) {
    const byKey = new Map<string, Ticket>()
    for (const l of Object.values(peekLists().tickets))
      for (const x of l.tickets) if (!byKey.has(x.key)) byKey.set(x.key, x)
    index = { at, byKey, prefixes: ticketPrefixes(byKey.values(), state.trackerRepos) }
  }
  return index
}

// ticket: the listed one (its title, status, tracker); absent: its prefix is a tracker's, the ticket is not listed.
export interface TicketRef {
  key: string
  ticket?: Ticket
}
// A key links only with a prefix the connected trackers use (ticketPrefixes): SHA-256 and UTF-8 do not.
export function ticketRef(key: string): TicketRef | undefined {
  const { byKey, prefixes } = indexed(),
    ticket = byKey.get(key)
  return ticket ? { key, ticket } : prefixes.has(prefixOf(key)) ? { key } : undefined
}

// The text cut at its keys that link (known: ticketRef, or a board's own); raw: as written (#DD-1 keeps its #). Code,
// links and URLs stay text, each a string of its own (md.ts ticketMd links a URL in inline code).
export type TicketSpan = string | { raw: string; ref: TicketRef }
export function ticketSpans(text: string, known: (key: string) => TicketRef | undefined = ticketRef): TicketSpan[] {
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

// One store subscription for a transcript: its ticket texts re-render when a listing or the map lands (a key may link
// now), not on every store change. Outside one, a text links by what is there when it renders.
const Seen = createContext('')
export const TicketsSeen = ({ children }: { children: ReactNode }) =>
  createElement(Seen.Provider, { value: useSyncExternalStore(subscribe, stamp, stamp) }, children)
export const useTicketsSeen = () => useContext(Seen)
