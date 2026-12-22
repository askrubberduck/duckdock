import type { Database, SQLQueryBindings } from 'bun:sqlite'

import { notStarted } from '../protocol.ts'
import { chatStore } from './factory-store-chats.ts'
import { journalStore } from './factory-store-journal.ts'
import { lineStore } from './factory-store-line.ts'
import { baseSql, inPlaces, type ItemPatch, type ItemRow } from './factory-store-rows.ts'
import { factoryTables } from './factory-store-tables.ts'
import type { Bind } from './schema.ts'

// The factory line's tables (factory.ts): the facade. Callers import from here. Its parts: factory-store-rows (types and
// decoders), -tables (schema), -line (items, runs, log, events, verdicts, results, providers), -chats (chat bindings),
// -journal (search, tickets, lessons, decisions, watch evals). Own data: rows are typed, never checked.
export {
  adviceOf,
  alreadyOf,
  askOf,
  askingOf,
  askedAt,
  chainOf,
  diffOf,
  disputeVerdictOf,
  amendedOf,
  droppedOf,
  gateVerdictOf,
  keysOf,
  logOf,
  answeredAs,
  said,
  stepOf,
  subtasksOf,
  toItem,
  viewStates,
  wentAt,
  wentOf,
  whyOf,
  writesOf,
  type Asking,
  type By,
  type ChainStep,
  type Charge,
  type ChatRole,
  type ChatRow,
  type DecisionRow,
  type AdviceRow,
  type RuledRow,
  type DefectRow,
  type Dispute,
  type ItemPatch,
  type ItemRow,
  type LessonRow,
  type LogRow,
  type MergeStep,
  type Out,
  type ProviderWas,
  type RunRow,
  type StepOutcome,
  type TicketRow,
  type EvalRow,
  type SpecRow,
  whyTextOf,
} from './factory-store-rows.ts'

export type { ChatPatch, ShownChat } from './factory-store-chats.ts'

// The tables made, then their statements: each the line's one way to read or write that fact.
export function createFactoryStore(conn: Database) {
  // This store's writes so far (rev): every statement of it but a SELECT counts as it runs (a read written WITH … SELECT
  // counts too: a rebuild more, never one less), and it holds all the
  // factory's SQL (server.ts factorySeen's gate; another connection's writes show in PRAGMA data_version).
  let writes = 0
  const counted = new WeakMap<object, object>()
  const count = (st: object) => {
    let w = counted.get(st)
    if (!w)
      counted.set(
        st,
        (w = new Proxy(st, {
          get(t, k) {
            const v: unknown = Reflect.get(t, k, t)
            if (typeof v !== 'function') return v
            return ['run', 'get', 'all', 'values'].includes(k as string)
              ? (...a: unknown[]) => (writes++, v.apply(t, a))
              : v.bind(t)
          },
        })),
      )
    return w
  }
  const raw = new Proxy(conn, {
    get(t, k) {
      if (k === 'query' || k === 'prepare')
        return (sql: string) => ((st) => (/^\s*SELECT\b/i.test(sql) ? st : count(st)))(t[k](sql))
      if (k === 'run') return (...a: Parameters<Database['run']>) => (writes++, t.run(...a))
      const v: unknown = Reflect.get(t, k, t)
      return typeof v === 'function' ? v.bind(t) : v
    },
  })
  factoryTables(raw)

  const get = (project: string, key: string) =>
    raw.query<ItemRow, Bind>('SELECT * FROM factory_items WHERE project = ? AND key = ?').get(project, key)
  // project?: all projects' rows, else its own.
  const whereOf = (project: string | undefined) =>
    project === undefined ? (['', []] as const) : (['WHERE project = ?', [project]] as const)
  // The writes waiting at the gate or queued (mine's): their keys' versions move with the line's own writes.
  const PENDING = inPlaces(notStarted)
  // A run in its held window, where a revert still escapes it: merged code, or a document a role accepted (held_until set).
  const HOLDS = `(${baseSql('step')} = 'window' OR (end = 'accepted' AND held_until IS NOT NULL))`

  // A row's columns f set, updated_at now; where's ? bound to keys.
  const update = (table: string, f: Record<string, SQLQueryBindings>, where: string, ...keys: Bind) => {
    const sets = Object.keys(f)
      .map((k) => `${k} = ?`)
      .join(', ')
    return raw
      .query(`
        UPDATE ${table}
        SET ${sets}, updated_at = ?
        WHERE ${where}
      `)
      .run(...Object.values(f), Date.now(), ...keys)
  }

  const ctx = { raw, whereOf, PENDING, HOLDS }

  return {
    // Where an item stands and its ver, with its other columns f: the machine's alone (factory.ts passes it to createMachine
    // and keeps it out of Deps).
    moveItem: (r: Pick<ItemRow, 'project' | 'key'>, f: Record<string, SQLQueryBindings>) =>
      update('factory_items', f, 'project = ? AND key = ?', r.project, r.key),
    rev: () => writes,
    get,
    must: (project: string, key: string) => {
      const r = get(project, key)
      if (!r) throw new Error(`no factory item ${key} in project ${project}`)
      return r
    },
    // An item's, a decision's, a lesson's columns f set, updated_at now. Where an item stands, its ver: moveItem's.
    setItem: (r: Pick<ItemRow, 'project' | 'key'>, f: ItemPatch) =>
      update('factory_items', f, 'project = ? AND key = ?', r.project, r.key),
    setDecision: (id: number, f: Record<string, SQLQueryBindings>) => update('factory_decisions', f, 'id = ?', id),
    setLesson: (id: number, f: Record<string, SQLQueryBindings>) => update('factory_lessons', f, 'id = ?', id),

    // factory_items: the line's items, one a key.
    ...lineStore(ctx),
    ...journalStore(ctx),
    ...chatStore(ctx),
  }
}
