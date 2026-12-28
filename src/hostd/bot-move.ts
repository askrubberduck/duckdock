// before 0.16.0: a messenger's bot was an automation. Each becomes one of the human's bots, with the same name, words,
// projects and rights, and the messenger stays with it. Once: the library may send the automation again.
import type { Database } from 'bun:sqlite'

import { asHelperId } from '../ids.ts'
import { type Automation, botOf, type Helper, type HelperId, originKey, type Project } from '../protocol.ts'
import type { BotMail } from './bot-mail.ts'
import { type Bind, table } from './schema.ts'

export function createBotMove(o: {
  db: Database
  mail: Pick<BotMail, 'list' | 'owner' | 'set'>
  helpers: { all: () => Helper[]; put: (x: Helper) => unknown }
  projects: () => (Pick<Project, 'id' | 'path'> & { origin?: string | null })[]
}) {
  table(o.db, 'CREATE TABLE IF NOT EXISTS bot_moved (automation TEXT PRIMARY KEY)')
  function make(a: Automation): HelperId | undefined {
    const x = a.action
    if (x.kind !== 'chat') return
    if (x.helper) return x.helper
    const names = new Set(o.helpers.all().map((y) => y.name.toLowerCase()))
    let name = a.name
    for (let n = 2; names.has(name.toLowerCase()); n++) name = `${a.name.slice(0, 90)} ${n}`
    const projects = o.projects(),
      id = asHelperId(crypto.randomUUID())
    o.helpers.put({
      ...{ id, name, prompt: x.prompt.trim() || a.name, agent: x.agent },
      // a place that is not here now gives no right to another
      projects: [
        ...new Set(
          a.places.flatMap(
            (y) =>
              // two clones of one repo: the automation worked in the first alone
              projects.find((p) =>
                y.kind === 'repo'
                  ? !!p.origin && originKey(y.origin) === originKey(p.origin)
                  : y.kind === 'folder' && y.path === p.path,
              )?.id ?? [],
          ),
        ),
      ],
      // a bot has neither a sandbox nor a plan to approve first: it asks in their place
      permission: x.sandbox || x.host || x.plan ? 'ask' : x.permission,
      ...(x.model && { model: x.model }),
      ...(x.effort && { effort: x.effort }),
      ...(x.fast && { fast: true }),
    })
    return id
  }
  return (automations: readonly Automation[]) => {
    for (const a of automations) {
      const s = botOf(a)
      if (!s || o.db.query('SELECT 1 FROM bot_moved WHERE automation = ?').get(a.id)) continue
      try {
        const helper = make(a)
        // one that was off stays silent
        if (helper && a.on && !o.mail.owner(s.bot) && o.mail.list().some((b) => b.kind === s.bot))
          o.mail.set(s.bot, { helper, approve: s.approve, foreman: !!s.foreman })
        o.db.query<unknown, Bind>('INSERT INTO bot_moved (automation) VALUES (?)').run(a.id)
      } catch (e) {
        console.error(`duckdock hostd: the bot of the automation ${a.id}: ${(e as Error).message}`)
      }
    }
  }
}
