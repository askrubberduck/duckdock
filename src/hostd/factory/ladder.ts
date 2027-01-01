// The ladder (policy/ladder.ts) applied: what the line does by itself with a parked item, and a builder's word that only
// the human can go on. Each act that runs more work is a row of did.ts, which counts it too.
import { gitRun } from '../../node/git.ts'
import {
  because,
  FACTORY_LOOP,
  FACTORY_PROTECTED,
  FOREMAN_BY,
  HUMAN_BY,
  isJudging,
  isOwn,
  isReviewFail,
  midTurn,
  placeOf,
  standsFast,
  type FactoryWhy,
  type Params,
  type Result,
  whyText,
} from '../../protocol.ts'
import type { Ctx, Deps } from './factory.ts'
import { ladderOf, ofWork, type Rung } from './policy/ladder.ts'
import { limitsOf, overWeek } from './policy/line.ts'
import { stopsPush } from './policy/verdict.ts'
import { isDoc } from './store/rows.ts'
import { alreadyOf, chainOf, said, whyOf, type ItemRow } from './store/store.ts'

const BY = { by: FOREMAN_BY }
const STALLED =
  'You ended several turns with no change to a file. Do the work now. If only the human can do what is left (an account, a payment, a device), call the factory_blocked tool.'

export function createLadder(cx: Deps, mods: () => Ctx) {
  const {
    bindings,
    config,
    current,
    db,
    get,
    gitEnv,
    halted,
    logHere,
    on,
    patch,
    sessions,
    settings,
    stepsIn,
    store,
    transition,
  } = cx
  // Another builder fits the week's dollars, counted as a ticket's start is.
  const roomFor = (r: ItemRow) => {
    const c = config(r.project)
    return (
      !!c && overWeek({ cap: c.weekUsd, spent: () => mods().weekSpent(r.project), usd: limitsOf(r, c).maxUsd }) === null
    )
  }
  // The builders after the first since the human's last word (a step of the chain with no why is theirs).
  const swapsOf = (r: ItemRow) => {
    const chain = chainOf(r)
    return chain.slice(chain.findLastIndex((x) => x.why === undefined) + 1).length
  }
  const ladder = (r: ItemRow) => {
    if (standsFast(placeOf({ ...r, hold: 0 }))) return ladderOf({ ...NONE, why: null }) // its work has its PR, or landed: the human's
    const acts = store.ruledOn(r).filter((x) => !store.movedSince(r, HUMAN_BY, x.ts))
    // an act that failed on this very stop: the human's
    if (acts.some((x) => x.result === 'failed' && x.ts >= (r.step_at ?? 0))) return ladderOf({ ...NONE, why: null })
    const swapped = acts.findLast((x) => x.act === 'swap')?.ts ?? 0,
      at = (id: string | null) => stepsIn(r).findIndex((s) => s.id === id)
    return ladderOf({
      why: whyOf(r.why),
      judged: !!r.step && isJudging(r.step),
      early: !!r.step && isOwn(r.step) && at(r.step) < at('build'),
      work: isDoc(r) ? !!r.doc : !!r.sha && !!r.workspace && !alreadyOf(r),
      agains: acts.filter((x) => x.kind === 'fault' && x.ts >= swapped).map((x) => x.ts),
      reworks: acts.filter((x) => x.act === 'rework' && x.kind === 'review').length,
      swaps: swapsOf(r),
      room: roomFor(r),
    })
  }
  const NONE = { judged: false, early: false, work: false, agains: [], reworks: 0, swaps: 0, room: false }
  // The line still goes on by itself with the parked r: the human owes nothing.
  const climbing = (r: ItemRow) => !!r.hold && !halted(r.project) && ladder(r).rungs.length > 0

  // No one but its reviewer was at work since its claim: a commit of the reviewer's own is never judged, nor pushed.
  async function moved(r: ItemRow) {
    if (isDoc(r) || !r.sha || !r.workspace || !(await sessions.workspaceRevive(r.workspace))) return false
    return (await sessions.workspaceStatus({ id: r.workspace })).head?.sha !== r.sha
  }
  // The step that broke, again. A build goes on in its chat, or in a new one. false: it cannot.
  async function again(r: ItemRow, put: () => boolean) {
    const at = r.step
    if (at && isJudging(at) && whyOf(r.why)?.code !== 'workspaceGone') {
      if (await moved(r)) return false
      const v = cx.verdictOf(r)
      // its review gave no pass: a round of its own. Anything else stands as it did
      if (at === 'review' && !(v?.pass && v.sha === r.sha)) await mods().judgeAgainBy(r, FOREMAN_BY, put)
      else if (put() && transition(r, at, because('by', BY), { turns: 0, cost_usd: 0, wait_until: null }, BY))
        mods().again(r)
    } else if (mods().liveBuilder(r)) await mods().reworkBy(r, undefined, FOREMAN_BY, put)
    else if (put()) mods().requeueBy(r, FOREMAN_BY)
    return true
  }
  // The work as it stands, to the human's accept: its PR, which says what is not met, or the document. An earlier accept
  // of the commit was of another PR state, and what the human accepts now goes on with fresh limits. false: there is none
  // after all.
  async function present(r: ItemRow) {
    const why = whyOf(r.why)
    if (isDoc(r)) return transition(r, 'accept', why, { wait_until: null }, BY)
    const w = db.workspace(r.workspace!)
    if (!w?.branch || !(await sessions.workspaceRevive(w.id))) return false
    const st = await sessions.workspaceStatus({ id: w.id }),
      base = st.baseSha ?? st.baseBranch
    if (!base || (await gitRun(w.dir, ['merge-base', '--is-ancestor', r.sha!, base], gitEnv())).code === 0) return false
    const hit = await mods().touched(r, base, r.sha, config(r.project)?.protected ?? FACTORY_PROTECTED)
    if (!current(r)) return true // the human's act came first
    if (hit && stopsPush(hit)) {
      // a push would run its own CI files with the repository's secrets: the human's first
      patch(r, said(hit))
      logHere(r, hit)
      return true
    }
    // a voided pass is no pass: only what its review failed is said of it
    const v = cx.verdictOf(r),
      failed = v && !v.pass && v.sha === r.sha ? v : undefined,
      what = failed?.criteria.flatMap((x) => (x.pass ? [] : [`${x.id} ${x.text}`])).join('; ') ?? whyText(why!)
    patch(r, { turns: 0, cost_usd: 0, signed: null })
    await mods().going(r, () => mods().pr(r, failed, { what: what.slice(0, 300), tell: !!failed || ofWork(why!) }))
    return true
  }
  // Put off: its branch stays, and a go of the human's starts a builder on it with new limits. By the human: what its
  // builder never heard stays due too.
  function aside(r: ItemRow, why: FactoryWhy, by: string) {
    const fresh = { attempts: 0, turns: 0, cost_usd: 0, stall: 0, wait_until: null }
    return !!transition(
      r,
      'deferred',
      why,
      { ...fresh, due: by === HUMAN_BY ? r.due : null, chain: mods().chainMark(r) },
      { by },
    )
  }
  async function take(r: ItemRow, rung: Rung): Promise<boolean> {
    const why = whyOf(r.why)!,
      row = (kind: 'review' | 'fault', act: 'rework' | 'swap' | 'reviewAgain' | 'requeue') => () => {
        if (!config(r.project) || halted(r.project)) return false
        store.putRuled(r, { kind, act, about: null, words: null, proof: null, stop: JSON.stringify(why) })
        return true
      }
    if (rung === 'swap') {
      if (!(await mods().canSwap(r, config(r.project)!))) return false
      await mods().swapBy(r, FOREMAN_BY, row('review', 'swap'))
    } else if (rung === 'rework') {
      if (!mods().liveBuilder(r)) return false
      const note = why.code === 'stall' ? STALLED : undefined
      await mods().reworkBy(r, note, FOREMAN_BY, row('review', 'rework'))
    } else if (rung === 'again')
      return again(
        r,
        row('fault', r.step && isJudging(r.step) ? 'reviewAgain' : mods().liveBuilder(r) ? 'rework' : 'requeue'),
      )
    else return rung === 'present' ? present(r) : aside(r, why, BY.by)
    return true
  }
  const fault = (r: ItemRow) =>
    store.putRuled(r, { kind: 'fault', act: 'requeue', about: null, words: null, proof: null, stop: r.why })
  const busy = new Set<string>()
  // A parked item goes on by itself as far as the ladder takes it. Called at each park and by the tick.
  function climb(was: ItemRow) {
    const id = `${was.project}/${was.key}`
    if (busy.has(id) || cx.down || !climbing(was) || ladder(was).at > Date.now()) return
    busy.add(id)
    setTimeout(
      () =>
        void mods()
          .serial(was, async () => {
            const r = get(was.project, was.key)
            if (!r || r.ver !== was.ver || !config(r.project) || !climbing(r)) return
            // its stopped turn is not over yet: the next tick
            const chat = mods().chat(r)
            if (chat && midTurn(chat.status)) return
            const ruled = () => store.ruledOn(r).length,
              count = ruled() + 1
            let on: Rung | undefined
            try {
              for (on of ladder(r).rungs) if (await take(r, on)) return
              throw new Error('no way on is open')
            } catch (e) {
              const now = cx.down ? null : get(r.project, r.key)
              // moved meanwhile (the human's act): theirs goes
              if (!now?.hold) return
              // the step that broke still breaks: counted, and tried again later
              if (on === 'again') return void (ruled() === count || fault(now))
              const text = settings.redact(String((e as Error)?.message ?? e)).slice(0, 300)
              store.ruledDone(fault(now), 'failed')
              logHere(now, `the line could not go on: ${text}`)
              const why: FactoryWhy = because('factory', { text })
              if (!isReviewFail(whyOf(now.why))) patch(now, said(why))
              bindings.shown(now)
            }
          })
          .finally(() => busy.delete(id)),
    )
  }
  on('move', (r, _was, to) => {
    if (to === 'hold')
      setTimeout(() => {
        const now = !cx.down && get(r.project, r.key)
        if (now && now.hold) climb(now)
      })
  })
  return {
    api: {
      // The builder's word that only the human can do what is left: its ticket is put off, with why. The text is
      // untrusted: stored redacted, shown.
      blocked(p: Params<'factory.blocked'>): Result<'factory.blocked'> {
        const id = sessions.caller(p.token),
          r = mods().bySession(id)
        if (!r) throw new Error('factory_blocked: this chat builds no item now')
        if (r.asking) throw new Error('factory_blocked: your question is open: end your turn, its answer comes next')
        const text = settings.redact(p.why.replace(/\s+/g, ' ').trim(), sessions.secrets(id))
        cx.hold(r, because('blocked', { text }))
        return {}
      },
    },
    aside,
    climb,
    climbing,
    maySwap: (r: ItemRow) => swapsOf(r) < FACTORY_LOOP.swaps && roomFor(r),
  }
}
