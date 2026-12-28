// The automations of this host and their journal, in hostd's database.
import type { Database } from 'bun:sqlite'

import {
  type Automation,
  type AutomationEvent,
  type AutomationId,
  type AutomationPlace,
  type AutomationRun,
  type RunItem,
  RUN_ACTIVE,
  RUN_FAILS,
  RUN_RAN,
  type RunState,
  type SessionId,
  type Workspace,
} from '../protocol.ts'
import type { Marks } from './automation-forge.ts'
import { type Bind, sqlIn, table } from './schema.ts'

type Row = {
  id: number
  automation: AutomationId
  source: AutomationEvent['source']
  key: string
  at: number
  text: string | null
  item: string | null
  place: string
  state: RunState
  skip: AutomationRun['skip'] | null
  note: string | null
  session: SessionId | null
  workspace: AutomationRun['workspace'] | null
  ticket: string | null
  started: number | null
  ended: number | null
  began: string | null
  head: string | null
}
export type RunPatch = Partial<
  Pick<Row, 'state' | 'skip' | 'note' | 'session' | 'workspace' | 'ticket' | 'started' | 'ended' | 'began' | 'head'>
>
export type Kept = { spec: Automation; since: number }

const ACTIVE = sqlIn(RUN_ACTIVE),
  RAN = sqlIn(RUN_RAN)
export const NOTE = 4000 // characters of a run's note
const KEEP = 300 // a place's ended runs that stay
const MARKS = 2000 // the items of a repository that a look remembers

const toRun = (r: Row): AutomationRun => ({
  id: r.id,
  automation: r.automation,
  source: r.source,
  key: r.key,
  at: r.at,
  ...(r.text && { text: r.text }),
  ...(r.item && { item: JSON.parse(r.item) as RunItem }),
  place: JSON.parse(r.place) as AutomationPlace,
  state: r.state,
  ...(r.skip && { skip: r.skip }),
  ...(r.note && { note: r.note }),
  ...(r.session && { session: r.session }),
  ...(r.workspace && { workspace: r.workspace }),
  ...(r.ticket && { ticket: r.ticket }),
  ...(r.started && { startedAt: r.started }),
  ...(r.ended && { endedAt: r.ended }),
})

export function createAutomationStore(db: Database) {
  // since: its schedule's times up to it are done with
  table(
    db,
    `
    CREATE TABLE IF NOT EXISTS automations (
      id TEXT PRIMARY KEY,
      spec TEXT NOT NULL,
      since INTEGER NOT NULL
    )
  `,
  )
  // A forge's repositories: at, when it last answered; error, why it does not now; marks, what each item had then.
  table(
    db,
    `
    CREATE TABLE IF NOT EXISTS automation_looks (
      automation TEXT NOT NULL,
      place TEXT NOT NULL,
      at INTEGER,
      error TEXT,
      marks TEXT,
      PRIMARY KEY (automation, place)
    )
  `,
  )
  // place: the schema's own JSON of it, so equal places are equal texts. item: a forge's. began: the commit that the
  // chat's worktree was at; head: the one that the run left, if it made any.
  table(
    db,
    `
    CREATE TABLE IF NOT EXISTS automation_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      automation TEXT NOT NULL,
      source TEXT NOT NULL,
      key TEXT NOT NULL,
      at INTEGER NOT NULL,
      text TEXT,
      item TEXT,
      place TEXT NOT NULL,
      state TEXT NOT NULL,
      skip TEXT,
      note TEXT,
      session TEXT,
      workspace TEXT,
      ticket TEXT,
      started INTEGER,
      ended INTEGER,
      began TEXT,
      head TEXT,
      UNIQUE (automation, key, place)
    )
  `,
  )
  const runs = (where: string, ...bind: Bind) =>
    db
      .query<Row, Bind>(`SELECT * FROM automation_runs WHERE ${where}`)
      .all(...bind)
      .map(toRun)

  return {
    transaction: <T>(f: () => T): T => db.transaction(f)(),
    all: (): Kept[] =>
      db
        .query<{ spec: string; since: number }, Bind>('SELECT spec, since FROM automations ORDER BY rowid')
        .all()
        .map((r) => ({ spec: JSON.parse(r.spec) as Automation, since: r.since })),
    put: ({ spec, since }: Kept) =>
      db
        .query(`
          INSERT INTO automations (id, spec, since) VALUES (?, ?, ?)
          ON CONFLICT (id) DO UPDATE SET spec = excluded.spec, since = excluded.since
        `)
        .run(spec.id, JSON.stringify(spec), since),
    passed: (id: AutomationId, now: number) => db.query('UPDATE automations SET since = ? WHERE id = ?').run(now, id),
    // No time before now is due any more; one passed within the last minute stays, to spare a write each tick.
    passAll: (now: number) => db.query('UPDATE automations SET since = ? WHERE since < ?').run(now, now - 60_000),
    // The looks of one that is new, changed or off, or of all: the next look starts nothing.
    unlook: (id?: AutomationId) =>
      id === undefined
        ? db.query('DELETE FROM automation_looks').run()
        : db.query('DELETE FROM automation_looks WHERE automation = ?').run(id),
    looked(id: AutomationId, place: AutomationPlace) {
      const r = db
        .query<{ at: number | null; error: string | null; marks: string | null }, Bind>(
          'SELECT at, error, marks FROM automation_looks WHERE automation = ? AND place = ?',
        )
        .get(id, JSON.stringify(place))
      return r && { ...r, marks: r.marks ? (JSON.parse(r.marks) as Marks) : null }
    },
    // A look's end, while the automation is as it was when the look began (since moves with its source and its switch).
    saw({ spec: { id }, since }: Kept, place: AutomationPlace, x: { at: number; marks: Marks } | { error: string }) {
      if (!db.query('SELECT 1 FROM automations WHERE id = ? AND since = ?').get(id, since)) return false
      const ok = 'marks' in x ? x : null,
        marks = ok && JSON.stringify(Object.fromEntries(Object.entries(ok.marks).slice(-MARKS)))
      db.query(`
        INSERT INTO automation_looks (automation, place, at, error, marks) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (automation, place) DO UPDATE SET
          at = IFNULL(excluded.at, at), error = excluded.error, marks = IFNULL(excluded.marks, marks)
      `).run(id, JSON.stringify(place), ok?.at ?? null, 'error' in x ? x.error : null, marks)
      return true
    },
    // Its journal goes with it, but for a run that still goes.
    remove(id: AutomationId) {
      db.query('DELETE FROM automations WHERE id = ?').run(id)
      db.query('DELETE FROM automation_looks WHERE automation = ?').run(id)
      db.query(`DELETE FROM automation_runs WHERE automation = ? AND state NOT IN (${ACTIVE})`).run(id)
    },
    // A new run; an event that the place already took adds none.
    add(id: AutomationId, e: AutomationEvent, place: AutomationPlace, x: RunPatch & { state: RunState }) {
      db.query(`
        INSERT OR IGNORE INTO automation_runs (automation, source, key, at, text, item, place, state, skip, ended)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        e.source,
        e.key,
        e.at,
        e.text ?? null,
        e.item ? JSON.stringify(e.item) : null,
        JSON.stringify(place),
        x.state,
        x.skip ?? null,
        x.ended ?? null,
      )
      db.query(`
        DELETE FROM automation_runs
        WHERE automation = ?1 AND place = ?2 AND state NOT IN (${ACTIVE}) AND id <= (
          SELECT id FROM automation_runs WHERE automation = ?1 AND place = ?2 ORDER BY id DESC LIMIT 1 OFFSET ${KEEP}
        )
      `).run(id, JSON.stringify(place))
    },
    set(id: number, x: RunPatch) {
      const cols = Object.keys(x) as (keyof RunPatch)[]
      db.query(`UPDATE automation_runs SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(
        ...cols.map((c) => x[c] ?? null),
        id,
      )
    },
    active: () => runs(`state IN (${ACTIVE}) ORDER BY id`),
    // The place's last runs that ran, for standsStill.
    ran: (id: AutomationId, place: AutomationPlace) =>
      runs(
        `automation = ? AND place = ? AND state IN (${RAN}) ORDER BY id DESC LIMIT ${RUN_FAILS}`,
        id,
        JSON.stringify(place),
      ),
    // A worktree that a run made is the run's whole; a folder is the human's too.
    ownsWorkspace: ({ id, mode }: Workspace) =>
      mode === 'worktree' && !!db.query('SELECT 1 FROM automation_runs WHERE workspace = ? LIMIT 1').get(id),
    // Whether a run ended with this commit of its own.
    left: (sha: string) => !!db.query('SELECT 1 FROM automation_runs WHERE head = ? LIMIT 1').get(sha),
    // The runs at work in a chat, with the commit that each began at.
    begun: () =>
      db
        .query<{ session: SessionId; began: string }, Bind>(
          `SELECT session, began FROM automation_runs WHERE state IN (${ACTIVE}) AND session NOT NULL AND began NOT NULL`,
        )
        .all(),
    began: (id: number) =>
      db.query<Pick<Row, 'began'>, Bind>('SELECT began FROM automation_runs WHERE id = ?').get(id)?.began ?? null,
    // The last run in a chat of its own for the same PR.
    before: (r: AutomationRun) =>
      db
        .query<{ session: SessionId; began: string | null }, Bind>(
          `SELECT session, began FROM automation_runs
          WHERE automation = ? AND place = ? AND id < ? AND item ->> 'kind' = ? AND item ->> 'id' = ?
            AND session NOT NULL AND workspace NOT NULL
          ORDER BY id DESC LIMIT 1`,
        )
        .get(r.automation, JSON.stringify(r.place), r.id, r.item!.kind, r.item!.id),
    // The newest run of an event, in whichever place.
    ofKey: (id: string, key: string) => runs('automation = ? AND key = ? ORDER BY id DESC LIMIT 1', id, key)[0],
    // The bot's run that made the chat.
    botRun: (session: SessionId) =>
      runs("session = ? AND source = 'bot' AND workspace NOT NULL ORDER BY id LIMIT 1", session)[0],
    // The runs that made a ticket of this key: a key repeats between repositories.
    madeTicket: (key: string) => runs('ticket = ?', key),
    // Without id, for each one in each place: the newest that ran, the newest skipped, and those under way.
    journal: (id: AutomationId | undefined, limit = 100) =>
      id === undefined
        ? runs(
            `state IN (${ACTIVE}) OR id IN (
              SELECT MAX(id) FROM automation_runs GROUP BY automation, place, state = 'skipped', state IN (${RAN})
            ) ORDER BY id DESC`,
          )
        : runs('automation = ? ORDER BY id DESC LIMIT ?', id, limit),
    // hostd died in the middle of these: a chat goes on under its own row, the others may have run or not.
    cut: (now: number) =>
      db
        .query(`
          UPDATE automation_runs SET state = 'unknown', ended = ?
          WHERE state = 'starting' OR (state = 'running' AND session IS NULL)
        `)
        .run(now),
  }
}
export type AutomationStore = ReturnType<typeof createAutomationStore>
