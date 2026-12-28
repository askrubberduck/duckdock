// The human's bots on this host (helpers in the code), in hostd's database. Only the human makes or changes one.
import type { Database } from 'bun:sqlite'

import {
  type ForemanKind,
  type Helper,
  type HelperId,
  type KitHelper,
  HostError,
  MAX_ADVISERS,
  MAX_HELPERS,
  type Params,
  type ProjectId,
  type Result,
} from '../protocol.ts'
import { type Bind, table } from './schema.ts'

export function createHelpers(o: {
  db: Database
  on: () => boolean // the Labs' switch: off, none works
  redact: <T>(v: T) => T
  redactStored: <T>(v: T) => T // on the way out, with today's secrets
  project: (id: ProjectId) => boolean // this host has it
  kits: () => KitHelper[] // what the kits here offer
}) {
  const { db } = o
  table(db, 'CREATE TABLE IF NOT EXISTS helpers (id TEXT PRIMARY KEY, body TEXT NOT NULL)')
  // What its chats cost today: apart from them, so that a removed chat gives no dollars back.
  table(
    db,
    'CREATE TABLE IF NOT EXISTS helper_spent (helper TEXT PRIMARY KEY, day INTEGER NOT NULL, usd REAL NOT NULL)',
  )

  // A project removed since is left out, and one whose projects are all gone works nowhere.
  const read = (r: { body: string }): Helper => {
    const x = o.redactStored(JSON.parse(r.body) as Helper)
    return x.projects ? { ...x, projects: x.projects.filter(o.project) } : x
  }
  const all = () =>
    db
      .query<{ body: string }, []>('SELECT body FROM helpers')
      .all()
      .map(read)
      .toSorted((a, b) => a.name.localeCompare(b.name))
  const get = (id: HelperId) => {
    const r = db.query<{ body: string }, Bind>('SELECT body FROM helpers WHERE id = ?').get(id)
    return r && read(r)
  }
  const midnight = () => new Date().setHours(0, 0, 0, 0)
  const today = (id: HelperId) =>
    db.query<{ usd: number }, Bind>('SELECT usd FROM helper_spent WHERE helper = ? AND day = ?').get(id, midnight())
      ?.usd ?? 0
  // Its limit of the day is spent, whether the bots are on or not: a chat of its goes on while they are off.
  const spent = (id: HelperId) => {
    const max = get(id)?.maxUsd
    return max !== undefined && today(id) >= max
  }
  // The helper that may start work in the project now; else why not.
  function free(id: HelperId, project: ProjectId): Helper | 'helper' | 'spent' | 'bots' {
    if (!o.on()) return 'bots'
    const x = get(id)
    if (!x || (x.projects && !x.projects.includes(project))) return 'helper'
    return spent(id) ? 'spent' : x
  }
  const has = (id: HelperId) => !!db.query<{ id: string }, Bind>('SELECT id FROM helpers WHERE id = ?').get(id)

  return {
    all,
    has,
    free,
    spent,
    // Those that give the foreman an opinion on a kind of decision in the project now, by name.
    advisers: (kind: ForemanKind, project: ProjectId): Helper[] =>
      all()
        .filter((x) => x.kinds?.includes(kind) && typeof free(x.id, project) === 'object')
        .slice(0, MAX_ADVISERS),
    // A turn of a chat of its or of a subchat of one, or an opinion, cost this.
    paid(id: HelperId, usd: number) {
      if (usd > 0)
        db.query(`
          INSERT INTO helper_spent (helper, day, usd) VALUES (?1, ?2, ?3)
          ON CONFLICT (helper) DO UPDATE SET day = ?2, usd = ?3 + iif(day = ?2, usd, 0)
        `).run(id, midnight(), usd)
    },
    // Its part of the instructions of its chats, as it is now.
    brief(id: HelperId) {
      const x = o.on() ? get(id) : null
      return (
        x
        && `You work as "${x.name.replace(/\s+/g, ' ')}", a bot that the human made. Their instruction for you:\n${x.prompt}`
      )
    },
    handlers: {
      'helper.list': (): Omit<Result<'helper.list'>, 'bots'> => {
        const helpers = all()
        return {
          helpers,
          today: Object.fromEntries(helpers.map((x) => [x.id, today(x.id)])),
          kits: o.redactStored(o.kits()),
        }
      },
      'helper.put'({ helper: x }: Params<'helper.put'>): Result<'helper.put'> {
        const gone = x.projects?.find((id) => !o.project(id))
        if (gone) throw new HostError('absent', `no project ${gone} on this host`)
        const name = x.name.trim(),
          others = all().filter((y) => y.id !== x.id)
        // a chat and a card name it: two of one name would hide who spoke
        if (others.some((y) => y.name.toLowerCase() === name.toLowerCase()))
          throw new HostError('refused', `there is a bot named ${name} already`)
        if (others.length >= MAX_HELPERS) throw new HostError('refused', `a host has at most ${MAX_HELPERS} bots`)
        const body = JSON.stringify({ ...x, name: o.redact(name), prompt: o.redact(x.prompt.trim()) })
        db.query('INSERT INTO helpers (id, body) VALUES (?1, ?2) ON CONFLICT (id) DO UPDATE SET body = ?2').run(
          x.id,
          body,
        )
        return { helper: read({ body }) }
      },
      'helper.remove'({ id }: Params<'helper.remove'>): Result<'helper.remove'> {
        if (!has(id)) throw new HostError('absent', `no bot ${id} on this host`)
        db.query('DELETE FROM helpers WHERE id = ?').run(id)
        return {}
      },
    },
  }
}
