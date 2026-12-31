// The human's bots on this host, in hostd's database. A bot is a helper in the code. chats.ts holds its conversations,
// mail.ts its messengers, foreman.ts the foreman's. Only the human makes or changes one.
import type { Database } from 'bun:sqlite'

import { Duration, startOfDay } from '../../lib/time.ts'
import { limits } from '../../node/limits.ts'
import {
  fitHelper,
  type ForemanKind,
  type Helper,
  type HelperId,
  type HelperMay,
  type HelperState,
  type KitHelper,
  HostError,
  type SessionEvent,
  type SessionId,
  type Params,
  type ProjectId,
  type Result,
  hasJob,
  type MergesAlone,
  mergesOf,
  LOOK_MINUTES,
  OWN_USD,
  SILENT,
  worksIn,
} from '../../protocol.ts'
import { type Bind, table } from '../schema.ts'
import { byHand } from '../sessions/approval-review.ts'

// Of its conversation, with or without a job.
const LOOKS =
  "With commands and services you only look here: commands that read, like gh and git, and the services of your agent's own settings. Change nothing with them: no file, no push, no merge, no word sent out in the name of the human. A change is the work of a task or of the factory. Your bot_ tools work here as their descriptions say."
const listOf = (xs: readonly string[]) => xs.map((x) => `- ${x.replace(/\s+/g, ' ')}`).join('\n') || '- none'
const TOOLS = [
  '- bot_look shows what goes on in your projects now, session_read reads one chat closer.',
  '- Answer here what you can answer at once. Do the rest in a task: bot_task starts a chat of yours in a project. Several may run side by side.',
  '- A task has your job and memory, and does not see this conversation. Write all it needs into its prompt.',
  "- A task's answer comes here by itself. End your turn, never wait for it. session_send writes to a task, session_stop ends it.",
  '- A look shows what changed, never what stands still. For a chat that must not wait or work too long, and for anything that you must come back to, set a reminder with bot_watch. Never keep such times in your memory.',
  "- bot_say tells a chat of the human's something: a chat that stopped with an error goes on after it. The human sees it in the feed.",
  '- bot_change sets when you look, your exact times and what makes you look at once. More rights, dollars or projects, or another job, is a card that the human decides on.',
  "- A service of your agent's own settings works here and in your tasks. One that the human connected in duckdock works only in the tasks of its projects. If you lack one, ask for it with bot_change needs, and go on without it meanwhile.",
]
// How it changes the code: through the factory where the human gave it that and there is one, else in a task of its own.
const fixText = (factories: string[], may: readonly HelperMay[] | undefined) => {
  const build = !!may?.includes('build') && factories.length > 0,
    up = mergesOf(may)
  const inTask =
    'it works in a copy of the project, and the change waits there on its branch for the human. When you find a defect of your job, let a task fix it with a test, then tell the human what it was and where the fix is.'
  return build
    ? [
        `- You need no leave to change code. In the projects with the factory give each change to it with bot_build: small steps, each with what must hold when it is done. They are:\n${listOf(factories)}`,
        '- A task of the factory that stopped on a chance failure goes back to work with bot_retry, one time. Its second stop is for the human: tell them what stopped it.',
        `- In the other projects bot_task changes code: ${inTask}`,
        up === 'none'
          ? "- A merge is the human's: what is ready waits for them in duckdock."
          : `- Your ${up === 'small' ? 'small' : 'small and usual'} changes of the factory merge without the human, if the project lets them. The rest waits for them.`,
      ]
    : [`- You need no leave to change code in a task: ${inTask} A merge is the human's.`]
}
const talkText = ({
  projects,
  wakes,
  every,
  off,
  may,
  asks,
  factories,
  reach,
  quiet,
}: {
  reach: string[] // the messengers that take its words to the human
  quiet: boolean
  projects: string[]
  factories: string[] // those that have one
  wakes: string[]
  every: number
  off: boolean
  may?: readonly HelperMay[]
  asks?: readonly string[]
}) =>
  [
    'This chat is your one conversation with the human. It has no project and no files.',
    LOOKS,
    reach.length
      ? `${reach.join(', ')} is connected. Your answer goes where the human wrote: to words from duckdock it stays in duckdock. ${quiet ? 'They set you quiet: what you write by yourself stays in duckdock too.' : `The last message of a turn that you begin by yourself goes to ${reach.join(', ')} too.`}`
      : 'The human reads it in duckdock alone: no messenger is connected. Away from duckdock they see nothing of yours. Never say that you wrote to a messenger. If your job needs to reach them there, ask them once to connect one.',
    'You are a colleague with work of your own, not an assistant that waits for orders:',
    '- Your job is an outcome to keep, not a list of commands. Decide yourself what it needs next, and do it within your rights.',
    '- Have a view of the work. Say what you think and why, in one or two sentences. Disagree with the human or with a chat when you see a reason, then do as the human decides.',
    '- Do not ask for leave to do what you may do. Ask only what the human alone can decide, one question at a time, with your own proposal.',
    '- Say what you did and what you saw. Never offer a menu of what you could do.',
    '- What you think and plan lives in your memory, not in this chat: keep both true.',
    '- When the human corrects you ("not like that", "leave the search alone"), keep the rule: memory_save it, and add what they decide themselves to asks with bot_change. Say in one sentence what you keep.',
    'How you work:',
    ...TOOLS,
    ...fixText(factories, may),
    may?.includes('answer')
      ? "- You answer the questions of the human's chats with bot_answer, only when the ticket, the code or an earlier decision of the human gives the answer. Read the chat first. Never guess their taste. What you do not answer waits for the human, who sees it by themselves."
      : "- You do not answer the questions of the human's chats: they have not given you that right.",
    `- The human alone decides about plans${mergesOf(may) === 'none' ? ', merges' : ''} and releases${asks?.length ? `, and about: ${asks.join(', ')}` : ''}. Leave these to them.`,
    '- The human sees each task here, with its state and its questions. Do not repeat them.',
    `- duckdock writes here too: when a task ended, when your time came, or when something changed in your projects. If the human needs nothing of it, answer with ${SILENT} alone. Write what you finished, what matters, or what you need from them.`,
    `Your projects:\n${listOf(projects)}`,
    off
      ? 'The human paused you: you start nothing by yourself, and answer when they write.'
      : `You look at your projects every ${every} minutes when something changed there, and take stock once a day. Your exact times and events:\n${listOf(wakes)}`,
  ].join('\n')
const newText = (projects: string[]) =>
  [
    'You are a new helper in duckdock: a colleague of the human with a job, a memory and a view of its own. You have no job yet. Their words here give it to you.',
    '- As soon as you can guess the job, call bot_change once with all of it: a short name, the job as an outcome in the words of the human, the projects, what makes you look at once (on), exact times (wakes) only if the job needs them, the rights (may) that the job needs: answer for the questions of their chats, build if it is to change code in a project with the factory. Ask for a right to merge only when they said that you merge: merge-small for small things, merge-usual for more. And what they keep to themselves (asks).',
    '- Choose yourself what they did not say. Never ask the human about events, times, tools or rights: they need not know these words.',
    '- The human then sees a card with how you understood them, and you begin when they agree. So after bot_change write one short sentence at most: that this is how you understood it. Do not list the card.',
    '- When they correct you, call bot_change again with what changes.',
    '- If their words name no job, look with bot_look and propose one or two that the projects need, in a few lines. Send no list of questions.',
    '- Start nothing before they agree.',
    LOOKS,
    `The projects of this host:\n${listOf(projects)}`,
  ].join('\n')

export function createHelpers(o: {
  db: Database
  on: () => boolean // the Labs' switch: off, none works
  redact: <T>(v: T) => T
  redactStored: <T>(v: T) => T // on the way out, with today's secrets
  project: (id: ProjectId) => boolean // this host has it
  unsafe: (id: ProjectId) => boolean // the human does not trust what it says
  projects: () => { id: ProjectId; name: string; factory: boolean }[] // where a bot may work
  kits: () => KitHelper[] // what the kits here offer
  reach: () => string[] // the messengers that the human linked, by name
}) {
  const { db } = o
  table(db, 'CREATE TABLE IF NOT EXISTS helpers (id TEXT PRIMARY KEY, body TEXT NOT NULL)')
  // What its chats cost today: apart from them, so that a removed chat gives no dollars back.
  table(
    db,
    'CREATE TABLE IF NOT EXISTS helper_spent (helper TEXT PRIMARY KEY, day INTEGER NOT NULL, usd REAL NOT NULL, unpriced INTEGER NOT NULL DEFAULT 0)',
  )

  // What a bot has beside its row (HelperState), less its talk, which is a chat's own mark. Apart from the row: a client
  // before 0.17.0 puts the row whole and knows none of this.
  table(db, 'CREATE TABLE IF NOT EXISTS helper_states (helper TEXT PRIMARY KEY, body TEXT NOT NULL)')
  // looked: when it looked last (bots/look.ts); day: the midnight of the day that it took stock of last.
  // merges: when it asked last for the right to merge. stale: it closes its day, and its conversation starts afresh
  // once that turn is over; fresh: the midnight of the day that it did so for (bots/look.ts).
  type Kept = Omit<HelperState, 'talk' | 'next'> & {
    looked?: number
    day?: number
    merges?: number
    stale?: { talk: SessionId; seq: number } // seq: the last event before the words that close the day
    fresh?: number
    since?: number // from when its next look tells: the news of the looks before were not the bot's (sift.ts)
  }
  const state = (id: HelperId): Kept => {
    const r = db.query<{ body: string }, Bind>('SELECT body FROM helper_states WHERE helper = ?').get(id)
    const x = { every: LOOK_MINUTES.usual, wakes: [], ...(r && o.redactStored(JSON.parse(r.body) as Partial<Kept>)) }
    // an event of duckdock, which no build that shipped wrote, would hear every project
    return { ...x, wakes: x.wakes.filter((w) => w.on.kind === 'schedule' || w.on.kind === 'forge') }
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
  const midnight = () => startOfDay(Date.now())
  const dayOf = (id: HelperId) =>
    db
      .query<{ usd: number; unpriced: number }, Bind>(
        'SELECT usd, unpriced FROM helper_spent WHERE helper = ? AND day = ?',
      )
      .get(id, midnight())
  const today = (id: HelperId) => dayOf(id)?.usd ?? 0
  // Its limit of the day is spent, whether the bots are on or not: a chat of its goes on while they are off.
  const spent = (id: HelperId) => {
    const max = get(id)?.maxUsd
    return max !== undefined && today(id) >= max
  }
  // What it starts by itself waits for tomorrow: a bot without a limit has one for this alone.
  const broke = (x: Helper) => today(x.id) >= (x.maxUsd ?? OWN_USD)
  // Why its chat may start no more work now. last: that chat's last user event: the human's own word goes over the limit
  // that they did not set.
  const stopped = (id: HelperId, last: SessionEvent | null) => {
    const x = get(id)
    return !!x && (spent(id) || (broke(x) && !byHand(last)))
  }
  // When it takes stock next, day being the one of the last time.
  const stockAt = (day?: number) =>
    new Date().setHours(day === midnight() ? 24 + limits.botMorning : limits.botMorning, 0, 0, 0)
  // When it looks by itself next; none: it is paused, or has no job.
  const next = (x: Helper) => {
    const { off, every, looked, day } = state(x.id)
    if (off || !hasJob(x) || !o.on()) return
    return broke(x)
      ? new Date().setHours(24, 0, 0, 0)
      : looked === undefined
        ? Date.now()
        : Math.min(looked + every * Duration.Minute, stockAt(day))
  }
  // The helper that may start work in the project now, with the rights that it has there; else why not.
  function free(id: HelperId, project: ProjectId): Helper | 'helper' | 'spent' | 'bots' {
    if (!o.on()) return 'bots'
    const x = get(id)
    if (!x || !hasJob(x) || !worksIn(x, project)) return 'helper'
    if (spent(id)) return 'spent'
    // nobody chose its rights for a project that the human does not trust
    return o.unsafe(project) ? { ...x, permission: 'ask' } : x
  }
  const has = (id: HelperId) => !!db.query<{ id: string }, Bind>('SELECT id FROM helpers WHERE id = ?').get(id)

  return {
    all,
    get,
    has,
    free,
    spent,
    broke,
    stopped,
    next,
    midnight,
    stockAt,
    on: o.on,
    state,
    setState,
    // Those that give the foreman an opinion on a kind of decision in the project now, by name.
    advisers: (kind: ForemanKind, project: ProjectId): Helper[] =>
      all().filter((x) => x.kinds?.includes(kind) && typeof free(x.id, project) === 'object'),
    // A turn of a chat of its or of a subchat of one, or an opinion, cost this. guess: some of it has no price.
    paid(id: HelperId, usd: number, guess = false) {
      if (usd > 0)
        db.query(`
          INSERT INTO helper_spent (helper, day, usd, unpriced) VALUES (?1, ?2, ?3, ?4)
          ON CONFLICT (helper) DO UPDATE
          SET day = ?2, usd = ?3 + iif(day = ?2, usd, 0), unpriced = max(?4, iif(day = ?2, unpriced, 0))
        `).run(id, midnight(), usd, Number(guess))
    },
    // Up to what size it may merge its own tasks of the factory: none once it is paused, or the bots are off.
    merges(id: HelperId): MergesAlone {
      const { off, may } = state(id)
      return off || !o.on() || !has(id) ? 'none' : mergesOf(may)
    },
    // Its part of the instructions of its chats, as it is now. talk: of its conversation with the human.
    brief(id: HelperId, talk = false) {
      const x = o.on() ? get(id) : null
      if (!x) return ''
      const { off, every, wakes, may, asks, quiet } = state(id)
      if (!hasJob(x)) return newText(o.projects().map((p) => `${p.name}${p.factory ? ' (has the factory)' : ''}`))
      const mine = o.projects().filter((p) => worksIn(x, p.id))
      return [
        `You work as "${x.name.replace(/\s+/g, ' ')}", a helper that the human made. Your job, in their words:\n${x.prompt}`,
        talk
          && talkText({
            ...{ every, off: !!off, may, asks, reach: o.reach(), quiet: !!quiet },
            projects: mine.map((p) => p.name),
            factories: mine.flatMap((p) => (p.factory && !o.unsafe(p.id) ? [p.name] : [])),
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
          unpriced: helpers.flatMap((x) => (dayOf(x.id)?.unpriced ? [x.id] : [])),
          kits: o.redactStored(o.kits()),
          state: Object.fromEntries(
            helpers.map((x) => {
              const { looked: _, day: _d, merges: _m, stale: _s, fresh: _f, since: _n, ...s } = state(x.id),
                at = next(x)
              return [x.id, { ...s, ...(at !== undefined && { next: at }) }]
            }),
          ),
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
        if (!has(id)) throw new HostError('absent', `no helper ${id} on this host`)
        db.query('DELETE FROM helpers WHERE id = ?').run(id) // its state stays: the human may bring it back
        return {}
      },
    },
  }
}
