import {
  FOREMAN_USD,
  type FactoryLineTalk,
  HostError,
  isOffLine,
  needOf,
  noteHolds,
  type Params,
  placeOf,
  type ProjectId,
  type Result,
  type SessionId,
  shelved,
} from '../protocol.ts'
import { headOf } from './factory-policy-causes.ts'
import { foremanModel } from './factory-policy-foreman.ts'
import { inTurn, TALK_SYSTEM, talkAsk, TALKED, type TalkLine, type TalkTask, talkSays } from './factory-policy-talk.ts'
import { DAY } from './factory-policy.ts'
import { keysOf, type LineTalkRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'

const LANDED = 20,
  LANDED_DAYS = 14
// saw: the projects that the answer was made from.
type Body = Pick<FactoryLineTalk, 'acts' | 'order' | 'did'> & { saw: readonly ProjectId[] }
const NONE: Body = { acts: [], order: null, did: null, saw: [] }
const bodyOf = (x: LineTalkRow): Body => (x.body ? (JSON.parse(x.body) as Body) : NONE) // this file's own

// The human's one talk with the foreman about every line of the host: one call without tools an answer. It moves nothing
// by itself: hostd puts a queued task first on the human's order or button, and keeps an order for the foreman on their
// yes. A project whose foreman is off is not in it.
export function createLineTalk(cx: Deps, mods: () => Ctx) {
  const { config, db, halted, memory, sessions, settings, store } = cx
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
        waits: [...new Set(i.waits.map((w) => w.kind))].join(', '),
        human: !!needOf(i),
        blockedBy: r.blocked ? keysOf(r.blocked_by) : [],
        usd: i.costUsd,
      }
    })
  }

  const moneyOf = (project: ProjectId, cap: number | false | undefined, now: number) => {
    const usd = (n: number) => `$${n.toFixed(2)}`,
      week = store
        .listItems(project)
        .filter((r) => r.updated_at >= now - 7 * DAY)
        .reduce((n, r) => n + mods().lightView(r).costUsd, 0)
    return `The tasks that moved in the last 7 days cost ${usd(week)} in all, each over its whole life. ${cap ? `Of that, ${usd(mods().weekSpent(project))} of ${usd(cap)} a week went on work that the line took with no go from the human. ` : ''}You yourself spent ${usd(store.adviceUsd(project, now - DAY))} in the last day.`
  }

  const lineOf = (id: ProjectId, now: number): TalkLine => ({
    id,
    name: db.project(id)?.name ?? '',
    queued: store.queueOf(id).length,
    landed: store.landedLast(id, now - LANDED_DAYS * DAY, LANDED).map((x) => ({ title: headOf(x), ts: x.ts })),
    money: moneyOf(id, config(id)?.weekUsd, now),
    halted: !!halted(id),
    notes: memory.list({ kind: 'foreman', id }).notes.filter((x) => noteHolds(x, now)),
    offers: [
      ...store.causesProposed(id).map((x) => mods().causeView(x).question),
      ...mods()
        .offersOpen(id)
        .map((o) => (o.kind === 'first' ? `Put "${o.title}" first in the queue?` : o.question)),
    ],
  })

  // The talk before, as the payer's model may read it: no answer from a chat of another project, or from a project whose
  // foreman is off now.
  const before = (id: number, payer: ProjectId, ids: readonly ProjectId[]) =>
    store
      .lineTalk()
      .filter(
        (x) =>
          x.id < id
          && x.state === 'ready'
          && (!x.chat || chatOf(x.chat)?.workspace.projectId === payer)
          && bodyOf(x).saw.every((y) => ids.includes(y)),
      )
      .slice(-TALKED)

  // payer: the project whose foreman's model answers, on its dollars.
  async function answer(payer: ProjectId, id: number, asked: string, calm: boolean, chat?: string) {
    const now = Date.now(),
      ids = lineIds(),
      clean = mods().cleaner(...ids.flatMap(rowsOf))
    const tasks = clean(inTurn(ids.map(tasksOf)))
    const text = talkAsk(
      clean({
        lines: ids.map((x) => lineOf(x, now)),
        tasks,
        chat,
        before: before(id, payer, ids),
        ask: asked,
        today: new Date(now).toLocaleDateString('sv'),
      }),
    )
    const out = await mods().askModel(payer, 'factory: foreman', TALK_SYSTEM, text)
    if (cx.down) return null
    const x = out && talkSays(out.text, asked, tasks, ids, Date.now(), clean, calm)
    if (!x) return null
    const { first, say, ...rest } = x
    // the human's order, on the queue as it is now: hostd says how it went, the model never
    const done = !!first && mods().goFirst(first.project, first.key),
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
    const left = (x: ProjectId) => (config(x)?.foreman?.maxUsd ?? FOREMAN_USD) - store.adviceUsd(x, Date.now() - DAY),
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
        const x = await answer(payer, id, ask, calm, chat?.said)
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
              ? { text: x.say, ...(x.did && { did: { title: x.did.title, done: x.did.done } }) }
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
      chat(): Result<'factory.chat'> {
        const ids = lineIds()
        return {
          lines: settings.redactStored(store.lineTalk().map(view)),
          off: !ids.length,
          spent: ids.length > 0 && ids.every((x) => mods().spent(x)),
          usd: ids.reduce((n, x) => n + store.adviceUsd(x, Date.now() - DAY), 0),
          maxUsd: ids.reduce((n, x) => n + (config(x)?.foreman?.maxUsd ?? FOREMAN_USD), 0),
        }
      },
      chat_ask: (p: Params<'factory.chat_ask'>): Result<'factory.chat_ask'> => lineAsk(p, { calm: false }),
      chat_do(p: Params<'factory.chat_do'>): Result<'factory.chat_do'> {
        const x = row(p.id),
          b = bodyOf(x)
        if (p.do === 'first') {
          const a = b.acts.find((y) => y.do === 'first' && y.project === p.project && y.key === p.key)
          if (!a) throw new HostError('stale', 'this step is done or has changed')
          if (!mods().goFirst(a.project, a.key)) throw new HostError('stale', `${a.key} is not queued now`)
          store.setLineTalk(x.id, {
            body: JSON.stringify({
              ...b,
              acts: b.acts.filter((y) => y !== a),
              did: { project: a.project, key: a.key, title: a.title, done: true },
            } satisfies Body),
          })
          return {}
        }
        const { order } = b
        if (order?.state !== 'open') throw new HostError('stale', 'this is answered or has changed')
        if (p.do === 'keep')
          for (const id of order.project ? [order.project] : lineIds())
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
