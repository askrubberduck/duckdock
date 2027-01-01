// The review stage: a claimed item's way to its reviewers (protected paths, risk seats, its first round), each seat's
// reviewer chat asked for its verdict, the round's verdict settled (a pass to its PR or delivery, a fail back to the
// builder), a failed review handed to another builder (swap), and the reviewer's own tool (factory_verdict).
import { builtIn } from '../../../agents.ts'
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
} from '../../../protocol.ts'
import type { Ctx, Deps } from '../factory.ts'
import { chatNext, inRound, gist, type FactoryConfig } from '../policy/policy.ts'
import {
  checkCriteria,
  failedRounds,
  repeatOf,
  settleOf,
  stopsPush,
  criteriaOf,
  goneOf,
  ownOf,
} from '../policy/verdict.ts'
import { createPrompt, REMIND } from '../prompt.ts'
import { claimOf, reviewOf } from '../steps.ts'
import { isDoc } from '../store/rows.ts'
import {
  alreadyOf,
  askedAt,
  chainOf,
  dueOf,
  droppedOf,
  said,
  whyOf,
  type ChainStep,
  type ItemPatch,
  type ItemRow,
} from '../store/store.ts'

export function createReview(cx: Deps, mods: () => Ctx) {
  const {
    bindings,
    chat,
    config,
    db,
    transition,
    advance,
    halted,
    leads,
    kindsOf,
    log,
    logHere,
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
    return mods().again(r)
  }
  // read: the review pool, its seat's chat, verdict and limit (the provider only when a settled
  // chat without a verdict could move); decide: reviewOf; apply it.
  async function reviewStep(r: ItemRow, c: FactoryConfig) {
    const s = reviewerOf(r),
      v = verdictOf(r, r.round, r.seat)
    // On an out provider with another pool entry in: the seat's prompt goes to a new chat there (the old one idles
    // out by itself); with none in, it waits. The seat's messages stay counted, except the one a limit holds: both chats
    // share its budget, so providers out by turns never make a round endless.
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
        chat: s && {
          settled: settled(s.status),
          error: s.status === 'error',
          limited: !!sessions.limitOf(s.id),
        },
        verdict: !!v,
        waitUntil: r.wait_until,
      },
      Date.now(),
    )
    if (act === 'poolOff') return hold(r, because('poolOff', {})) // out ones wait; off ones never come back
    if (act === 'replace') {
      const e = await mods().seat(r, c)
      if (!e || !apply(r) || !canReplace(s!)) return
      const sent = bindings.of(r, 'reviewer')?.sent ?? 0,
        unread = sent && sessions.limitOf(s!.id) ? 1 : 0
      patch(r, { wait_until: null })
      bindings.put(r, 'reviewer', r.seat, { session: null, agent: null, fallback: null, sent: sent - unread })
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
    if (act === 'wait') return settled(s!.status) && !v ? mods().pastLimit(r, s!) : undefined
    // The verdict that the seat owes, asked of its settled chat: the brief (a fallback's new chat too), one reminder,
    // then hold after two turns without it.
    const sent = bindings.of(r, 'reviewer')?.sent ?? 0
    const n = chatNext(sent, !!v, () => !!db.lastEvent(s!.id, 'user'))
    if (n.to === 'park') return hold(r, n.reason)
    if (n.to === 'send') {
      const text = n.text === 'remind' ? REMIND : briefOf(r)
      patch(r, { wait_until: null })
      sessions.setCheck(s!.id, { round: r.round, pass: null })
      bindings.put(r, 'reviewer', r.seat, { sent: sent + 1 }) // before the send: a verdict counts only within a sent turn
      await send(r, s!.id, text, n.text === 'remind' ? 'remind' : 'review')
      return
    }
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
    // its causes, from the item as it failed
    void mods().causeOf(
      { ...r },
      whyText(what),
      { failed, notes: v.notes },
      isDoc(r) ? null : { dir: db.workspace(r.workspace!)?.dir, args: ['diff', '--shortstat', `${r.base}...${v.sha}`] },
    )
    // The cap over every builder: past it each failed round is the human's, so a rework gives one more.
    const n = failedRounds(store.verdictsAfter(r, askedAt(r)))
    if (n >= FACTORY_LOOP.rounds) return hold(r, because('rounds', { n, ids: failed.map((x) => x.id).join(', ') }))
    if (leads(r, 'fail') === 'hold') {
      const again = repeatOf(store.verdictsAfter(r, 0))
      return hold(r, again ? because('reviewRepeat', { ids: failed.map((x) => x.id).join(', '), ...again }) : what)
    }
    await mods().sendBack(r, 'fail', what, { note: 'rework', text: reworkText(r, failed, v.notes) })
  }
  // Another builder takes the next model the chain has not used of the matrix row opinion (the human, 2026-12-16), of
  // another family than the builder's when the row says other; an empty row: of the item's builder row, the other family
  // first. Every fit out: the first, which waits for its provider.
  // next: the one that would go on in place of r's builder, if one is left; steps: r's chain, its last builder named.
  const otherBuilder = async (r: ItemRow, c: FactoryConfig) => {
    // the last step's builder is the one at work now (a mark names none): the one that wrote the work (authorOf)
    const chain = chainOf(r),
      w = mods().author(r, 'wrote', c),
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
    return { next: row && next ? next : null, steps }
  }
  // Hands the branch of r, parked, to the builder next, told why, with attempts of its own: a new chat on it. r moves
  // first: its chats are idle, and no button of the human's may come between. Then they stop: the old builder's is
  // archived, so no post wakes it, and the human may restore it.
  // outcome: of the PR's step that it is at, not parked.
  async function handTo(r: ItemRow, steps: ChainStep[], next: AgentConfig, why: string, by: string, outcome?: string) {
    const rev = bindings.of(r, 'reviewer')?.session,
      was = bindings.of(r, 'builder')?.session
    let moved = false
    raw.transaction(() => {
      const f: ItemPatch = {
        attempts: 0,
        stall: 0,
        turns: 0,
        cost_usd: 0,
        builder_agent: next.agent,
        builder_model: next.model ?? null,
        builder_asked: null,
        due: null, // the old builder's
        ...store.refusedDoc(r),
        chain: JSON.stringify([...steps, { agent: next.agent, model: next.model ?? null, why } satisfies ChainStep]),
      }
      if (outcome) patch(r, { attempts: 0 }) // the way back is open to the new builder
      const to = because('by', { by })
      if (
        !(outcome ? advance(r, outcome, to, { ...f, merge_why: null }, { by }) : transition(r, 'build', to, f, { by }))
      )
        return
      bindings.unbind(r)
      bindings.round(r, true) // its next round's seat takes the other family of the new builder
      moved = true
    })()
    if (!moved) return
    if (rev) await sessions.interrupt({ session: rev }).catch(() => {})
    if (was) await sessions.archive({ session: was }).catch(() => {})
    log(r, 'build', 'build', `another builder: to ${next.agent} ${next.model ?? 'default'}`)
    setTimeout(mods().tick) // its new chat (start)
  }
  // Another builder for a PR whose own one has no attempt left, once a run; false: none, its wait is the human's.
  async function swapAt(r: ItemRow, outcome: string, why: FactoryWhy, text: string) {
    const c = config(r.project)
    if (!c || !mods().maySwap(r)) return false
    const { next, steps } = await otherBuilder(r, c),
      now = cx.current(r)
    if (!next || !now || halted(r.project)) return false
    store.putRuled(now, {
      ...{ kind: 'review', act: 'swap', about: null, words: null, proof: null },
      stop: JSON.stringify(why),
    })
    await handTo(now, steps, next, text, FOREMAN_BY, outcome)
    return true
  }
  const canSwap = async (r: ItemRow, c: FactoryConfig) => !!(await otherBuilder(r, c)).next
  // A failed review's park goes on with another builder (the act swap). by, note, may: as reworkBy's.
  async function swapBy(r: ItemRow, note: string | undefined, by: string, may = () => true): Promise<void> {
    const c = config(r.project)
    if (!c) throw new Error(`${r.key}'s project has no factory settings`)
    if (!r.workspace || !(await sessions.workspaceRevive(r.workspace)))
      throw new Error(`${r.key}'s workspace is gone: queue it again`)
    const { next, steps } = await otherBuilder(r, c),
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
        ...dueOf(now).map((m) => m.text), // what its builder was not told yet
        ...(note?.trim() ? [`The ${by === FOREMAN_BY ? "foreman's" : "human's"} note: ${note.trim()}`] : []),
      ].join('\n'),
      by,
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
        const s = reviewerOf(r)! // byReviewer found it so
        if (!bindings.of(r, 'reviewer')?.sent || settled(s.status))
          throw new Error('factory_verdict: no review turn of this round is under way')
        const criteria = checkCriteria(JSON.parse(r.criteria ?? '[]'), p, (x) =>
          settings.redact(x, sessions.secrets(id)),
        )
        const pass = criteria.every((x) => x.pass)
        store.putVerdict(
          r,
          pass ? 1 : 0,
          JSON.stringify(criteria),
          settings.redact(p.notes ?? '', sessions.secrets(id)),
          {
            agent: builtIn(s.agent),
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
    swapAt,
    swapBy,
    reviewStep,
    reviewerOf,
    roundOf,
  }
}
