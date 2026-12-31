// The memory of an automation, a helper or a project's foreman, in hostd's database. A note is an observation: it gives no right,
// no access and no approval. Each text is redacted before it is stored.
import type { Database } from 'bun:sqlite'

import { Duration } from '../../lib/time.ts'
import {
  fitNote,
  HostError,
  noteKindsOf,
  type Note,
  type NoteBy,
  type NoteDraft,
  type NoteKind,
  NOTE_BACK_DAYS,
  NOTE_CHARS,
  NOTE_KINDS,
  type NoteOwner,
  noteHolds,
  type Params,
  type ProjectId,
  type Result,
  type SessionId,
} from '../../protocol.ts'
import { type Bind, table } from '../schema.ts'

type Row = {
  id: number
  line: number | null
  kind: NoteKind
  text: string
  author: NoteBy
  at: number
  session: SessionId | null
  task: string | null
  project: ProjectId | null
  until: number | null
  ends: string | null
  gone: number | null
}
const toNote = (r: Row): Note => ({
  id: r.id,
  line: r.line ?? r.id,
  kind: r.kind,
  text: r.text,
  by: r.author,
  at: r.at,
  ...(r.session && { session: r.session }),
  ...(r.task && { task: r.task }),
  ...(r.project && { project: r.project }),
  ...(r.until && { until: r.until }),
  ...(r.ends && { ends: r.ends }),
  ...(r.gone && { gone: r.gone }),
})
const BACK_MS = NOTE_BACK_DAYS * Duration.Day

// What the rest of hostd needs of a memory: another store takes its place behind this.
export interface MemoryPort {
  // The live notes that hold in project, or without one those that hold everywhere: orders, then decisions, then facts,
  // the newest first.
  recall(owner: NoteOwner, project?: ProjectId): Note[]
  save(owner: NoteOwner, draft: NoteDraft, from: { by: NoteBy; session?: SessionId; task?: string }): Note
  forget(owner: NoteOwner, id: number, by: NoteBy): void
  // A note that is gone, live again as it was: the live one of its line goes.
  restore(owner: NoteOwner, id: number): void
  // The live ones and those that may come back, the newest first.
  list(owner: NoteOwner): { notes: Note[] }
  sweep(): void // the time's work: what ended goes, and what may not come back is deleted
}

export function createNotes(o: {
  db: Database
  redact: (s: string) => string
  redactStored: <T>(v: T) => T // on the way out, with today's secrets
  known: (owner: NoteOwner) => boolean // this host has it
  now?: () => number
}): MemoryPort {
  const { db, now = Date.now } = o
  // line: none, it is the first of its line. lost: since when its owner is not on this host
  table(
    db,
    `
    CREATE TABLE IF NOT EXISTS notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      line INTEGER,
      owner_kind TEXT NOT NULL,
      owner TEXT NOT NULL,
      kind TEXT NOT NULL,
      text TEXT NOT NULL,
      author TEXT NOT NULL,
      at INTEGER NOT NULL,
      session TEXT,
      task TEXT,
      project TEXT,
      until INTEGER,
      ends TEXT,
      gone INTEGER,
      lost INTEGER
    )
  `,
  )
  db.run('CREATE INDEX IF NOT EXISTS notes_owner ON notes (owner_kind, owner)')

  const rows = (w: NoteOwner, where: string, ...bind: Bind) =>
    db
      .query<Row, Bind>(`SELECT * FROM notes WHERE owner_kind = ? AND owner = ? AND ${where} ORDER BY id DESC`)
      .all(w.kind, w.id, ...bind)
      .map((r) => o.redactStored(toNote(r)))
  const live = (w: NoteOwner) => rows(w, 'gone IS NULL').filter((x) => noteHolds(x, now()))
  const leave = (id: number) => db.query('UPDATE notes SET gone = ? WHERE id = ?').run(now(), id)
  const must = (w: NoteOwner) => {
    if (!o.known(w)) throw new HostError('absent', `no ${w.kind} ${w.id} on this host`)
  }
  const find = (xs: Note[], id: number) => {
    const x = xs.find((y) => y.id === id)
    if (!x) throw new HostError('absent', `no note ${id} here`)
    return x
  }
  // An order is the human's word: only they write one, change it or drop it.
  const may = (by: NoteBy, x: Pick<Note, 'kind'>) => {
    if (x.kind === 'order' && by !== 'human') throw new HostError('refused', 'only the human changes a standing order')
  }

  return {
    recall: (w, project) =>
      live(w)
        .filter((x) => !x.project || x.project === project)
        .toSorted((a, b) => NOTE_KINDS.indexOf(a.kind) - NOTE_KINDS.indexOf(b.kind) || b.id - a.id),
    save: (w, d, from) =>
      db.transaction(() => {
        must(w)
        may(from.by, d)
        if (!noteKindsOf(w).includes(d.kind)) throw new HostError('refused', `a ${d.kind} is a helper's own`)
        const text = o.redact(d.text.trim()),
          ends = d.ends?.trim() && o.redact(d.ends.trim()),
          xs = live(w)
        if (!text || text.length > NOTE_CHARS)
          throw new HostError('refused', `a note is 1 to ${NOTE_CHARS} characters, this one is ${text.length}`)
        if (d.until !== undefined && d.until <= now()) throw new HostError('refused', 'the note ends in the past')
        if (d.project && !o.known({ kind: 'foreman', id: d.project }))
          throw new HostError('absent', `no project ${d.project} on this host`)
        const was = d.was === undefined ? undefined : find(xs, d.was)
        if (was) may(from.by, was)
        // an order said again is kept once: a press may be sent again
        const same = xs.find(
          (x) =>
            !was
            && d.kind === 'order'
            && x.kind === 'order'
            && x.text === text
            && x.until === d.until
            && x.project === d.project,
        )
        if (same) return same
        const rest = xs.filter((x) => x !== was)
        fitNote(rest, text)
        if (was) leave(was.id)
        const { lastInsertRowid } = db
          .query(`
            INSERT INTO notes (owner_kind, owner, line, kind, text, author, at, session, task, project, until, ends)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            w.kind,
            w.id,
            was?.line ?? null,
            d.kind,
            text,
            from.by,
            now(),
            from.session ?? null,
            from.task ?? null,
            d.project ?? null,
            d.until ?? null,
            ends || null,
          )
        return rows(w, 'id = ?', Number(lastInsertRowid))[0]!
      })(),
    forget(w, id, by) {
      must(w)
      const x = find(live(w), id)
      may(by, x)
      leave(x.id)
    },
    list(w) {
      must(w)
      return { notes: rows(w, '(gone IS NULL OR gone > ?)', now() - BACK_MS) }
    },
    restore: (w, id) =>
      db.transaction(() => {
        must(w)
        const x = find(rows(w, 'gone > ?', now() - BACK_MS), id),
          instead = live(w).find((y) => y.line === x.line)
        if (x.until && x.until <= now()) throw new HostError('refused', 'the note has ended: write it again')
        fitNote(
          live(w).filter((y) => y.line !== x.line),
          x.text,
        )
        if (instead) leave(instead.id)
        db.query('UPDATE notes SET gone = NULL WHERE id = ?').run(x.id)
      })(),
    sweep() {
      db.query('UPDATE notes SET gone = until WHERE gone IS NULL AND until <= ?').run(now())
      // An owner may be away for a while (its library is not connected): its notes wait for it as long as one that
      // was forgotten does.
      const owners = db.query<{ kind: string; id: string }, []>(
        'SELECT DISTINCT owner_kind AS kind, owner AS id FROM notes',
      )
      for (const w of owners.all())
        db.query('UPDATE notes SET lost = IIF(?, NULL, IFNULL(lost, ?)) WHERE owner_kind = ? AND owner = ?').run(
          o.known(w as NoteOwner) ? 1 : 0,
          now(),
          w.kind,
          w.id,
        )
      db.query('DELETE FROM notes WHERE gone <= ?1 OR lost <= ?1').run(now() - BACK_MS)
    },
  }
}

// The human's own calls.
export const notesHandlers = (m: MemoryPort) => ({
  'notes.list': (p: Params<'notes.list'>): Result<'notes.list'> => m.list(p.owner),
  'notes.put': (p: Params<'notes.put'>): Result<'notes.put'> => ({ note: m.save(p.owner, p.note, { by: 'human' }) }),
  'notes.forget': (p: Params<'notes.forget'>): Result<'notes.forget'> => (m.forget(p.owner, p.id, 'human'), {}),
  'notes.restore': (p: Params<'notes.restore'>): Result<'notes.restore'> => (m.restore(p.owner, p.id), {}),
})
