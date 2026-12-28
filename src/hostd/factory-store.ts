import type { Database, SQLQueryBindings } from 'bun:sqlite'

import { notStarted } from '../protocol.ts'
import { chatStore } from './factory-store-chats.ts'
import { journalStore } from './factory-store-journal.ts'
import { lineStore } from './factory-store-line.ts'
import {
  type CauseRow,
  inPlaces,
  type ItemPatch,
  type ItemRow,
  type LineTalkRow,
  type OfferRow,
} from './factory-store-rows.ts'
import { factoryTables } from './factory-store-tables.ts'
import type { Bind } from './schema.ts'

// The factory line's tables (factory.ts): the facade. Callers import from here. Its parts: factory-store-rows (types and
// decoders), -tables (schema), -line (items, runs, log, events, verdicts, results, providers), -chats (chat bindings),
// -journal (search, tickets, causes, decisions). Own data: rows are typed, never checked.
export {
  adviceOf,
  alreadyOf,
  askOf,
  askingOf,
  askedAt,
  chainOf,
  closing,
  disputeOf,
  dueAdd,
  dueOf,
  diffOf,
  amendedOf,
  droppedOf,
  keysOf,
  logOf,
  said,
  toItem,
  wentAt,
  wentOf,
  whyOf,
  writesOf,
  type Asking,
  type By,
  type ChainStep,
  type ChatRole,
  type ChatRow,
  type DecisionRow,
  type AdviceRow,
  type RuledRow,
  type Due,
  type ItemPatch,
  type ItemRow,
  type CauseRow,
  type LineTalkRow,
  type OfferRow,
  type FailureRow,
  type LogRow,
  type Out,
  type ProviderWas,
  type RunRow,
  type TicketRow,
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

  const ctx = { raw, whereOf, PENDING }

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
    // An item's columns f set, updated_at now. Where an item stands, its ver: moveItem's.
    setItem: (r: Pick<ItemRow, 'project' | 'key'>, f: ItemPatch) =>
      update('factory_items', f, 'project = ? AND key = ?', r.project, r.key),
    setCause: (id: number, f: Partial<Omit<CauseRow, 'id' | 'project'>>) => update('factory_causes', f, 'id = ?', id),
    setLineTalk: (id: number, f: Partial<Pick<LineTalkRow, 'state' | 'say' | 'body'>>) =>
      update('factory_line_talk', f, 'id = ?', id),
    setOffer: (id: number, f: Partial<Pick<OfferRow, 'state' | 'body' | 'usd'>>) =>
      update('factory_offers', f, 'id = ?', id),

    // factory_items: the line's items, one a key.
    ...lineStore(ctx),
    ...journalStore(ctx),
    ...chatStore(ctx),
  }
}
