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
  queueOf,
  type Result,
} from '../protocol.ts'
import { backendOf } from './decide.ts'
import { headOf } from './factory-policy-causes.ts'
import { foremanModel } from './factory-policy-foreman.ts'
import { TALK_SYSTEM, talkAsk, TALKED, type TalkTask, talkSays } from './factory-policy-talk.ts'
import { DAY } from './factory-policy.ts'
import { keysOf, type LineTalkRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'

const LANDED = 20,
  LANDED_DAYS = 14
type Body = Pick<FactoryLineTalk, 'acts' | 'order' | 'did'>
const NONE: Body = { acts: [], order: null, did: null }
const bodyOf = (x: LineTalkRow): Body => (x.body ? (JSON.parse(x.body) as Body) : NONE) // this file's own

// The human's talk with the foreman about the whole line: one call without tools an answer. It moves nothing by itself:
// hostd puts a queued task first on the human's order or button, and keeps an order for the foreman on their yes.
export function createLineTalk(cx: Deps, mods: () => Ctx) {
  const { config, halted, memory, sessions, settings, store } = cx
  const flying = new Map<ProjectId, number>() // the question under way

  const view = (x: LineTalkRow): FactoryLineTalk => ({
    id: x.id,
    ask: x.ask,
    say: x.say,
    ts: x.ts,
    // a row still asked with no call under way was cut by a restart
    state: x.state === 'asked' && flying.get(x.project) !== x.id ? 'failed' : x.state,
    ...bodyOf(x),
  })
  const row = (project: ProjectId, id: number) => {
    const x = store.lineTalk(project).find((y) => y.id === id)
    if (!x) throw new HostError('stale', 'this part of the talk is gone')
    return x
  }

  const rowsOf = (project: ProjectId) => store.listItems(project).filter((r) => !isOffLine(placeOf(r)))
  // those that wait for the human first: the model reads the first of a long line
  const tasksOf = (project: ProjectId): TalkTask[] =>
    rowsOf(project)
      .map((r) => {
        const i = mods().lightView(r),
          need = needOf(i)
        return {
          key: r.key,
          title: headOf(r),
          place: placeOf(r),
          waits: [...new Set(i.waits.map((w) => w.kind))].join(', '),
          human: !!need,
          blockedBy: r.blocked ? keysOf(r.blocked_by) : [],
          usd: i.costUsd,
        }
      })
      .sort((x, y) => +y.human - +x.human)

  const queueNow = (project: ProjectId) => queueOf(store.queuedRanks(project), (x) => x.created_at).map((x) => x.key)
  const moneyOf = (project: ProjectId, cap: number | false | undefined, now: number) => {
    const usd = (n: number) => `$${n.toFixed(2)}`,
      week = store
        .listItems(project)
        .filter((r) => r.updated_at >= now - 7 * DAY)
        .reduce((n, r) => n + mods().lightView(r).costUsd, 0)
    return `The tasks that moved in the last 7 days cost ${usd(week)} in all, each over its whole life. ${cap ? `Of that, ${usd(mods().weekSpent(project))} of ${usd(cap)} a week went on work that the line took with no go from the human. ` : ''}You yourself spent ${usd(store.adviceUsd(project, now - DAY))} in the last day.`
  }

  async function answer(project: ProjectId, id: number, asked: string, calm: boolean) {
    const c = config(project),
      model = foremanModel(c?.foreman)!,
      now = Date.now()
    const secrets = rowsOf(project)
      .flatMap((r) => store.chatsOf(r))
      .flatMap((b) => (b.session ? [sessions.secrets(b.session)] : []))
    const clean = <T>(v: T) => settings.redact(v, ...secrets)
    const tasks = clean(tasksOf(project)),
      queue = queueNow(project)
    const text = talkAsk(
      clean({
        tasks,
        queue,
        landed: store.landedLast(project, now - LANDED_DAYS * DAY, LANDED).map((x) => ({
          title: headOf(x),
          ts: x.ts,
        })),
        money: moneyOf(project, c?.weekUsd, now),
        halted: !!halted(project),
        notes: memory.list({ kind: 'foreman', id: project }).notes.filter((x) => noteHolds(x, now)),
        offers: [
          ...store.causesProposed(project).map((x) => mods().causeView(x).question),
          ...mods()
            .offersOpen(project)
            .map((o) => (o.kind === 'first' ? `Put "${o.title}" first in the queue?` : o.question)),
        ],
        before: store
          .lineTalk(project)
          .filter((x) => x.id < id && x.state === 'ready')
          .slice(-TALKED),
        ask: asked,
        today: new Date(now).toLocaleDateString('sv'),
      }),
    )
    const out = await backendOf(model, mods().modelEnv(project, 'factory: foreman')).call(TALK_SYSTEM, text, [])
    if (cx.down) return
    store.putCauseUsd(project, out.usd, Date.now()) // the foreman's, by the project
    const x = talkSays(out.text, asked, tasks, queue, Date.now(), clean, calm)
    if (!x) return store.setLineTalk(id, { state: 'failed' })
    const { first, say, ...rest } = x
    // the human's order, on the queue as it is now: hostd says how it went, the model never
    const done = !!first && mods().goFirst(project, first.key),
      did = first && { key: first.key, title: first.title, done }
    store.setLineTalk(id, { state: 'ready', say, body: JSON.stringify({ ...rest, did } satisfies Body) })
  }

  // The answer comes with the next read: the store's change tells the clients.
  function put(p: Params<'factory.chat_ask'>, calm: boolean): Result<'factory.chat_ask'> {
    const text = settings.redact(p.text.trim())
    if (!text) throw new Error('say something to the foreman')
    if (!foremanModel(config(p.project)?.foreman)) throw new Error('the foreman is off in this project')
    if (flying.has(p.project)) throw new HostError('busy', 'the foreman still answers')
    if (mods().spent(p.project)) throw new Error("the foreman's daily limit is spent")
    if (p.again !== undefined) store.dropLineTalk(row(p.project, p.again).id)
    const id = store.putLineTalk(p.project, text, Date.now())
    flying.set(p.project, id)
    void answer(p.project, id, text, calm)
      .catch(() => {
        if (!cx.down) store.setLineTalk(id, { state: 'failed' })
      })
      .finally(() => {
        flying.delete(p.project)
        if (!cx.down) cx.answered()
      })
    return { id }
  }

  return {
    // calm: the human's words move nothing, even an order: it is offered as a step.
    lineAsk: (p: Params<'factory.chat_ask'>, { calm }: { calm: boolean }) => put(p, calm),
    api: {
      chat(p: Params<'factory.chat'>): Result<'factory.chat'> {
        const c = config(p.project)
        return {
          lines: settings.redactStored(store.lineTalk(p.project).map(view)),
          off: !foremanModel(c?.foreman),
          spent: mods().spent(p.project),
          maxUsd: c?.foreman?.maxUsd ?? FOREMAN_USD,
        }
      },
      chat_ask: (p: Params<'factory.chat_ask'>): Result<'factory.chat_ask'> => put(p, false),
      chat_do(p: Params<'factory.chat_do'>): Result<'factory.chat_do'> {
        const x = row(p.project, p.id),
          b = bodyOf(x)
        if (p.do === 'first') {
          const a = b.acts.find((y) => y.do === 'first' && y.key === p.key)
          if (!a) throw new HostError('stale', 'this step is done or has changed')
          if (!mods().goFirst(p.project, a.key)) throw new HostError('stale', `${a.key} is not queued now`)
          store.setLineTalk(x.id, {
            body: JSON.stringify({
              ...b,
              acts: b.acts.filter((y) => y !== a),
              did: { key: a.key, title: a.title, done: true },
            } satisfies Body),
          })
          return {}
        }
        if (b.order?.state !== 'open') throw new HostError('stale', 'this is answered or has changed')
        if (p.do === 'keep')
          memory.save(
            { kind: 'foreman', id: p.project },
            { kind: 'order', text: b.order.text, ...(b.order.until && { until: b.order.until }) },
            { by: 'human' },
          )
        store.setLineTalk(x.id, {
          body: JSON.stringify({
            ...b,
            order: { ...b.order, state: p.do === 'keep' ? 'kept' : 'left' },
          } satisfies Body),
        })
        return {}
      },
    },
  }
}
