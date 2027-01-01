// The human's one talk with the foreman about every line of the host: one call without tools an answer. It moves nothing
// by itself: hostd puts a queued task first on the human's order or button, takes another step of TALK_DOES on their
// button alone, and keeps an order for the foreman on their yes. A project whose foreman is off is not in it.
import { Duration, isoDay } from '../../lib/time.ts'
import {
  ACTS,
  actsOf,
  FOREMAN_USD,
  type FactoryLineTalk,
  HostError,
  HUMAN_BY,
  isOffLine,
  needOf,
  type ForemanFacts,
  type OthersFacts,
  noteHolds,
  type Params,
  placeOf,
  type ProjectId,
  rerank,
  type Result,
  type SessionId,
  shelved,
  TALK_DOES,
  type TalkDo,
  waitOf,
} from '../../protocol.ts'
import type { Ctx, Deps } from './factory.ts'
import { foremanModel } from './policy/foreman.ts'
import {
  inTurn,
  TALK_SYSTEM,
  talkAsk,
  TALKED,
  type TalkLine,
  type TalkTask,
  talkSays,
  waitsSay,
} from './policy/talk.ts'
import { headOf } from './policy/text.ts'
import { keysOf, type LineTalkRow } from './store/store.ts'

const LANDED = 20,
  LANDED_DAYS = 14
// saw: the projects that the answer was made from.
type Body = Pick<FactoryLineTalk, 'acts' | 'order' | 'did'> & { saw: readonly ProjectId[] }
const NONE: Body = { acts: [], order: null, did: null, saw: [] }
const bodyOf = (x: LineTalkRow): Body => (x.body ? (JSON.parse(x.body) as Body) : NONE) // this file's own

export function createLineTalk(cx: Deps, mods: () => Ctx) {
  const { config, db, get, halted, logHere, memory, must, raw, sessions, settings, store } = cx
  let flying: number | undefined // the question under way

  const lineIds = () =>
    db
      .projects()
      .map((p) => p.id)
      .filter((id) => {
        const c = config(id)
        return !!c && !!foremanModel(c.foreman)
      })
  const view = (x: LineTalkRow): FactoryLineTalk => {
    const { saw: _, ...body } = bodyOf(x)
    return {
      id: x.id,
      ask: x.ask,
      say: x.say,
      ts: x.ts,
      // a row still asked with no call under way was cut by a restart
      state: x.state === 'asked' && flying !== x.id ? 'failed' : x.state,
      ...body,
    }
  }
  const chatOf = (id: string | null | undefined) => (id ? db.get(id as SessionId) : undefined)
  const row = (id: number) => {
    const x = store.lineTalk().find((y) => y.id === id)
    if (!x) throw new HostError('stale', 'this part of the talk is gone')
    return x
  }
  const cut = "the foreman's answer was cut by a restart"
  for (const x of store.lineTalk())
    if (x.state === 'asked') {
      store.setLineTalk(x.id, { state: 'failed' })
      if (x.chat) sessions.foremanSaid(x.chat, x.id, { text: cut, failed: true })
    }

  const rowsOf = (project: ProjectId) => store.listItems(project).filter((r) => !isOffLine(placeOf(r)))
  const tasksOf = (project: ProjectId): TalkTask[] => {
    const queue = store.queueOf(project).map((x) => x.key)
    return rowsOf(project).map((r) => {
      const i = mods().lightView(r)
      return {
        project,
        key: r.key,
        at: queue.indexOf(r.key),
        title: headOf(r),
        place: placeOf(r),
        // cleaned whole, before a cut may leave a part of a secret
        waits: waitsSay(mods().cleaner(r)({ waits: i.waits, why: i.why, pr: i.pr, verdict: cx.verdictOf(r) })),
        human: !!needOf(i),
        seen: seenOf(r),
        can: TALK_DOES.filter((d) => (d === 'first' ? queue.indexOf(r.key) > 0 : actsOf(i, Date.now()).includes(d))),
        blockedBy: r.blocked ? keysOf(r.blocked_by) : [],
        usd: i.costUsd,
      }
    })
  }

  // Puts a queued task at the head of its queue; false: it is not queued now.
  const goFirst = (project: ProjectId, key: string): boolean => {
    const queue = store.queueOf(project),
      ranks = queue.some((y) => y.key === key) ? rerank(queue, key, queue[0]!.key) : null
    if (!ranks) return false
    raw.transaction(() => {
      for (const y of ranks) store.setRank(project, y.key, y.rank)
      logHere(must(project, key), 'first in the queue: you told the foreman', { by: HUMAN_BY })
    })()
    return true
  }
  // The task as it stands: what a step on it was offered for.
  const seenOf = (r: { run: number; ver: number }) => `${r.run}.${r.ver}`
  // The human's step on a task, by their button; first by their word too. seen: the task as they read it; one that
  // moved since is another's wait. Refused: kind stale.
  async function take(project: ProjectId, key: string, what: TalkDo, seen?: string) {
    const no = () => new HostError('stale', `${key} is not open to it now`)
    if (what === 'first') {
      if (!goFirst(project, key)) throw no()
      return
    }
    const r = get(project, key),
      on = ACTS[what].on,
      wait = r && on ? waitOf(mods().lightView(r), on)?.id : undefined
    if (!r || seenOf(r) !== seen) throw no()
    try {
      await mods().act({ project, key, ...(wait && { wait }), act: { do: what } })
    } catch (e) {
      // a stop parks the task, then ends its chats' turns: the task is stopped whatever that end answers
      const now = get(project, key)
      if (what !== 'stop' || !now?.hold) throw e
      cx.logHere(now, `stopped, but a chat's turn did not end: ${(e as Error)?.message ?? e}`)
    }
  }
  const didOf = (a: { do: TalkDo; project: ProjectId; key: string; title: string }, done: boolean) => ({
    ...{ project: a.project, key: a.key, title: a.title, done },
    ...(a.do !== 'first' && { do: a.do }),
  })

  const moneyOf = (project: ProjectId, cap: number | false | undefined, now: number) => {
    const usd = (n: number) => `$${n.toFixed(2)}`,
      week = store
        .listItems(project)
        .filter((r) => r.updated_at >= now - 7 * Duration.Day)
        .reduce((n, r) => n + mods().lightView(r).costUsd, 0)
    return `The tasks that moved in the last 7 days cost ${usd(week)} in all, each over its whole life. ${cap ? `Of that, ${usd(mods().weekSpent(project))} of ${usd(cap)} a week went on work that the line took with no go from the human. ` : ''}You yourself spent ${usd(store.adviceUsd(project, now - Duration.Day))} in the last day.`
  }

  const lineOf = (id: ProjectId, now: number): TalkLine => ({
    id,
    name: db.project(id)?.name ?? '',
    queued: store.queueOf(id).length,
    landed: store.landedLast(id, now - LANDED_DAYS * Duration.Day, LANDED).map((x) => ({ title: headOf(x), ts: x.ts })),
    money: moneyOf(id, config(id)?.weekUsd, now),
    halted: !!halted(id),
    notes: memory
      .list({ kind: 'foreman', id })
      .notes.filter((x) => noteHolds(x, now))
      .map((x) => x.text),
    offers: [
      ...mods()
        .offersOpen(id)
        .map((o) => o.question),
    ],
  })

  // The answers before row id, as a model may read them: from a chat only payer's own reads them.
  const before = (id: number, payer?: ProjectId) =>
    store
      .lineTalk()
      .filter(
        (x) =>
          x.id < id && x.state === 'ready' && (!x.chat || (!!payer && chatOf(x.chat)?.workspace.projectId === payer)),
      )
      .map((x) => ({ ask: x.ask, say: x.say, ts: x.ts, saw: [...bodyOf(x).saw] }))
  function facts(): ForemanFacts {
    const now = Date.now(),
      ids = lineIds()
    return mods().cleaner(...ids.flatMap(rowsOf))({
      lines: ids.map((x) => lineOf(x, now)),
      tasks: ids.flatMap(tasksOf),
      talk: before(Infinity).slice(-3 * TALKED), // the host that asks leaves out what it may not read
    })
  }

  // payer: the project whose foreman's model answers, on its dollars. also: the lines of the human's other hosts.
  async function answer(
    payer: ProjectId,
    id: number,
    asked: string,
    { calm, chat, also }: { calm: boolean; chat?: string; also?: OthersFacts },
  ) {
    const now = Date.now(),
      here = lineIds(),
      clean = mods().cleaner(...here.flatMap(rowsOf)),
      own = facts(),
      lines = [...own.lines, ...(also?.lines.filter((x) => !here.includes(x.id)) ?? [])],
      ids = lines.map((x) => x.id),
      all = [...own.tasks, ...(also?.tasks ?? [])]
    const tasks = clean(inTurn(ids.map((x) => all.filter((y) => y.project === x))))
    // the answers before, each made only from projects whose foreman is on now, or whose host cannot say
    const may = [...ids, ...(also?.away ?? [])],
      said = [...before(id, payer), ...(also?.talk ?? [])].filter((x) => x.saw.every((y) => may.includes(y)))
    const text = talkAsk(
      clean({
        lines,
        tasks,
        chat,
        before: said.toSorted((x, y) => x.ts - y.ts).slice(-TALKED),
        ask: asked,
        today: isoDay(now),
      }),
    )
    const out = await mods().askModel(payer, 'factory: foreman', TALK_SYSTEM, text)
    if (cx.down) return null
    const x = out && talkSays(out.text, asked, tasks, ids, here, Date.now(), clean, calm)
    if (!x) return null
    const { first, say, ...rest } = x
    // the human's order, on the queue as it is now: hostd says how it went, the model never
    const done = !!first && goFirst(first.project, first.key),
      did = first && { project: first.project, key: first.key, title: first.title, done }
    store.setLineTalk(id, { state: 'ready', say, body: JSON.stringify({ ...rest, did, saw: ids } satisfies Body) })
    return { say, did }
  }

  // The answer comes with the next read: the store's change tells the clients.
  // calm: the human's words move nothing, even an order: it is offered as a step.
  function lineAsk(p: Params<'factory.chat_ask'>, { calm }: { calm: boolean }): Result<'factory.chat_ask'> {
    const was = p.again === undefined ? undefined : row(p.again),
      // asked again: in the chat that it came from, while that is there
      from = chatOf(was?.chat),
      session = p.session ?? (from && !shelved(from) ? from.id : undefined),
      text = settings.redact(p.text.trim()),
      ids = lineIds(),
      // a chat is read by its own project's model alone
      at = chatOf(session)?.workspace.projectId,
      may = at ? ids.filter((x) => x === at) : ids
    if (session && !at) throw new HostError('absent', `no session ${session}`)
    if (!text) throw new Error('say something to the foreman')
    if (!may.length) throw new Error(at ? 'the foreman is off in this project' : 'the foreman is off')
    if (flying !== undefined) throw new HostError('busy', 'the foreman still answers')
    // the one with the most dollars left first, the next one if its model gives no answer
    const left = (x: ProjectId) =>
        (config(x)?.foreman?.maxUsd ?? FOREMAN_USD) - store.adviceUsd(x, Date.now() - Duration.Day),
      payers = may.filter((x) => !mods().spent(x)).toSorted((x, y) => left(y) - left(x))
    if (!payers.length) throw new Error("the foreman's daily limit is spent")
    // the words as the chat hides its own secrets in them
    const chat = session && sessions.foremanReads(session, text),
      ask = chat ? chat.text : text
    if (was) store.dropLineTalk(was.id)
    const id = store.putLineTalk(ask, Date.now(), session ?? null)
    if (session) sessions.foremanCalled(session, id, ask)
    flying = id
    const answered = async () => {
      for (const payer of payers) {
        const x = await answer(payer, id, ask, { calm, chat: chat?.said, also: p.also })
        if (x || cx.down) return x
      }
      return null
    }
    void answered()
      .catch(() => null)
      .then((x) => {
        if (cx.down) return
        if (!x) store.setLineTalk(id, { state: 'failed' })
        if (session)
          sessions.foremanSaid(
            session,
            id,
            x
              ? {
                  text: x.say,
                  ...(x.did && { did: { title: x.did.title, done: x.did.done } }),
                }
              : { text: 'the foreman did not answer', failed: true },
          )
      })
      .finally(() => {
        flying = undefined
        if (!cx.down) cx.answered()
      })
    return { id }
  }

  return {
    lineAsk,
    api: {
      chat_facts: facts,
      chat(): Result<'factory.chat'> {
        const ids = lineIds()
        return {
          lines: settings.redactStored(store.lineTalk().map(view)),
          off: !ids.length,
          spent: ids.length > 0 && ids.every((x) => mods().spent(x)),
          usd: ids.reduce((n, x) => n + store.adviceUsd(x, Date.now() - Duration.Day), 0),
          maxUsd: ids.reduce((n, x) => n + (config(x)?.foreman?.maxUsd ?? FOREMAN_USD), 0),
        }
      },
      chat_ask: (p: Params<'factory.chat_ask'>): Result<'factory.chat_ask'> => lineAsk(p, { calm: false }),
      async chat_do(p: Params<'factory.chat_do'>): Promise<Result<'factory.chat_do'>> {
        const here = (x: ProjectId) => !!db.project(x)
        const what = TALK_DOES.find((d) => d === p.do)
        if (p.id === undefined) {
          if (!what || !p.project || !p.key) throw new Error('a step without its answer names its task')
          await take(p.project, p.key, what, p.seen)
          return {}
        }
        const x = row(p.id),
          b = bodyOf(x)
        if (what) {
          const same = (y: Body['acts'][number]) => y.do === what && y.project === p.project && y.key === p.key,
            a = b.acts.find(same)
          if (!a) throw new HostError('stale', 'this step is done or has changed')
          if (here(a.project)) await take(a.project, a.key, what, a.seen)
          const now = bodyOf(row(p.id)) // read again: the order beside it may be answered meanwhile
          store.setLineTalk(x.id, {
            body: JSON.stringify({
              ...now,
              acts: now.acts.filter((y) => !same(y)),
              did: didOf({ ...a, do: what }, true),
            } satisfies Body),
          })
          return {}
        }
        const { order } = b
        if (order?.state !== 'open') throw new HostError('stale', 'this is answered or has changed')
        if (p.do === 'keep')
          for (const id of order.project ? [order.project].filter(here) : lineIds())
            memory.save(
              { kind: 'foreman', id },
              { kind: 'order', text: order.text, ...(order.until && { until: order.until }) },
              { by: 'human' },
            )
        store.setLineTalk(x.id, {
          body: JSON.stringify({ ...b, order: { ...order, state: p.do === 'keep' ? 'kept' : 'left' } } satisfies Body),
        })
        return {}
      },
    },
  }
}
