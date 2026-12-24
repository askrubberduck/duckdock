import {
  AGENTS,
  because,
  HostError,
  otherAgent,
  pickOrWait,
  whyText,
  settled,
  FACTORY_LOOP,
  FACTORY_PROTECTED,
  FOREMAN_BY,
  type AgentConfig,
  type AgentKind,
  type FactoryVerdict,
  type FactoryWhy,
  type Params,
  type Result,
  type Session,
  builderModels,
  taskPick,
  type SessionId,
} from '../protocol.ts'
import {
  checkCriteria,
  divergeOf,
  failedRounds,
  repeatOf,
  settleOf,
  stopsPush,
  criteriaOf,
  goneOf,
  ownOf,
} from './factory-policy-verdict.ts'
import { inRound, gist, isDoc, type FactoryConfig } from './factory-policy.ts'
import { createPrompt, REMIND } from './factory-prompt.ts'
import { claimOf, reviewOf } from './factory-steps.ts'
import { alreadyOf, askedAt, chainOf, droppedOf, said, whyOf, type ChainStep, type ItemRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'

// The review stage: a claimed item's way to its reviewers (protected paths, risk seats, its first round), each seat's
// reviewer chat asked for its verdict, the round's verdict settled (a pass to its PR or delivery, a fail back to the
// builder), a review loop that diverged handed to the next builder, and the reviewer's own tool (factory_verdict).
export function createReview(cx: Deps, mods: () => Ctx) {
  const {
    bindings,
    chat,
    config,
    db,
    gone,
    advance,
    transition,
    leads,
    outcomeOf,
    halted,
    kindsOf,
    log,
    logHere,
    must,
    hold,
    raw,
    send,
    sessions,
    patch,
    settings,
    apply,
    store,
    verdictOf,
  } = cx
  const { briefOf, reworkText } = createPrompt(cx, mods)
  // The item's reviewer chat of its seat, only while it is the one the line started.
  const reviewerOf = (r: ItemRow) => bindings.chatOf(r, 'reviewer')
  // What a claim is judged on before any step: its worktree and the protected paths that it changes. null: the item
  // moved meanwhile, its line is halted or it is over a limit (apply).
  async function claimed(r: ItemRow, c: FactoryConfig) {
    const st = await sessions.workspaceStatus({ id: r.workspace! })
    if (!apply(r)) return null
    // the protected check on the claimed SHA: its class raised before any reviewer; unreviewed, it goes to the
    // human here, a reviewed item before its merge (M5), or its push (settle)
    const hit = isDoc(r)
      ? null
      : await mods().touched(r, st.baseSha ?? st.baseBranch, r.sha, c.protected ?? FACTORY_PROTECTED)
    if (!apply(r)) return null
    if (hit) mods().raiseClass(r)
    return { st, hit }
  }
  // Whether the claim of an item with no reviewer goes on to its check (check: it runs now) and its PR; not: the
  // human's, or the item moved meanwhile. refuse: a human's act on a parked item asks, told why it does not.
  async function unreviewed(r: ItemRow, c: FactoryConfig, check: boolean, refuse = false) {
    const x = await claimed(r, c)
    if (!x) return false
    const why = claimOf({
      direct: true,
      hit: x.hit,
      already: alreadyOf(r),
      dirty: check ? (x.st.dirty ?? 0) : 0,
      doc: isDoc(r),
    })
    if (why && refuse) throw new HostError('refused', whyText(why))
    if (why) hold(r, why)
    return !why
  }
  // A claimed item's round opened, at its first judging step. read: claimed, the risk; decide: claimOf; apply: the human's
  // hold, or the round's facts.
  async function openRound(r: ItemRow, c: FactoryConfig) {
    const x = await claimed(r, c)
    if (!x) return
    const { st, hit } = x
    const why = claimOf({ direct: false, hit, already: null, dirty: st.dirty ?? 0, doc: isDoc(r) })
    if (why) return hold(r, why)
    const risk = await mods().riskOf(r, c, st, r.sha, hit)
    if (!apply(r)) return
    const fresh = !!r.seat
    raw.transaction(() => {
      patch(r, { ...roundOf(r, c, st), ...risk, ...said(null) })
      bindings.round(r, fresh)
    })()
    mods().status(r.project, r.key) // its round
    mods().viewsAt(r, 'accept')
    return mods().again(r)
  }
  // read: the review pool, its seat's chat, verdict and limit (the provider only when a settled
  // chat without a verdict could move); decide: reviewOf; apply it.
  async function reviewStep(r: ItemRow, c: FactoryConfig) {
    const s = reviewerOf(r),
      v = verdictOf(r, r.round, r.seat)
    // On an out provider with another pool entry in: the seat's prompt goes to a new chat there (the old one idles
    // out by itself); with none in, it waits. The seat's turns stay counted: both chats share its budget, so
    // providers out by turns never make a round endless.
    const canReplace = (s: Session) => {
      const wait = sessions.limitOf(s.id)
      return !wait?.resuming && !wait?.uncertain
    }
    const pool = !!cx.judgesOf(r, 'claude').length
    const out =
      pool && !!s && settled(s.status) && !v && canReplace(s) && !!(await mods().outFor(s.agent, r.project, s.id))
    const act = reviewOf(
      {
        pool,
        out,
        chat: s && bindings.chatFacts(s),
        verdict: !!v,
        waitUntil: r.wait_until,
      },
      Date.now(),
    )
    if (act === 'poolOff') return hold(r, because('poolOff', {})) // out ones wait; off ones never come back
    if (act === 'replace') {
      const e = await mods().seat(r, c)
      if (!e || !apply(r) || !canReplace(s!)) return
      const b = bindings.of(r, 'reviewer')
      patch(r, { wait_until: null })
      bindings.put(r, 'reviewer', r.seat, { session: null, agent: null, fallback: null, sent: b?.turns ?? 0 })
      sessions.clearLimit(s!.id)
      logHere(r, `reviewer ${r.seat + 1}: ${s!.agent} out, to ${e.agent}`)
      return mods().again(r)
    }
    if (act === 'chat') {
      // the seat's first chat, or the one before failed: a new one, of the pool entry the seat takes now
      const b = chat(r),
        e = await mods().seat(r, c)
      if (!e || !apply(r)) return
      const n = await bindings.make(r.workspace!, e, {
        factoryKey: r.key,
        reviewer: true,
        ...(b && { itemReviewOf: b.id, title: `reviewer${r.seat ? ` ${r.seat + 1}` : ''}: ${b.title}` }),
      })
      bindings.bind(r, 'reviewer', r.seat, n.id, { agent: e.agent, fallback: e.fallback })
      return mods().again(r)
    }
    // A turn runs: its turn_end calls again. Failed at the provider (wait_until): sent to again (its agent restarts);
    // one with its verdict waits for nothing.
    if (act === 'wait') return
    // a new chat (a fallback's) gets the brief
    const answered = await bindings.ask(bindings.side(r, 'reviewer'), s!, {
      answered: !!v,
      brief: () => briefOf(r),
      remind: REMIND,
      note: 'review',
      hold: (why) => hold(r, why),
      sending: () => {
        patch(r, { wait_until: null })
        sessions.setCheck(s!.id, { round: r.round, pass: null })
      },
    })
    if (!answered) return
    if (r.wait_until) patch(r, { wait_until: null })
    if (!v!.pass || r.seat + 1 >= mods().seatsNow(r, c)) return settle(r, v!)
    // passed with a seat left: the next reviewer, the same round, in a binding of its own
    const k = r.seat + 1
    patch(r, { seat: k })
    logHere(r, `reviewer ${k} passed, reviewer ${k + 1} next`)
    return mods().again(r)
  }
  // A new review round's fields, on the worktree as st has it.
  const roundOf = (r: ItemRow, c: FactoryConfig | null, st: Result<'workspace.status'>) => ({
    round: r.round + 1,
    sha: st.head?.sha ?? null,
    dirty: st.dirty ?? 0,
    base: st.baseSha ?? st.baseBranch,
    criteria: JSON.stringify(
      criteriaOf(ownOf(r), r.kind, kindsOf(r.project, c)[r.kind]?.criteria, isDoc(r)).filter(
        (x) => !droppedOf(r.dropped_criteria).includes(x.text),
      ),
    ),
    seat: 0, // its reviewers' counts from none, seat 0's chat new unless it was the seat (bindings.round)
    check_out: r.sha === (st.head?.sha ?? null) ? r.check_out : null, // passed on this commit already: not again
  }) // the human's drops out

  // The round's verdict, its turn over and counted: void if the worktree moved since the review began (a
  // document's: it cannot change, only a working builder hands one in); a pass gets the PR (a document: delivered), a
  // fail goes back to the builder with what failed.
  async function settle(r: ItemRow, v: FactoryVerdict) {
    const st = await sessions.workspaceStatus({ id: r.workspace! })
    if (!apply(r)) return
    const o = settleOf(r, v, st)
    if (o.to === 'park') return hold(r, o.reason)
    if (o.to === 'deliver') return mods().onward(r)
    if (o.to === 'pr') {
      // a protected path: reviewed, its PR opens and its merge waits for the human (M5); one that stops its push is the
      // human's first (resolve to pr carries this verdict)
      const hit = await mods().touched(r, r.base, v.sha, config(r.project)?.protected ?? FACTORY_PROTECTED)
      if (!apply(r)) return
      if (hit && (alreadyOf(r) || stopsPush(hit))) return hold(r, hit)
      return alreadyOf(r) ? mods().doneAlready(r) : mods().onward(r, v)
    }
    const { failed, what } = o
    // Its lesson from the item as it failed, asked once: a diverge that a halt drops (false) settles this verdict
    // again, and asks then.
    const was = { ...r },
      lesson = () =>
        void mods().lessonFrom(
          was,
          whyText(what),
          `${failed.map((x) => `${x.id} ${x.text}: ${x.evidence || '(no evidence given)'}`).join('\n')}${v.notes.trim() ? `\nthe reviewer's notes: ${v.notes.trim()}` : ''}`,
          isDoc(was)
            ? null
            : { dir: db.workspace(was.workspace!)?.dir, args: ['diff', '--shortstat', `${was.base}...${v.sha}`] },
        )
    patch(r, { doc: null }) // failed: never judged again, parked and queued again or not
    // The cap over every builder: past it each failed round is the human's, so a rework gives one more.
    const n = failedRounds(store.verdictsAfter(r, askedAt(r)))
    if (n >= FACTORY_LOOP.rounds) {
      lesson()
      outcomeOf(r, 'review', 'fail')
      return hold(r, because('rounds', { n, ids: failed.map((x) => x.id).join(', ') }))
    }
    const chain = chainOf(r),
      d = divergeOf(store.verdictsAfter(r, chain.at(-1)!.round))
    if (
      d
      && !cx
        .stepsIn(r)
        .find((s) => s.id === 'review')
        ?.skip?.includes('diverge')
    )
      return void ((await diverge(r, config(r.project)!, chain, d, what)) && lesson())
    lesson()
    if (leads(r, 'fail') === 'hold') {
      const again = repeatOf(store.verdictsAfter(r, 0))
      outcomeOf(r, 'review', 'fail')
      return hold(r, again ? because('reviewRepeat', { ids: failed.map((x) => x.id).join(', '), ...again }) : what)
    }
    const s = chat(r)
    if (!s) return gone(r)
    advance(r, 'fail', what, { stall: 0 })
    await send(r, s.id, reworkText(r, failed, v.notes), 'rework')
  }
  // A review loop that diverged (divergeOf) goes to the next model the chain has not used of the matrix row opinion (the
  // human, 2026-12-16), of another family than the builder's when the row says other; an empty row: of the item's
  // builder row, the other family first. A new chat on the same branch, told the failures (not the history), with
  // retries of its own; every fit out: the first, which waits for its provider. None left, or every entry off: the human's. The old builder's chat is archived: no post wakes it, the human may restore it.
  // The old reviewer is stopped; a reviewer off its round is retired already (boardHold). The chain's limits (overOf)
  // hold for it whole.
  const diverge = async (
    r: ItemRow,
    c: FactoryConfig,
    chain: ChainStep[],
    d: NonNullable<ReturnType<typeof divergeOf>>,
    what: FactoryWhy,
  ) => {
    const { next, steps, real } = await otherBuilder(r, c, chain)
    // Moved, held over a limit or halted during the providers' look: nothing is stopped yet. Only the halt's end
    // settles this verdict again, so only a halt returns false (its lesson is asked then, once). Once its chats are
    // stopped the diverge goes on, a halt or not: the new builder's start waits for the halt.
    if (!apply(r)) return !halted(r.project)
    if (!next)
      return (
        outcomeOf(r, 'review', 'diverge'),
        hold(r, because('diverge', { criterion: d.id, rounds: d.rounds, models: models(real) })),
        true
      )
    await handTo(
      r,
      steps,
      next,
      `${d.id} failed ${d.rounds} review rounds in a row, each time with new evidence:\n${d.evidence.map((e) => `- ${gist(e) || '(no evidence given)'}`).join('\n')}`,
      (f) => advance(r, 'diverge', what, f),
      `diverged on ${d.id}`,
    )
    return true
  }
  const models = (xs: { agent: string; model?: string | null }[]) =>
    [...new Set(xs.map((x) => `${x.agent} ${x.model ?? 'default'}`))].join(', ')
  // The builder that would go on in place of r's, if one is left (next); steps: its chain, the last window's builder
  // named; real: those of it that built.
  const otherBuilder = async (r: ItemRow, c: FactoryConfig, chain: ChainStep[]) => {
    // the last window's builder is the one at work now (a mark names none): the one that wrote the work (authorOf)
    const w = mods().author(r, 'wrote', c),
      now = w?.agent,
      steps = w ? [...chain.slice(0, -1), { ...chain.at(-1)!, agent: w.agent, model: w.model ?? null }] : chain,
      real = steps.flatMap((u) => (u.agent ? [{ agent: u.agent, model: u.model ?? null }] : [])),
      opinion = c.tasks?.opinion,
      row = opinion?.models?.length ? opinion.models : builderModels(c, r.class),
      // a model as its builder reported it; a step's unknown (its agent's default ran) rules out that agent's default
      // entry only
      seen = (a: AgentKind, m: string | null | undefined) => (m ? mods().reportedOf(r.project, a, m) : null),
      used = real.map((u) => ({ agent: u.agent, model: seen(u.agent, u.model) })),
      left = (row?.length ? row : AGENTS.map((agent): AgentConfig => ({ agent }))).filter(
        (e) =>
          settings.agentOn(e.agent)
          && !used.some((u) => u.agent === e.agent && (!e.model || seen(e.agent, e.model) === u.model)),
      ),
      own = row === opinion?.models,
      other = now && otherAgent(now),
      // the human's own order in the opinion row (taskPick decides); the builder row: the other family first
      order = own ? left : [...left.filter((e) => e.agent === other), ...left.filter((e) => e.agent !== other)],
      author = real.at(-1),
      // the builder row: none out, as before (its start waits for its provider)
      out = own
        ? await mods().outsOf(
            c,
            r.project,
            order.map((e) => e.agent),
          )
        : new Set<AgentKind>(),
      p = pickOrWait(
        (o) =>
          taskPick(
            { models: order, ...(own && author && opinion.other && { other: true }) },
            {
              bounds: settings.spawnOf(r.project),
              on: AGENTS,
              out: o,
              // no author: no other, the author is moot
              author: { agent: author?.agent ?? 'claude', ...(author?.model && { model: author.model }) },
            },
          ),
        out,
      ),
      next = order.length > 0 && 'pick' in p && p.pick
    return { next: row && next ? next : null, steps, real }
  }
  // Hands r's branch to the builder next, told why; its old chats stop. move: the way it leaves its place. A parked item
  // moves first: its chats are idle, and no button of the human's may come between.
  async function handTo(
    r: ItemRow,
    steps: ChainStep[],
    next: AgentConfig,
    why: string,
    move: (f: Partial<ItemRow>) => boolean,
    said: string,
  ) {
    const rev = bindings.of(r, 'reviewer')?.session,
      was = bindings.of(r, 'builder')?.session,
      idle = !!r.hold
    const stop = async () => {
      if (rev) await sessions.interrupt({ session: rev }).catch(() => {})
      if (was) await sessions.archive({ session: was }).catch(() => {})
    }
    if (!idle) {
      await stop() // while the item holds them: a turn cut short charges the item still
      if (must(r.project, r.key).ver !== r.ver) return // moved meanwhile (the human's stop, say)
    }
    let moved = false
    raw.transaction(() => {
      if (
        !move({
          attempts: 0,
          stall: 0,
          builder_agent: next.agent,
          builder_model: next.model ?? null,
          builder_asked: null,
          chain: JSON.stringify([
            ...steps,
            { agent: next.agent, model: next.model ?? null, round: r.round, why } satisfies ChainStep,
          ]),
        })
      )
        return
      bindings.unbind(r, 'builder')
      bindings.round(r, true) // its next round's seat takes the other family of the new builder
      moved = true
    })()
    if (!moved) return
    if (idle) await stop()
    log(r, 'build', 'build', `${said}: to ${models([next])}`)
    setTimeout(mods().tick) // its new chat (start)
  }
  const canSwap = async (r: ItemRow, c: FactoryConfig) => !!(await otherBuilder(r, c, chainOf(r))).next
  // A failed review's park goes on with another builder (the act swap). by, note, may: as reworkBy's.
  async function swapBy(r: ItemRow, note: string | undefined, by: string, may = () => true): Promise<void> {
    const c = config(r.project)
    if (!c) throw new Error(`${r.key}'s project has no factory settings`)
    if (!r.workspace || !(await sessions.workspaceRevive(r.workspace)))
      throw new Error(`${r.key}'s workspace is gone: queue it again`)
    const { next, steps } = await otherBuilder(r, c, chainOf(r)),
      now = mods().parked(r),
      why = whyOf(now.why),
      gone = goneOf(now),
      left = verdictOf(now)?.criteria.filter((x) => !x.pass && !gone.includes(x.text)) ?? []
    if (!why || !next) throw new HostError('refused', `${r.key}: no other builder is left`)
    if (!may()) return
    await handTo(
      now,
      steps,
      next,
      [
        `${whyText(why)}:`,
        ...left.map((x) => `- ${x.id}: ${gist(x.evidence) || '(no evidence given)'}`),
        ...(note?.trim() ? [`The ${by === FOREMAN_BY ? "foreman's" : "human's"} note: ${note.trim()}`] : []),
      ].join('\n'),
      (f) => transition(now, 'build', because('by', { by }), { ...f, turns: 0, cost_usd: 0 }, { by }),
      'another builder',
    )
  }
  // The judged item whose reviewer of its seat the chat is.
  const byReviewer = (id: SessionId) => {
    const at = bindings.bindingOf(id)
    return at?.b.role === 'reviewer' && at.r && inRound(at.r) ? at.r : null
  }
  return {
    api: {
      // The reviewer's answer: only its own item's, while reviewing, once a round. Checked whole before it is
      // stored; an error goes back to the tool, which may call again.
      async verdict(p: Params<'factory.verdict'>) {
        const id = sessions.caller(p.token)
        const r = byReviewer(id)
        if (!r) throw new Error('factory_verdict: this chat reviews no item now')
        if (verdictOf(r, r.round, r.seat)) throw new Error('factory_verdict: this round already has its verdict')
        // Only within a turn this round sent it: a call held from an earlier round, or after its turn, judges nothing.
        const b = bindings.of(r, 'reviewer')
        if (!b || b.turns >= b.sent) throw new Error('factory_verdict: no review turn of this round is under way')
        const criteria = checkCriteria(JSON.parse(r.criteria ?? '[]'), p, (x) =>
          settings.redact(x, sessions.secrets(id)),
        )
        const s = reviewerOf(r)! // byReviewer found it so
        const pass = criteria.every((x) => x.pass)
        store.putVerdict(
          r,
          pass ? 1 : 0,
          JSON.stringify(criteria),
          settings.redact(p.notes ?? '', sessions.secrets(id)),
          {
            agent: s.agent,
            model: db.lastEvent(id, 'turn_end')?.model ?? mods().reportedOf(r.project, s.agent, s.model ?? null),
          },
        )
        sessions.setCheck(id, { round: r.round, pass })
        return {} // acted on once its turn ends and is counted (step)
      },
    },
    byReviewer,
    openRound,
    unreviewed,
    canSwap,
    swapBy,
    reviewStep,
    reviewerOf,
    roundOf,
  }
}
