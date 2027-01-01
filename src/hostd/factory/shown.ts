// An item as shown: factory.list's and an act's answer.
import {
  FACTORY_DEFAULTS as DEFAULTS,
  reviewerOf,
  type FactoryItem,
  type ItemChat,
  type ProjectId,
  placeOf,
  isJudging,
  isOwn,
  stepChatOf,
  stepsOf,
} from '../../protocol.ts'
import type { Ctx, Deps } from './factory.ts'
import { lineFacts, limitsOf } from './policy/line.ts'
import { inRound, askShown } from './policy/policy.ts'
import { windowEnd } from './policy/release.ts'
import { amendsOf, ownAsked } from './policy/verdict.ts'
import { authorOf } from './steps.ts'
import { isDoc } from './store/rows.ts'
import {
  adviceOf,
  askingOf,
  askOf,
  toItem,
  whyOf,
  disputeOf,
  closing,
  type ItemRow,
  type ShownChat,
} from './store/store.ts'
import { asksOf, waitsOf } from './waits.ts'

export function createShown(cx: Deps, mods: () => Ctx) {
  const { config, db, resultOf, sessions, settings, store, switches, verdictOf } = cx
  // The run's chats as the wire has them, from its bindings: a reviewer's agent is its binding's, the builder's the
  // run's (authorOf), any other the chat's own. A builder whose chat is gone stays, by its agent alone.
  const chatsShown = (r: ItemRow, cs: ShownChat[]): ItemChat[] => {
    const gone = r.builder_agent && !cs.some((c) => c.role === 'builder'),
      none = { role: 'builder', seat: 0, session: null, agent: null, own: null, fallback: null } as const
    return [...(gone ? [none] : []), ...cs].flatMap(({ role, seat, session, agent, own, fallback }) => {
      const ran = role === 'builder' && (session || r.builder_agent) ? authorOf(r, 'picked', null)?.agent : null,
        who = agent ?? ran ?? own
      return who ? [{ role, seat, agent: who, ...(session && { session }), ...(fallback && { fallback }) }] : []
    })
  }
  // The item as shown: agents' text redacted again.
  // light: no verdict and no document result, a query each (factory.counts reads neither).
  const view = (r: ItemRow, light = false, cs = store.chatsOf(r)): FactoryItem => {
    const c = config(r.project) ?? DEFAULTS,
      seats = mods().seatsNow(r, c)
    const shown = toItem(
      r,
      chatsShown(r, cs),
      light ? undefined : verdictOf(r),
      !light && isDoc(r) ? resultOf(r) : null,
    )
    const steps = stepsOf(
      r,
      {
        ...lineFacts(r, c),
        verdict: shown.verdict?.pass ?? null,
        checkFailed: shown.why?.code === 'checkFailed',
      },
      cx.stepsIn(r),
    )
    const heldUntil = r.merged_at && windowEnd(r.merged_at, c)
    const i = { ...shown, heldUntil, steps, ...(inRound(r) && { review: { round: r.round, seat: r.seat, seats } }) }
    const q = askingOf(r.asking),
      d = disputeOf(r)
    // the chat at work now: a reviewer's only in its open round
    const at = placeOf(r),
      active = isJudging(at) && !isOwn(at) ? inRound(r) && reviewerOf(i) : at === r.step && stepChatOf(i),
      busy = (active && active.session) || null,
      limited = busy && sessions.limitOf(busy),
      s = limited ? db.get(busy) : null,
      limit = s && limited ? { ...limited, session: s.id, agent: s.agent } : null
    const gate = at === 'proposed' && !q && !d,
      said = r.hold || q || d || gate ? store.adviceOn(r) : null,
      advice = gate && said?.did ? null : said // clarified: it was on the text before
    const amended = settings.redactStored(amendsOf(r))
    return {
      ...i,
      ...(amended.length && { amended }),
      waits: waitsOf({
        ...i,
        hold: r.hold,
        led: r.hold ? mods().climbing(r) : mods().leading(r),
        own: r.hold ? settings.redactStored(ownAsked(r)) : null,
        advice: settings.redactStored(advice && adviceOf(advice)),
        holdWhy: whyOf(r.hold_why),
        asks: asksOf(r, cx.stepsIn(r)),
        ver: r.ver,
        busy: !!mods().prGoing(r),
        asking: q && { ...askShown(q, settings.redactStored), answered: closing(r, q) },
        dispute: d && {
          ...d,
          ruled: closing(r, d),
          why: settings.redactStored(d.why),
          evidence: settings.redactStored(d.evidence),
        },
        ask: askOf(r.ask),
        watch: r.watch,
        blocked: !!r.blocked,
        waitUntil: r.wait_until,
        limit,
        merges: cx.walks(r, 'merge'),
        mergeWhy: whyOf(r.merge_why),
        releaseWhy: whyOf(r.release_why),
      }),
      // reviewers: its seats (a document's at least one), the count its review line and its class tip both show
      limits: {
        ...limitsOf(r, c),
        reviewers: seats,
      },
      ...(switches(r.project).blocking?.includes(r.key) && { unsettled: true }),
    }
  }
  // A list's items, of one project or all: their bindings read in one query.
  const listView = (rs: ItemRow[], project?: ProjectId, light = false) => {
    const by = new Map<string, ShownChat[]>()
    for (const b of store.chatsIn(project)) {
      const k = `${b.project}\n${b.key}`
      by.set(k, [...(by.get(k) ?? []), b])
    }
    return rs.map((r) => view(r, light, by.get(`${r.project}\n${r.key}`) ?? []))
  }
  return {
    view: (r: ItemRow) => view(r), // one argument: a map's index is no light
    lightView: (r: ItemRow) => view(r, true),
    listView,
  }
}
