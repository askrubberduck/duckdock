// What an automation or a project's foreman remembers on a host, as the app and the TUI show it: its notes read and
// changed, and the words of both. A note's text is an agent's or the human's: plain text.
import { useEffect, useRef, useState } from 'react'

import { t } from '../i18n/index.ts'
import {
  type AutomationId,
  isKind,
  type Note,
  NOTE_BACK_DAYS,
  NOTE_KINDS,
  type NoteDraft,
  noteHolds,
  type NoteOwner,
  NOTES_CHARS,
  notesChars,
  type ProjectId,
  type Result,
} from '../protocol.ts'
import { countText, dayText } from './look.ts'
import { msg, state } from './store.ts'
import type { Client } from './types.ts'

const DAY = 86_400_000
export type Notes = ReturnType<typeof useNotes>

// again: a new value reads them once more (an agent writes them in a run). changed: the human changed them here.
export function useNotes(
  call: Client['call'],
  host: string | undefined,
  owner: NoteOwner | undefined,
  again = '',
  changed = () => {},
) {
  const up = !!host && state.hosts.some((h) => h.name === host && h.connected),
    at = host && owner ? `${host}/${owner.kind}/${owner.id}` : ''
  const [got, setGot] = useState<{ at: string; v?: Result<'notes.list'>; err?: string }>({ at: '' }),
    last = useRef(0),
    shown = useRef(at)
  shown.current = at
  const read = async () => {
    if (!at || !up || shown.current !== at) return // an act that ends after the human picked another host
    const n = ++last.current
    const x = await call(host, 'notes.list', { owner: owner! }).then(
      (v) => ({ v }),
      (e: unknown) => ({ err: isKind(e, 'unknown_method') ? t('notes.old', { host }) : msg(e) }),
    )
    // a failed read keeps the notes from before: the human may be writing beside them
    if (n === last.current) setGot((was) => ({ ...(was.at === at && 'err' in x && { v: was.v }), at, ...x }))
  }
  useEffect(() => (void read(), () => void last.current++), [at, up, again])
  const act = (p: Promise<unknown>) => p.finally(() => (changed(), read()))
  const { v, err } = got.at === at ? got : {}
  return {
    up,
    v,
    err,
    put: (note: NoteDraft) => act(call(host!, 'notes.put', { owner: owner!, note })),
    forget: (id: number) => act(call(host!, 'notes.forget', { owner: owner!, id })),
    restore: (id: number) => act(call(host!, 'notes.restore', { owner: owner!, id })),
  }
}
export const automationOwner = (id: AutomationId): NoteOwner => ({ kind: 'automation', id })
export const foremanOwner = (id: ProjectId): NoteOwner => ({ kind: 'foreman', id })

// The live ones by kind, a kind without notes left out, and those that are gone, the last one first.
export function notesView(notes: readonly Note[], now = Date.now()) {
  const live = notes.filter((x) => noteHolds(x, now))
  return {
    live,
    groups: NOTE_KINDS.flatMap((kind) => {
      const xs = live.filter((x) => x.kind === kind)
      return xs.length ? [{ kind, xs }] : []
    }),
    gone: notes.filter((x) => !live.includes(x)).toSorted((a, b) => goneAt(b) - goneAt(a)),
  }
}
// The human's words that the foreman kept from a task in the last day, the newest first: each may be forgotten where they
// were said.
const JUST = 3
export const justKept = (notes: readonly Note[], now = Date.now()) =>
  notes
    .filter((x) => x.by === 'human' && x.task && noteHolds(x, now) && x.at > now - DAY)
    .toSorted((a, b) => b.at - a.at)
    .slice(0, JUST)
const goneAt = (x: Note) => x.gone ?? x.until ?? 0
export const ended = (x: Note, now = Date.now()) => !!x.until && x.until <= now

export const sizeText = (notes: readonly Note[]) =>
  t('notes.size', {
    n: countText(notesChars(notes.filter((x) => noteHolds(x, Date.now())))),
    max: countText(NOTES_CHARS),
  })
// Who left it and when, where and till when it holds.
export const noteMeta = (x: Note, host: string) => {
  const p = x.project && state.hosts.find((h) => h.name === host)?.projects.find((y) => y.id === x.project)
  return [
    `${t(`notes.by.${x.by}`)}, ${dayText(x.at)}`,
    p && t('notes.in', { project: p.name }),
    x.until && t('notes.until', { day: dayText(x.until) }),
    x.ends && t('notes.ends', { what: x.ends }),
  ]
    .filter(Boolean)
    .join(' · ')
}
// How it went, and till when it may come back: one that ended by itself may not.
export function goneMeta(x: Note, all: readonly Note[]) {
  if (ended(x)) return t('notes.over', { day: dayText(x.until!) })
  // replaced: the next version was written as it went; else the human or an agent removed it later
  const next = all.find((y) => y.line === x.line && y.id !== x.id && Math.abs(y.at - x.gone!) < 1000),
    day = dayText(x.gone!)
  return [
    next ? t(`notes.replaced.${next.by}`, { day }) : t('notes.forgotten', { day }),
    t('notes.back', { day: dayText(x.gone! + NOTE_BACK_DAYS * DAY) }),
  ].join(' ')
}
// Why text does not fit beside the rest; was: the note that it replaces.
export function noRoom(notes: readonly Note[], text: string, was?: number) {
  const free = NOTES_CHARS - notesChars(notes.filter((x) => noteHolds(x, Date.now()) && x.id !== was)),
    n = text.trim().length
  return n > free ? t('notes.full', { n: countText(n), free: countText(free) }) : ''
}
// How long a note holds, as a form picks it. keep: as the note that it edits.
export const NOTE_TERMS = ['always', 'week', 'month', 'year'] as const
export type NoteTerm = (typeof NOTE_TERMS)[number] | 'keep'
const TERM_DAYS = { week: 7, month: 30, year: 365 }
export const termOf = (x: Note | undefined): NoteTerm => (x?.until || x?.ends ? 'keep' : 'always')
export const termText = (k: NoteTerm, x?: Note) =>
  k === 'keep'
    ? [x?.until && t('notes.until', { day: dayText(x.until) }), x?.ends && t('notes.ends', { what: x.ends })]
        .filter(Boolean)
        .join(' · ')
    : t(`notes.term.${k}`)
export const draftOf = (kind: Note['kind'], text: string, term: NoteTerm, was?: Note): NoteDraft => ({
  kind,
  text: text.trim(),
  ...(was && { was: was.id }),
  ...(was?.project && { project: was.project }),
  ...(term === 'keep'
    ? { ...(was?.until && { until: was.until }), ...(was?.ends && { ends: was.ends }) }
    : term !== 'always' && { until: Date.now() + TERM_DAYS[term] * DAY }),
})
