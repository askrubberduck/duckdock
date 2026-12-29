// The owner's own ticket edit (the app's ticket page, the TUI's e and l): the description split into its Kind line, its
// Acceptance criteria and the rest, put back together, and the save: nothing written when the tracker's copy changed
// since the edit opened (what changed instead), else one edit for title and description, a move for the status and a
// link per link change. The owner's: no approval asked (an agent's ticket_edit asks).
import { FACTORY_KINDS, type FactorySettings } from '../../protocol.ts'
import { acceptanceOf, kindOfBody, otherRepo, type Tracker, type TicketView } from '../../trackers/shared.ts'

// The kinds to pick: the built-in ones, then the project's own.
export const kindsFor = (c?: FactorySettings) => [
  ...FACTORY_KINDS,
  ...Object.keys(c?.kinds ?? {})
    .filter((k) => !(FACTORY_KINDS as readonly string[]).includes(k))
    .sort(),
]

const KIND = /^Kind:[ \t]*(\S+)[ \t]*$/,
  FENCE = /^[ \t]*(```|~~~)/
const HEAD = /^\s*(#+\s*)?(\*\*|__)?acceptance criteria\s*:?\s*(\*\*|__)?\s*:?\s*$/i

// The description's lines, its first Kind line (kindAt) and its criteria section ([at, end): the heading to its list's
// end as acceptanceOf reads it, blank lines after it not its own), outside fenced code both; -1: none.
function parse(body: string) {
  const lines = body.split('\n')
  let fence = '',
    kindAt = -1,
    at = -1,
    end = -1
  for (const [i, l] of lines.entries()) {
    const f = FENCE.exec(l)?.[1]
    if (f && (!fence || fence === f)) {
      fence = fence ? '' : f
      continue
    }
    if (fence) continue
    if (kindAt < 0 && KIND.test(l)) kindAt = i
    if (at < 0 && HEAD.test(l)) at = i
  }
  if (at >= 0) {
    let items = 0
    for (end = at + 1; end < lines.length; end++) {
      const l = lines[end]!
      if (/^\s*#/.test(l) || /^\s*(\*\*|__).+(\*\*|__):?\s*$/.test(l)) break
      if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(l)) items++
      else if (items && l.trim() && !/^\s/.test(l)) break
    }
    while (end > at + 1 && !lines[end - 1]!.trim()) end--
  }
  return { lines, kindAt, at, end }
}
// The description for a view that shows these criteria apart: less its section, unless that says more than they do
// (an introduction, an item of several lines).
export function textLess(body: string, crits: readonly string[]): string {
  const { lines, at, end } = parse(body)
  const plain = lines.slice(at + 1, end).every((l) => !l.trim() || /^\s*(?:[-*+]|\d+[.)])\s+/.test(l))
  return at < 0 || !plain || !acceptanceOf(body).every((c) => crits.includes(c))
    ? body
    : [...lines.slice(0, at), ...lines.slice(end)].join('\n').trim()
}
const blankEdges = (s: string) => s.replace(/^([ \t]*\n)+/, '').replace(/(\n[ \t]*)+$/, '') // blank lines only: a line's own spaces stay

// kind: "" none; crits: acceptanceOf's; rest: the text without the Kind line and the criteria section (and a blank
// line after each), every other line as it is (blank lines at its two ends aside).
export function splitBody(body: string): { kind: string; crits: string[]; rest: string } {
  const { lines, kindAt, at, end } = parse(body)
  // each one gone with the blank line after it, as written
  const gone = (i: number) => i === kindAt || (i >= at && i < end),
    drop = (i: number) => gone(i) || (i > 0 && gone(i - 1) && !lines[i]!.trim())
  const rest = lines.filter((_, i) => !drop(i)).join('\n')
  return {
    kind: kindOfBody(body) ?? '',
    crits: acceptanceOf(body).map((c) => c.replace(/^\[[ xX]\]\s*/, '')),
    rest: blankEdges(rest),
  }
}

// A new description: the Kind line first, the rest, the criteria as a closing list (items: its lines, else one per
// criterion).
const joinBody = (kind: string, crits: string[], rest: string, items = crits.map((c) => `- ${c}`).join('\n')) =>
  [kind && `Kind: ${kind}`, blankEdges(rest), crits.length && `## Acceptance criteria\n${items}`]
    .filter(Boolean)
    .join('\n\n')

// The new description for the form's parts: body itself while they are its own (nothing written). Otherwise the
// Kind line first and a closing "## Acceptance criteria" list, the rest between them with every line as it was
// (splitBody's rest); criteria left as they were keep their own item lines (an item's continuation too).
export function bodyOf(body: string, kind: string, crits: string[], rest: string): string {
  const s = splitBody(body),
    cs = crits.map((c) => c.trim()).filter(Boolean),
    k = kind.trim()
  const sameCrits = cs.length === s.crits.length && cs.every((c, i) => c === s.crits[i])
  if (rest === s.rest && k === s.kind && sameCrits) return body
  const { lines, at, end } = parse(body)
  const items = sameCrits && at >= 0 ? blankEdges(lines.slice(at + 1, end).join('\n')) : undefined
  return joinBody(k, cs, rest, items) + (rest === s.rest && body.endsWith('\n') ? '\n' : '')
}

// What the tracker's copy changed since was: title, description, status, links, each with its two values.
export type Changed = { field: 'title' | 'body' | 'state' | 'links'; was: string; now: string }
const linksOf = (v: TicketView) =>
  [
    ...(v.blockedBy ?? []).map((x) => `⊘ ${x.key}`),
    ...(v.blocks ?? []).map((x) => `→ ${x.key}`),
    ...(v.related ?? []).map((x) => `~ ${x.key}`),
  ]
    .sort()
    .join(', ')
export function changedSince(was: TicketView, now: TicketView): Changed[] {
  const pairs: [Changed['field'], string, string][] = [
    ['title', was.ticket.title, now.ticket.title],
    ['body', was.body, now.body],
    ['state', was.ticket.state, now.ticket.state],
    ['links', linksOf(was), linksOf(now)],
  ]
  return pairs.filter(([, a, b]) => a !== b).map(([field, a, b]) => ({ field, was: a, now: b }))
}

// The form's result: status a status id to move to; links the relations wanted, each key by how (blocks: this one
// blocks it); none: links untouched.
export type Rel = 'blockedBy' | 'related' | 'blocks'
interface TicketEdit {
  title: string
  body: string
  status?: string
  links?: Record<Rel, string[]>
}
export const linksOfView = (v: TicketView): Record<Rel, string[]> => ({
  blockedBy: (v.blockedBy ?? []).map((x) => x.key),
  related: (v.related ?? []).map((x) => x.key),
  blocks: (v.blocks ?? []).map((x) => x.key),
})
export interface EditOps {
  view(key: string, origin?: string, refresh?: boolean, tracker?: Tracker): Promise<TicketView>
  edit(
    key: string,
    e: { title?: string; body?: string },
    origin?: string,
    was?: { title: string; body: string },
    tracker?: Tracker,
  ): Promise<unknown>
  move(key: string, status: string, origin?: string, tracker?: Tracker): Promise<unknown>
  link(
    key: string,
    a: { blockedBy: string[]; relates: string[]; unlink: string[] },
    origin?: string,
    tracker?: Tracker,
  ): Promise<unknown>
}
// changed: the tracker's copy is not v any more, nothing written; else the writes made, in order (none: nothing to save).
// A relation removed: the tracker's unlink takes every relation between the two tickets, so the ones kept to that key
// are made again after it. Another repo's issue: its relation stays as it is.
export async function saveTicket(
  ops: EditOps,
  v: TicketView,
  e: TicketEdit,
  origin?: string,
): Promise<{ changed: Changed[] } | { wrote: string[] }> {
  const key = v.ticket.key,
    now = await ops.view(key, origin, true, v.ticket.tracker),
    changed = changedSince(v, now)
  if (changed.length) return { changed }
  const wrote: string[] = [],
    title = e.title.trim()
  const fields = { ...(title !== v.ticket.title && { title }), ...(e.body !== v.body && { body: e.body }) }
  if (Object.keys(fields).length)
    (await ops.edit(key, fields, origin, { title: v.ticket.title, body: v.body }, v.ticket.tracker), wrote.push('edit'))
  if (e.status) (await ops.move(key, e.status, origin, v.ticket.tracker), wrote.push('move'))
  if (!e.links) return { wrote }
  const byKey = (l: Record<Rel, string[]>) => {
    const m = new Map<string, Set<Rel>>()
    for (const r of ['blockedBy', 'related', 'blocks'] as const)
      for (const k of l[r]) {
        const u = k.trim().toUpperCase()
        if (u && !otherRepo(u)) m.set(u, (m.get(u) ?? new Set()).add(r))
      }
    return m
  }
  const had = byKey(linksOfView(v)),
    want = byKey(e.links),
    none = new Set<Rel>()
  const link = (k: string, a: Partial<{ blockedBy: string[]; relates: string[]; unlink: string[] }>) =>
    ops.link(k, { blockedBy: [], relates: [], unlink: [], ...a }, origin, v.ticket.tracker)
  const add = (r: Rel, k: string) =>
    (r === 'blockedBy'
      ? link(key, { blockedBy: [k] })
      : r === 'related'
        ? link(key, { relates: [k] })
        : link(k, { blockedBy: [key] })
    ).then(() => void wrote.push(`${r} ${k}`))
  for (const k of new Set([...had.keys(), ...want.keys()])) {
    const h = had.get(k) ?? none,
      w = want.get(k) ?? none,
      lost = [...h].some((r) => !w.has(r))
    if (lost) (await link(key, { unlink: [k] }), wrote.push(`unlink ${k}`))
    for (const r of w) if (lost || !h.has(r)) await add(r, k)
  }
  return { wrote }
}

// The TUI's one file: the title, a blank line, the description; read back, empty: cancel (null). The description as
// it was where only the editor's closing newline differs.
export const fileOf = (v: Pick<TicketView, 'ticket' | 'body'>) => `${v.ticket.title}\n\n${v.body}`
export function parseFile(text: string, was: string): { title: string; body: string } | null {
  if (!text.trim()) return null
  const nl = text.indexOf('\n'),
    title = (nl < 0 ? text : text.slice(0, nl)).trim()
  const body = nl < 0 ? '' : text.slice(nl + 1).replace(/^\n/, '')
  return { title, body: body.trimEnd() === was.trimEnd() ? was : body }
}
