// What the foreman proposes by itself, OFFERS_A_DAY a project at most: once a day its model reads what the human keeps
// asking the agents of the chats, and words one rule that would spare them it. The human's yes acts, and hostd does it. A
// declined one never comes again.
import { Duration } from '../../lib/time.ts'
import { HostError, type FactoryOffer, type Params, type ProjectId, type Result } from '../../protocol.ts'
import { human } from '../sessions/approval-review.ts'
import type { Ctx, Deps } from './factory.ts'
import { foremanModel } from './policy/foreman.ts'
import {
  againAsk,
  againSaid,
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
} from './policy/offers.ts'
import type { OfferRow } from './store/store.ts'

const bodyOf = (x: OfferRow) => JSON.parse(x.body) as OfferBody // this file's own
const viewOf = (x: OfferRow): FactoryOffer => ({
  ...{ id: x.id, project: x.project, usd: x.usd, ts: x.ts, updatedAt: x.updated_at },
  ...bodyOf(x),
})

export function createOffers(cx: Deps, mods: () => Ctx) {
  const { config, db, halted, sessions, settings, store } = cx
  let busy = false
  // share: of the foreman's dollars a day.
  const ask = (project: ProjectId, text: string, share: number) =>
    mods().askModel(project, 'factory: proposals', OFFER_SYSTEM, text, share)
  const offers = (project: ProjectId, state?: OfferRow['state']) =>
    store
      .offersOf(project)
      .filter((x) => !state || x.state === state)
      .map(bodyOf)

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
      said = fresh(sent, offers(project))
    if (said.length < OFFER_TIMES) return
    const eff = settings.get({ project }).effective,
      declined = offers(project, 'declined'),
      rules = [...(eff.agentRules ?? []), ...offers(project, 'open').map((x) => x.rule)] // those they read now too
    const out = await ask(
      project,
      ruleAsk({ said, rules: settings.redact([eff.prompt, ...rules].filter(Boolean).join('\n')), declined }),
      0.5,
    )
    const x = out && ruleSaid(out.text, said, [...rules, ...offers(project).map((y) => y.rule)], settings.redact)
    if (x && roomFor(store.offersOf(project), Date.now()))
      store.putOffer(project, JSON.stringify(x), out.usd, Date.now())
  }
  // One project after another. Each day's look is marked first: a failed call or a restart loses it, and none is paid for twice.
  async function offersLook() {
    if (busy) return
    busy = true
    try {
      for (const { id } of db.projects()) {
        const c = config(id)
        if (cx.down || halted(id) || !c || !foremanModel(c.foreman)) continue
        const now = Date.now()
        if (now - store.offersLooked(id) < Duration.Day || !roomFor(store.offersOf(id), now)) continue
        store.lookedOffers(id, now)
        await rule(id, now - OFFER_DAYS * Duration.Day).catch(() => {}) // no answer: tomorrow
      }
    } finally {
      busy = false
    }
  }

  const offersOpen = (project: ProjectId | undefined): FactoryOffer[] =>
    settings.redactStored(
      store
        .offersOpen(project)
        .filter((x) => config(x.project))
        .map(viewOf),
    )
  const open = (p: { project: ProjectId; id: number; at: number }) => {
    const x = store.offer(p.id)
    if (!x || x.project !== p.project) throw new Error(`no proposal ${p.id} in project ${p.project}`)
    if (x.state !== 'open' || x.updated_at !== p.at)
      throw new HostError('stale', 'this proposal is answered or has changed')
    return x
  }
  const rulesOf = (project: ProjectId) => settings.get({ project }).local?.agentRules ?? []
  // Its words are stored redacted already.
  function take(x: OfferRow): Result<'factory.offer'> {
    settings.setLocal({ project: x.project, patch: { agentRules: [...rulesOf(x.project), bodyOf(x).rule] } })
    store.setOffer(x.id, { state: 'taken' })
    return { did: 'take' }
  }
  return {
    api: {
      async offer(p: Params<'factory.offer'>): Promise<Result<'factory.offer'>> {
        if (p.do === 'undo') {
          const x = store.offer(p.id),
            b = x && x.project === p.project && x.state === 'taken' ? bodyOf(x) : null
          if (!b) throw new Error(`no taken rule ${p.id} in project ${p.project}`)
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
        const out = await ask(
          x.project,
          againAsk(settings.redact({ offer: `${b.question}\n${b.rule}`, words: said })),
          1,
        )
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
  }
}
