// The human's helpers on this host, in hostd's database. Only the human makes or changes one.
import type { Database } from 'bun:sqlite'

import {
  type Helper,
  type HelperId,
  HostError,
  MAX_HELPERS,
  type Params,
  type ProjectId,
  type Result,
} from '../protocol.ts'
import { type Bind, table } from './schema.ts'

export function createHelpers(o: {
  db: Database
  redact: <T>(v: T) => T
  redactStored: <T>(v: T) => T // on the way out, with today's secrets
  project: (id: ProjectId) => boolean // this host has it
}) {
  const { db } = o
  table(db, 'CREATE TABLE IF NOT EXISTS helpers (id TEXT PRIMARY KEY, body TEXT NOT NULL)')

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
  const has = (id: HelperId) => !!db.query<{ id: string }, Bind>('SELECT id FROM helpers WHERE id = ?').get(id)

  return {
    has,
    handlers: {
      'helper.list': (): Result<'helper.list'> => ({ helpers: all() }),
      'helper.put'({ helper: x }: Params<'helper.put'>): Result<'helper.put'> {
        const gone = x.projects?.find((id) => !o.project(id))
        if (gone) throw new HostError('absent', `no project ${gone} on this host`)
        const name = x.name.trim(),
          others = all().filter((y) => y.id !== x.id)
        // a chat and a card name it: two of one name would hide who spoke
        if (others.some((y) => y.name.toLowerCase() === name.toLowerCase()))
          throw new HostError('refused', `there is a helper named ${name} already`)
        if (others.length >= MAX_HELPERS) throw new HostError('refused', `a host has at most ${MAX_HELPERS} helpers`)
        const body = JSON.stringify({ ...x, name: o.redact(name), prompt: o.redact(x.prompt.trim()) })
        db.query('INSERT INTO helpers (id, body) VALUES (?1, ?2) ON CONFLICT (id) DO UPDATE SET body = ?2').run(
          x.id,
          body,
        )
        return { helper: read({ body }) }
      },
      'helper.remove'({ id }: Params<'helper.remove'>): Result<'helper.remove'> {
        if (!has(id)) throw new HostError('absent', `no helper ${id} on this host`)
        db.query('DELETE FROM helpers WHERE id = ?').run(id)
        return {}
      },
    },
  }
}
