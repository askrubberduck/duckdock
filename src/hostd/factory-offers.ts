import {
  HostError,
  type FactoryOffer,
  isReviewFail,
  noteHolds,
  placeOf,
  type Params,
  type ProjectId,
  queueOf,
  rerank,
  type Result,
  titleOf,
} from '../protocol.ts'
import { human } from './approval-review.ts'
import { backendOf } from './decide.ts'
import { headOf } from './factory-policy-causes.ts'
import { foremanModel } from './factory-policy-foreman.ts'
import {
  againAsk,
  againSaid,
  firstOf,
  fresh,
  OFFER_DAYS,
  OFFER_SYSTEM,
  OFFER_TIMES,
  type OfferBody,
  roomFor,
  ruleAsk,
  ruleSaid,
  SAID,
  SAID_CHARS,
  standsAt,
  type Stopped,
  STOPS,
  taskAsk,
  taskSaid,
} from './factory-policy-offers.ts'
import { DAY } from './factory-policy.ts'
import { keysOf, type OfferRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'

const bodyOf = (x: OfferRow) => JSON.parse(x.body) as OfferBody // this file's own

// What the foreman proposes by itself, OFFERS_A_DAY a project at most: once a day its model reads what the human keeps
// asking the agents of the chats, and what stopped tasks on the line; a queued task that others wait for needs no
// model. The human's yes acts, and hostd does it. A declined one never comes again.
export function createOffers(cx: Deps, mods: () => Ctx) {
  const { config, db, get, halted, logHere, memory, must, raw, sessions, settings, store } = cx
  let busy = false
  // share: of the foreman's dollars a day, as the causes'.
  const ask = async (project: ProjectId, text: string, share: number) => {
    const model = foremanModel(config(project)?.foreman)
    if (!model || cx.down || mods().spent(project, 0, share)) return null
    const out = await backendOf(model, mods().modelEnv(project, 'factory: proposals')).call(OFFER_SYSTEM, text, [])
    if (cx.down) return null
    store.putCauseUsd(project, out.usd, Date.now())
    return out
  }
  const lineOf = (project: ProjectId) => ({
    queue: queueOf(store.queuedRanks(project), (x) => x.created_at).map((x) => x.key),
    tasks: store
      .linksOf(project)
      .map((x) => ({ key: x.key, place: placeOf(x), blockedBy: x.blocked ? keysOf(x.blocked_by) : [] })),
  })
  const offers = <K extends OfferBody['kind']>(project: ProjectId, kind: K, state?: OfferRow['state']) =>
    store
      .offersOf(project)
      .filter((x) => !state || x.state === state)
      .map(bodyOf)
      .filter((x): x is Extract<OfferBody, { kind: K }> => x.kind === kind)
  const put = (project: ProjectId, x: OfferBody, usd: number) =>
    roomFor(store.offersOf(project), Date.now()) && store.putOffer(project, JSON.stringify(x), usd, Date.now())

  function first(project: ProjectId) {
    const { queue, tasks } = lineOf(project)
    // one that is no longer what it was asked for asks nothing
    for (const x of store.offersOpen(project)) {
      const b = bodyOf(x)
      if (b.kind === 'first' && !((standsAt(b.key, queue, tasks)?.place ?? 0) > 1))
        store.setOffer(x.id, { state: 'gone' })
    }
    const key = firstOf(
      queue,
      tasks,
      offers(project, 'first').map((x) => x.key),
    )
    if (key) put(project, { kind: 'first', key }, 0)
  }
  async function rule(project: ProjectId, since: number) {
    const secrets = new Map<string, Record<string, string>>()
    const sent = db
        .sentIn(project, since, SAID_CHARS)
        .filter((e) => human(e) && !e.automation && !e.planFrom && e.text.trim() && !e.text.startsWith('/'))
        .slice(-SAID)
        .map((e) => {
          const s = secrets.get(e.session) ?? sessions.secrets(e.session)
          secrets.set(e.session, s)
          return { text: settings.redact(e.text.trim(), s), ts: e.ts }
        }),
      said = fresh(sent, offers(project, 'rule'))
    if (said.length < OFFER_TIMES) return
    const eff = settings.get({ project }).effective,
      declined = offers(project, 'rule', 'declined'),
      rules = [...(eff.agentRules ?? []), ...offers(project, 'rule', 'open').map((x) => x.rule)] // those they read now too
    const out = await ask(
      project,
      ruleAsk({ said, rules: settings.redact([eff.prompt, ...rules].filter(Boolean).join('\n')), declined }),
      0.5,
    )
    const x =
      out && ruleSaid(out.text, said, [...rules, ...offers(project, 'rule').map((y) => y.rule)], settings.redact)
    if (x) put(project, x, out.usd)
  }
  async function task(project: ProjectId, since: number) {
    const all = store.logOf(project).flatMap((l): Stopped[] => {
        const r = l.ts >= since && l.reason ? get(project, l.key) : null
        // a failed review is the causes' (factory-causes.ts); what the human did is no trouble
        if (!r || l.by || !['hold', 'escaped'].includes(l.to_state) || isReviewFail(l)) return []
        const sec = store.chatsOf(r).flatMap((b) => (b.session ? [sessions.secrets(b.session)] : []))
        const [title, text] = settings.redact([headOf(r), l.reason!], ...sec)
        return [{ key: l.key, title: title!, text: text!, ts: l.ts }]
      }),
      stopped = fresh(all, offers(project, 'task'))
    if (new Set(stopped.map((x) => x.key)).size < 2) return
    const declined = offers(project, 'task', 'declined'),
      some = stopped.slice(-STOPS)
    const out = await ask(
      project,
      taskAsk({
        stopped: some,
        open: settings.redact([
          ...offers(project, 'task', 'open').map((x) => titleOf(x.task)),
          ...store.onLine(project).map((x) => titleOf(x.prompt)),
        ]),
        causes: settings.redact(store.causesOf(project).map((c) => c.name)),
        notes: settings.redact(
          memory
            .list({ kind: 'foreman', id: project })
            .notes.filter((x) => noteHolds(x, Date.now()))
            .map((x) => x.text),
        ),
        declined,
      }),
      0.5,
    )
    const x =
      out
      && taskSaid(
        out.text,
        some,
        offers(project, 'task').map((y) => y.question),
        settings.redact,
      )
    if (x) put(project, x, out.usd)
  }
  // One project after another. Each day's look is marked first: a failed call or a restart loses it, and none is paid for twice.
  async function offersLook() {
    if (busy) return
    busy = true
    try {
      for (const { id } of db.projects()) {
        const on = () => !cx.down && !halted(id) && !!foremanModel(config(id)?.foreman) && !!config(id)
        if (!on()) continue
        first(id)
        const now = Date.now()
        if (now - store.offersLooked(id) < DAY || !roomFor(store.offersOf(id), now)) continue
        store.lookedOffers(id, now)
        for (const look of [rule, task]) if (on()) await look(id, now - OFFER_DAYS * DAY).catch(() => {}) // no answer: tomorrow
      }
    } finally {
      busy = false
    }
  }

  // null: a queued task that has gone from the queue, or leads it.
  function viewOf(x: OfferRow, line: ReturnType<typeof lineOf>): FactoryOffer | null {
    const b = bodyOf(x),
      base = { id: x.id, project: x.project, usd: x.usd, ts: x.ts, updatedAt: x.updated_at }
    if (b.kind !== 'first') return { ...base, ...b }
    const at = standsAt(b.key, line.queue, line.tasks),
      r = get(x.project, b.key)
    return at && at.place > 1 && r ? { ...base, ...b, ...at, quotes: [], title: headOf(r) } : null
  }
  const offersOpen = (project: ProjectId | undefined): FactoryOffer[] => {
    const lines = new Map<ProjectId, ReturnType<typeof lineOf>>(),
      rows = store.offersOpen(project).filter((x) => config(x.project))
    for (const x of rows) if (!lines.has(x.project)) lines.set(x.project, lineOf(x.project))
    return settings.redactStored(rows.flatMap((x) => viewOf(x, lines.get(x.project)!) ?? []))
  }
  const open = (p: { project: ProjectId; id: number; at: number }) => {
    const x = store.offer(p.id)
    if (!x || x.project !== p.project) throw new Error(`no proposal ${p.id} in project ${p.project}`)
    if (x.state !== 'open' || x.updated_at !== p.at)
      throw new HostError('stale', 'this proposal is answered or has changed')
    return x
  }
  const rulesOf = (project: ProjectId) => settings.get({ project }).local?.agentRules ?? []
  // Puts a queued task at the head of its queue; false: it is not queued now.
  const goFirst = (project: ProjectId, key: string, reason = 'first in the queue: you told the foreman'): boolean => {
    const queue = queueOf(store.queuedRanks(project), (y) => y.created_at),
      ranks = queue.some((y) => y.key === key) ? rerank(queue, key, queue[0]!.key) : null
    if (!ranks) return false
    raw.transaction(() => {
      for (const y of ranks) store.setRank(project, y.key, y.rank)
      logHere(must(project, key), reason, { by: 'the human' })
    })()
    return true
  }
  // Its words are stored redacted already.
  function take(x: OfferRow): { key?: string; did: 'take' } {
    const b = bodyOf(x)
    if (b.kind === 'rule') {
      settings.setLocal({ project: x.project, patch: { agentRules: [...rulesOf(x.project), b.rule] } })
      store.setOffer(x.id, { state: 'taken' })
      return { did: 'take' }
    }
    return raw.transaction(() => {
      store.setOffer(x.id, { state: 'taken' })
      if (b.kind === 'task')
        return { did: 'take' as const, key: mods().putMade(x.project, b.from, b.task, "the foreman's proposal") }
      if (!goFirst(x.project, b.key, 'first in the queue: the foreman proposed it'))
        throw new HostError('stale', `${b.key} is not queued now`)
      return { did: 'take' as const }
    })()
  }
  return {
    api: {
      async offer(p: Params<'factory.offer'>): Promise<Result<'factory.offer'>> {
        if (p.do === 'undo') {
          const x = store.offer(p.id),
            b = x && x.project === p.project && x.state === 'taken' ? bodyOf(x) : null
          if (b?.kind !== 'rule') throw new Error(`no taken rule ${p.id} in project ${p.project}`)
          const rules = rulesOf(p.project),
            left = rules.filter((y) => y !== b.rule)
          if (left.length === rules.length)
            throw new Error("the rule was changed or removed: see the project's settings")
          settings.setLocal({ project: p.project, patch: { agentRules: left.length ? left : null } })
          store.setOffer(p.id, { state: 'declined' })
          return { did: 'undo' }
        }
        const x = open(p)
        if (p.do === 'take') return take(x)
        const decline = () => (store.setOffer(x.id, { state: 'declined' }), { did: 'decline' as const })
        if (p.do === 'decline') return decline()
        const said = p.text?.trim(),
          b = bodyOf(x)
        if (!said) throw new Error('say what to change')
        if (mods().spent(x.project)) throw new Error("the foreman's daily limit is spent")
        const v = viewOf(x, lineOf(x.project))
        if (!v) throw new HostError('stale', 'this proposal is answered or has changed')
        const text =
          v.kind === 'first'
            ? `Put "${v.title}" first in the queue: ${v.waits} tasks wait for it.`
            : v.kind === 'rule'
              ? `${v.question}\n${v.rule}`
              : `${v.question}\n${v.why}\n\n${v.task}`
        const out = await ask(
          x.project,
          againAsk(settings.redact({ offer: text, kind: b.kind, words: said })),
          1,
        ).catch(() => null)
        const next = out && againSaid(out.text, b, settings.redact)
        if (!out || !next) throw new Error('the foreman did not understand: say it in other words')
        const now = open(p) // answered meanwhile: that answer stands
        if (next === 'take') return take(now)
        if (next === 'decline') return decline()
        store.setOffer(x.id, { body: JSON.stringify(next), usd: x.usd + out.usd })
        return { did: 'ask' }
      },
    },
    offersOpen,
    offersLook,
    goFirst,
  }
}
