// The human's bots on this host (helpers in the code), in hostd's database. Only the human makes or changes one.
import type { Database } from 'bun:sqlite'

import {
  fitHelper,
  type ForemanKind,
  type Helper,
  type HelperId,
  type HelperState,
  type KitHelper,
  HostError,
  type Params,
  type ProjectId,
  type Result,
  DRAFT,
  SILENT,
  worksIn,
} from '../protocol.ts'
import { type Bind, table } from './schema.ts'

const listOf = (xs: readonly string[]) => xs.map((x) => `- ${x.replace(/\s+/g, ' ')}`).join('\n') || '- none'
const talkText = ({ projects, wakes }: { projects: string[]; wakes: string[] }) =>
  [
    'This chat is your one conversation with the human. It has no project and no files.',
    '- Answer here what you can answer at once. Do the rest in a task: bot_task starts a chat of yours in a project. Several may run side by side.',
    '- A task has your instruction and memory, and does not see this conversation. Write all it needs into its prompt.',
    "- A task's answer comes here by itself. End your turn, never wait for it. session_send writes to a task, session_stop ends it.",
    '- The human sees each task here, with its state and its questions. Do not repeat them.',
    `- duckdock writes here too: when a task ended, or when your time came. If the human needs nothing of it, answer with ${SILENT} alone. Write only what you finished, what matters, or what you need from them.`,
    '- To change your name, instruction, projects, rights, limit, or when you start by yourself, call bot_change. The human decides.',
    `Your projects:\n${listOf(projects)}`,
    `You start by yourself:\n${listOf(wakes)}`,
  ].join('\n')
const draftText = (x: Helper, projects: string[]) =>
  [
    'You are a new bot in duckdock. You do not work yet: the human tells you in this conversation what you will do.',
    '- Ask only what you cannot guess, one question at most in a message.',
    '- As soon as it is clear, retell it in two to four short points. In the same turn call bot_change with a name, the task, the projects, the permission, the dollars a day, and when you start by yourself, if you do. The human sees a card and starts you.',
    '- Until then do no work and start nothing.',
    '- Later you will be able to run tasks in projects, start on a schedule or on an event of duckdock, GitHub or GitLab, keep a memory and write to the human in a messenger.',
    `The projects of this host:\n${listOf(projects)}`,
    x.prompt !== DRAFT && `The instruction so far:\n${x.prompt}`,
  ]
    .filter(Boolean)
    .join('\n')

export function createHelpers(o: {
  db: Database
  on: () => boolean // the Labs' switch: off, none works
  redact: <T>(v: T) => T
  redactStored: <T>(v: T) => T // on the way out, with today's secrets
  project: (id: ProjectId) => boolean // this host has it
  projects: () => { id: ProjectId; name: string }[] // where a bot may work
  kits: () => KitHelper[] // what the kits here offer
}) {
  const { db } = o
  table(db, 'CREATE TABLE IF NOT EXISTS helpers (id TEXT PRIMARY KEY, body TEXT NOT NULL)')
  // What its chats cost today: apart from them, so that a removed chat gives no dollars back.
  table(
    db,
    'CREATE TABLE IF NOT EXISTS helper_spent (helper TEXT PRIMARY KEY, day INTEGER NOT NULL, usd REAL NOT NULL)',
  )

  // What a bot has beside its row (HelperState), less its talk, which is a chat's own mark. Apart from the row: a client
  // before 0.17.0 puts the row whole and knows none of this.
  table(db, 'CREATE TABLE IF NOT EXISTS helper_states (helper TEXT PRIMARY KEY, body TEXT NOT NULL)')
  type Kept = Omit<HelperState, 'talk'>
  const state = (id: HelperId): Kept => {
    const r = db.query<{ body: string }, Bind>('SELECT body FROM helper_states WHERE helper = ?').get(id)
    return r ? o.redactStored(JSON.parse(r.body) as Kept) : { wakes: [] }
  }
  const setState = (id: HelperId, x: Kept) =>
    db
      .query('INSERT INTO helper_states (helper, body) VALUES (?1, ?2) ON CONFLICT (helper) DO UPDATE SET body = ?2')
      .run(id, JSON.stringify(o.redact(x)))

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
    if (!x || state(id).draft || !worksIn(x, project)) return 'helper'
    return spent(id) ? 'spent' : x
  }
  const has = (id: HelperId) => !!db.query<{ id: string }, Bind>('SELECT id FROM helpers WHERE id = ?').get(id)

  return {
    all,
    get,
    has,
    free,
    spent,
    on: o.on,
    state,
    setState,
    // Those that give the foreman an opinion on a kind of decision in the project now, by name.
    advisers: (kind: ForemanKind, project: ProjectId): Helper[] =>
      all().filter((x) => x.kinds?.includes(kind) && typeof free(x.id, project) === 'object'),
    // A turn of a chat of its or of a subchat of one, or an opinion, cost this.
    paid(id: HelperId, usd: number) {
      if (usd > 0)
        db.query(`
          INSERT INTO helper_spent (helper, day, usd) VALUES (?1, ?2, ?3)
          ON CONFLICT (helper) DO UPDATE SET day = ?2, usd = ?3 + iif(day = ?2, usd, 0)
        `).run(id, midnight(), usd)
    },
    // Its part of the instructions of its chats, as it is now. talk: of its conversation with the human.
    brief(id: HelperId, talk = false) {
      const x = o.on() ? get(id) : null
      if (!x) return ''
      const { draft, wakes } = state(id)
      if (talk && draft)
        return draftText(
          x,
          o.projects().map((p) => p.name),
        )
      return [
        `You work as "${x.name.replace(/\s+/g, ' ')}", a bot that the human made. Their instruction for you:\n${x.prompt}`,
        talk
          && talkText({
            projects: o.projects().flatMap((p) => (worksIn(x, p.id) ? [p.name] : [])),
            wakes: wakes.map(
              (w) => `${w.on.kind === 'schedule' ? `cron ${w.on.cron} (${w.on.tz})` : w.on.event}: ${w.text}`,
            ),
          }),
      ]
        .filter(Boolean)
        .join('\n\n')
    },
    handlers: {
      'helper.list': (): Omit<Result<'helper.list'>, 'bots'> => {
        const helpers = all()
        return {
          helpers,
          today: Object.fromEntries(helpers.map((x) => [x.id, today(x.id)])),
          kits: o.redactStored(o.kits()),
          state: Object.fromEntries(helpers.map((x) => [x.id, state(x.id)])),
        }
      },
      'helper.put'({ helper: x, wakes }: Params<'helper.put'>): Result<'helper.put'> {
        fitHelper(x, all(), o.project)
        const body = JSON.stringify({ ...x, name: o.redact(x.name.trim()), prompt: o.redact(x.prompt.trim()) })
        db.query('INSERT INTO helpers (id, body) VALUES (?1, ?2) ON CONFLICT (id) DO UPDATE SET body = ?2').run(
          x.id,
          body,
        )
        if (wakes) setState(x.id, { ...state(x.id), wakes })
        return { helper: read({ body }) }
      },
      'helper.remove'({ id }: Params<'helper.remove'>): Result<'helper.remove'> {
        if (!has(id)) throw new HostError('absent', `no bot ${id} on this host`)
        db.query('DELETE FROM helpers WHERE id = ?').run(id) // its state stays: the human may bring it back
        return {}
      },
    },
  }
}
