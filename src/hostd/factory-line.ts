import {
  AGENTS,
  because,
  otherAgent,
  whyText,
  settled,
  midTurn,
  OFF_LINE,
  STEPPED,
  FACTORY_PROTECTED,
  type AgentConfig,
  type AgentKind,
  type FactoryKind,
  type FactoryCriterion,
  type FactoryVerdict,
  type FactoryWhy,
  type Params,
  type Result,
  type Session,
  type SessionEvent,
  reviewerOrder,
  builderModels,
  noBuilder,
  linePick,
  spawnPick,
  taskPick,
  type SessionId,
  type ProjectId,
  titleOf,
} from '../protocol.ts'
import { acceptanceOf } from '../tickets.ts'
import { lessonIds } from './factory-lessons.ts'
import {
  defectOf,
  divergeOf,
  gist,
  reviewNext,
  seatsOf,
  retryLeft,
  overOf,
  holds,
  nextStart,
  picks,
  settleOf,
  isDoc,
  serialHolds,
  type FactoryConfig,
  FP,
} from './factory-policy.ts'
import { createPrompt, REMIND } from './factory-prompt.ts'
import {
  alreadyOf,
  chainOf,
  droppedOf,
  rolesIn,
  said,
  whyOf,
  type ChainStep,
  type Charge,
  type ItemRow,
} from './factory-store.ts'
import { createViews } from './factory-views.ts'
import type { Ctx, Deps } from './factory.ts'
import { gitLimits } from './git.ts'
import { limits } from './limits.ts'
import { priceOf } from './prices.ts'
import { runFile } from './proc.ts'
import { runCheck } from './scripts.ts'

// An item's reviewer chat let go: its agent and fallback with it (FactoryItem.reviewerAgent, fallback).
export const NO_REVIEWER = { reviewer: null, reviewer_agent: null, reviewer_fallback: null }
// A turn's dollars: the agent's own figure, else its tokens priced (codex reports tokens only).
const costOf = (e: Extract<SessionEvent, { type: 'turn_end' }>) =>
  e.costUsd ?? (e.usage ?? []).reduce((n, u) => n + (u.costUsd ?? priceOf(u.model, u.tokens, u.long, u) ?? 0), 0)
export const NONE: Charge = { usd: 0, in: 0, out: 0, cacheRead: 0 }
// A turn's charge: its dollars and its tokens, summed over its usage rows.
export const chargeOf = (e: Extract<SessionEvent, { type: 'turn_end' }>): Charge =>
  (e.usage ?? []).reduce(
    (c, u) => ({
      ...c,
      in: c.in + u.tokens.in,
      out: c.out + u.tokens.out,
      cacheRead: c.cacheRead + u.tokens.cacheRead,
    }),
    { ...NONE, usd: costOf(e) },
  )
// A turn's charge on its item: the item's dollars, and its run's dollars and tokens.
export const paid = (
  r: Pick<ItemRow, 'cost_usd' | 'spent' | 'tokens_in' | 'tokens_out' | 'cache_read'>,
  c: Charge,
) => ({
  cost_usd: r.cost_usd + c.usd,
  spent: r.spent + c.usd,
  tokens_in: (r.tokens_in ?? 0) + c.in,
  tokens_out: (r.tokens_out ?? 0) + c.out,
  cache_read: (r.cache_read ?? 0) + c.cacheRead,
})
// What the reviewer judges: the task's own criteria (else the task itself), its kind's own ([factory.kinds]), and two
// that always hold for its done (doc: a document). ids c1, c2, ...
export const criteriaOf = (
  own: string[],
  kind: FactoryKind = 'code',
  extra: string[] = [],
  doc = kind !== 'code',
): { id: string; text: string }[] =>
  [
    ...(own.length ? own : ['the task in the prompt is done']),
    ...extra,
    ...(!doc
      ? [
          'tests and checks are not weakened (no stubs, skips, return true)',
          'changes stay within the task (Out of scope untouched)',
        ]
      : [
          'its conclusions rest on sources or data, not on assumptions',
          "it answers the task's question, and nothing outside the task",
        ]),
  ].map((text, i) => ({ id: `c${i + 1}`, text }))
// One of the two criteria that always hold for the item's done: never disputed, never dropped (6b).
export const fixedCriterion = (r: Pick<ItemRow, 'kind' | 'done'>, text: string) =>
  criteriaOf([], r.kind, [], isDoc(r))
    .slice(-2)
    .some((x) => x.text === text)
// A factory_verdict's criteria checked against those asked (want), in their order: each once, evidence on a pass,
// redacted (stored as the chat's events are: shown, indexed and sent out). Its notes too. Errors go back to the tool.
export function checkCriteria(
  want: { id: string; text: string }[],
  p: Pick<Params<'factory.verdict'>, 'criteria'>,
  redact: (s: string) => string,
): FactoryCriterion[] {
  const seen = new Map<string, FactoryCriterion>()
  for (const o of p.criteria) {
    const w = want.find((y) => y.id === o.id)
    if (!w) throw new Error(`factory_verdict: no criterion ${o.id}`)
    if (seen.has(o.id)) throw new Error(`factory_verdict: criterion ${o.id} given twice`)
    const evidence = o.evidence ? redact(o.evidence.trim()) : ''
    if (o.pass && !evidence) throw new Error(`factory_verdict: criterion ${o.id} passes without evidence`)
    seen.set(o.id, { id: o.id, text: w.text, pass: o.pass, evidence })
  }
  const missing = want.filter((y) => !seen.has(y.id)).map((y) => y.id)
  if (missing.length) throw new Error(`factory_verdict: missing criteria ${missing.join(', ')}`)
  return want.map((y) => seen.get(y.id)!)
}
export const data = (s: string) => `<data>\n${s.replace(/<\/?data>/gi, '')}\n</data>` // agents' text, framed for the watch
export const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ')
export const tableOf = (v: FactoryVerdict) =>
  [
    `duckdock factory review, round ${v.round} at ${v.sha ?? '?'}: ${v.pass ? 'all criteria pass' : 'failed'}`,
    '',
    '| | Criterion | Evidence |',
    '|---|---|---|',
    ...v.criteria.map((c) => `| ${c.pass ? 'pass' : 'FAIL'} | ${cell(c.text)} | ${cell(c.evidence)} |`),
    ...(v.notes.trim() ? ['', v.notes.trim()] : []),
  ].join('\n')

// The line: the queue's tick and its admission, a run's start, its builder and reviewer chats judged, the review
// settled. An item's views live in factory-views.ts, the line's prompts in factory-prompt.ts. Its chats' events are
// factory-chats.ts's, the race factory-race.ts's, planning factory-plan.ts's, the review seats factory-seats.ts's, and
// the human's resolve, stop, rank and halt factory-human.ts's.
export function createLine(cx: Deps, mods: () => Ctx) {
  const {
    chat,
    config,
    db,
    get,
    gone,
    halted,
    ownedChat,
    kindsOf,
    log,
    move,
    must,
    park,
    raw,
    resultOf,
    send,
    sessions,
    set,
    settings,
    still,
    store,
    verdictOf,
  } = cx
  // The item's reviewer chat, only while it is the one the line started.
  const reviewerOf = (r: ItemRow) => ownedChat(r.reviewer, r.workspace, (o) => o.reviewer)
  // The item's chats mid-turn (builder, reviewer, planner, roles): what a stop interrupts.
  const midChats = (r: ItemRow) =>
    [
      chat(r),
      reviewerOf(r),
      mods().plannerOf(r),
      ...Object.keys(rolesIn(r.roles)).map((n) => mods().roleOf(r, n)),
    ].filter((s): s is Session => !!s && midTurn(s.status))
  // A new builder chat's: the router's best for the kind (why: its log note; one with FACTORY_ROUTE.minN finished runs)
  // when it is one of the class's row's models and in the human's bounds; else the row's pick (linePick).
  const builderOf = (
    r: Pick<ItemRow, 'project' | 'kind' | 'class'>,
    c: FactoryConfig,
    out?: ReadonlySet<AgentKind>,
  ): (AgentConfig & { why?: string }) | null => {
    const bounds = settings.spawnOf(r.project),
      row = builderModels(c, r.class)
    const b = mods()
      .routeOf(r.project)
      .kinds.find((x) => x.kind === r.kind)?.best
    const fit =
      b
      && row
      && (!row.length || row.some((e) => e.agent === b.agent && (e.model ?? null) === (b.model ?? null)))
      && spawnPick(bounds, { agent: b.agent, ...(b.model && { model: b.model }) })
    if (b && fit)
      return {
        ...fit,
        why: `model by route: ${b.agent} ${b.model ?? 'default'} (${b.k}/${b.n}, ${Math.round(b.lo * 100)}–${Math.round(b.hi * 100)}%)`,
      }
    return linePick(c, r.class, { bounds, on: (a) => !off(a), ...(out && { out }) })
  }
  // One model in one form: the latest form a builder that asked for it so (agent and model) reported, else as asked.
  const reportedOf = (project: ProjectId, agent: string, asked: string | null) =>
    store.reportedModel(project, agent, asked) ?? asked
  // One judgment or start per item at a time; a trigger meanwhile is dropped (the next turn_end judges again).
  const busy = new Set<string>()
  const serial = async (r: Pick<ItemRow, 'project' | 'key'>, f: () => Promise<unknown>) => {
    const k = `${r.project}\n${r.key}`
    if (busy.has(k) || cx.down) return
    busy.add(k)
    try {
      await f()
    } catch (e) {
      if (cx.down) return
      const now = get(r.project, r.key)
      // A wait set meanwhile (a send whose agent failed to start at the provider, outage): the wait stands.
      if (now && now.state !== 'pr' && !OFF_LINE.includes(now.state) && !(now.wait_until! > Date.now()))
        park(now, because('factory', { text: String((e as Error)?.message ?? e) }))
    } finally {
      busy.delete(k)
    }
  }

  // Views (factory-views.ts) and prompts (factory-prompt.ts).
  const { view, viewRun, viewOpen, viewsAt, gateViews, dropDir } = createViews(cx, mods)
  const { blocksOf, briefOf, planBlock, promptVer, reworkText } = createPrompt(cx, mods)
  // Its worktree, then its chat; each saved as made, so a restart between them makes neither twice.
  // A run keeps its builder (the human's pick at enqueue, or the first chat's): a new chat (the last one failed or
  // gone) is made as the first was, its model as resolved (the chat's, else the agent CLI's default), its effort the
  // last chat's and its fast too (was; ponytail: a chat gone from the db takes none, a builder_effort column if that
  // matters).
  const builderAgentOf = (r: ItemRow, c: FactoryConfig, out?: ReadonlySet<AgentKind>) =>
    r.builder_agent
      ? {
          agent: r.builder_agent,
          ...(r.builder_model && { model: r.builder_model }),
          effort: undefined, // its last chat's (start)
          fast: undefined,
          why: undefined,
        }
      : r.pick_agent
        ? {
            agent: r.pick_agent,
            ...(r.pick_model && { model: r.pick_model }),
            effort: undefined,
            fast: undefined,
            why: undefined,
          }
        : builderOf(r, c, out)
  const start = (r: ItemRow) =>
    serial(r, async () => {
      const c = config(r.project)
      if (!c || halted(r.project)) return
      const outs = await mods().outsOf(c, r.project),
        b = builderAgentOf(r, c, outs)
      if (!b) return park(r, noBuilder(c, r.class)) // linePick's null
      const a = b.agent
      if (off(a)) return park(r, because('agentOff', { agent: a })) // the human turns it on, then resolves the item
      if (await mods().outFor(a, r.project)) return // its provider out: it starts once back
      if (r.state === 'queued') {
        // Started once a run: back from waiting-human, its ticket already is (and Jira may have no transition to it).
        const again = store.startedRun(r)
        if (!again && !FP.test(r.key) && !(await mods().fresh(r))) return // its retries and resumes keep the text it read
        if (must(r.project, r.key).state !== 'queued') return // moved meanwhile (a hub's release refused busy is the guard; this, the belt)
        const p = r.plan || store.movedSince(r, 'working', 0) ? null : await mods().planPick(r, c) // planned once a run, before it builds
        if (p && 'why' in p) log(r, r.state, r.state, `no plan: ${p.why}`)
        move(
          r,
          p && 'pick' in p ? 'planning' : 'working',
          whyOf(r.why)?.code === 'interrupted' ? because('interrupted', {}) : null,
          {
            review_sent: 0,
            review_turns: 0,
          },
        )
        if (!again) mods().ticket(r, 'started')
        if (!again && !r.race && !(p && 'pick' in p)) mods().race(r, c, b, outs) // a deep item plans, never races
      }
      const over = overOf(must(r.project, r.key), c) // before its prompt goes: a limit of 0 turns allows none
      if (over) return park(r, over)
      const was = chat(r)
      if (r.session && (!was || was.status === 'error')) set(r, { session: null }) // failed or gone: a new chat, in the same worktree
      // Stopped (factory.stop) during an await: what was made is kept, and nothing more is done.
      const state = r.state,
        on = () => must(r.project, r.key).state === state
      // Its worktree's dir deleted by hand: put back on its branch, else (the branch gone too) a fresh workspace.
      // A failed revive throws (parked as any start's error): only a gone branch drops the workspace.
      if (r.workspace && !(await sessions.workspaceRevive(r.workspace))) {
        if (r.session && chat(r)) await sessions.interrupt({ session: r.session }).catch(() => {}) // its chat stays where it was
        set(r, { workspace: null, session: null })
        if (!on()) return
      }
      const label = titleOf(r.prompt).replace(new RegExp(`^${r.race ?? r.key}:\\s*`), '') // the prompt's first line: KEY: title (tickets.ts draftOf)
      if (!r.workspace) {
        const w = await sessions.workspaceCreate({
          project: r.project,
          mode: 'worktree',
          ...(r.ticket_tracker && { ticket: { key: r.race ?? r.key, tracker: r.ticket_tracker } }), // a twin's: its item's ticket
          name: r.key.toLowerCase() + (r.run > 1 ? `-${r.run}` : ''),
          ...(label && { label }),
        }) // a run's own branch: an earlier run's may live on
        set(r, { workspace: w.id })
        if (!on()) return
      }
      if (state === 'planning') return mods().plan(r, c) // the worktree its builder takes over
      if (!r.session) {
        const { effort, fast } = r.builder_agent ? (was ?? {}) : b
        const s = await sessions.create(
          {
            workspace: r.workspace!,
            agent: b.agent,
            permission: 'bypass',
            plan: false,
            ...(b.model && { model: b.model }),
            ...(effort && { effort }),
            ...(fast && { fast: true }),
          },
          undefined,
          { factory: true, factoryKey: r.race ?? r.key, title: label ? `${r.key} ${label}` : r.key },
        )
        const asked = s.model ?? null
        set(r, {
          session: s.id,
          builder_agent: s.agent,
          builder_asked: asked,
          builder_model: r.builder_model ?? reportedOf(r.project, s.agent, asked),
        })
        if (b.why) log(r, r.state, r.state, b.why)
        if (!on()) return
      }
      await judgeNow(r) // a new chat, back from waiting-human, or a restart: its chat is idle with whatever it left
    })
  async function judgeNow(r: ItemRow) {
    const s = chat(r)
    if (!s) return gone(r)
    // A queued message runs: its turn_end judges; a wait, over or not: resume's; a question or dispute open: its answer's.
    if (s.status !== 'idle' || r.wait_until || must(r.project, r.key).asking || must(r.project, r.key).dispute) return
    // Its prompt not sent yet (a new chat; one kept from a stop or a restart before it went): nothing to judge.
    if (!db.lastEvent(s.id, 'user')) {
      if (halted(r.project) || (await mods().gated(r, s))) return
      const b = blocksOf(r),
        moved = chainOf(must(r.project, r.key)).at(-1)!.why
      set(r, { prompt_ver: promptVer(b) })
      const before = moved
        ? `duckdock factory: another agent worked on this task on this branch before you; its ${isDoc(r) ? 'document is' : 'commits are'} here. Its review loop did not converge: ${moved}\nFind the cause before you change more; do not repeat its attempts.\n\n---\n`
        : ''
      return void (await send(
        r,
        s.id,
        b.lessons + b.instruction + b.kind + b.why + planBlock(must(r.project, r.key)) + before + r.prompt + b.similar,
        'task',
      ))
    }
    const turn = db.lastEvent(s.id, 'turn_start')?.seq,
      bg = sessions.bgOf(s.id) // before the awaits: tasks that end meanwhile start a turn not shown yet
    const st = await sessions.workspaceStatus({ id: r.workspace! }),
      dir = db.workspace(r.workspace!)?.dir
    // The candidate's commit messages, for the lessons its builder named: read before the claim, stored with it.
    const msgs =
      !isDoc(r) && st.ahead && dir
        ? (
            await runFile(['git', 'log', '--format=%B', `${st.baseSha}..${st.head?.sha}`], {
              cwd: dir,
              timeoutMs: gitLimits.shortMs,
            })
          ).stdout
        : ''
    // Removed or parked meanwhile; or its chat went on (a turn, a question, an outage's wait): that is judged instead.
    const now = chat(r),
      at = must(r.project, r.key)
    if (!now || at.state !== 'working' || now.status !== 'idle' || at.wait_until || at.asking || at.dispute) return // idle: no question pends
    if (db.lastEvent(now.id, 'turn_start')?.seq !== turn) return judgeNow(r) // a whole turn ran: st is not its
    const c = config(r.project)
    if (!c) return park(r, because('noSettings', {}))
    const defect = defectOf(at, st)
    // Background tasks ran (tests, say): their end starts a turn, and that turn's end judges; Session.bg's drop to 0
    // judges one that never comes (onSession). A candidate goes on.
    // ponytail: a task that never ends (a dev server) and no commits keep the item working until the human acts.
    if (defect !== null && (bg || sessions.bgOf(now.id))) return void mods().waitBg(now.id)
    if (defect === null) {
      // The candidate: what held and revert are traced back to; lessons: those its builder named, in the candidate's
      // commits, a document's in its last message (or the document).
      // done already (factory_already, no commits): the base is the candidate; commits made it a usual one
      const already = !isDoc(at) && !st.ahead ? alreadyOf(at) : null
      const why = already
        ? because('already', { ref: already.ref })
        : isDoc(at) || !st.head?.sha
          ? null
          : because('candidate', { sha: st.head.sha })
      move(r, 'claimed', why, {
        sha: st.head?.sha ?? null,
        ...(at.already && !already && { already: null }),
        lessons: JSON.stringify(
          lessonIds(isDoc(at) ? `${db.lastEvent(now.id, 'assistant_text')?.text ?? ''}\n${resultOf(at) ?? ''}` : msgs),
        ),
      })
      return step(r)
    }
    if (!retryLeft(r) || halted(r.project)) return park(r, because('defect', { text: defect }))
    if (await mods().gated(r, s)) return
    const retry = said(because('retry', { text: defect }))
    set(r, { attempts: r.attempts + 1, ...retry })
    log(r, r.state, r.state, retry.reason)
    await send(
      r,
      s.id,
      `duckdock factory: not done yet: ${defect}. ${isDoc(at) ? 'Hand in your document with the factory_result tool' : 'Commit your work on this branch, leave the tree clean'}, then stop.`,
      'rework',
    )
  }

  // Past its claim the line acts here alone (tick, each turn_end and a halt's end call it). Each call reads the item as
  // stored now, its limits, the halt and its reviewer chat, and acts on that; every act after an await is preceded
  // by still(). What changed meanwhile is the next call's to see.
  async function step(at: ItemRow) {
    const r = get(at.project, at.key)
    if (!r || (!STEPPED.includes(r.state) && r.state !== 'planning')) return
    const c = config(r.project)
    const over = overOf(r, c)
    if (over) return park(r, over)
    if (halted(r.project)) return // planning, claimed and reviewing wait for the halt to end
    if (r.state === 'planning') return mods().plan(r, c!)
    if (r.state === 'claimed') {
      const direct = !seatsOf(r, c!, isDoc(r))
      const st = await sessions.workspaceStatus({ id: r.workspace! })
      if (!still(r, 'claimed')) return
      // the protected check on the claimed SHA: its class raised before any reviewer; unreviewed, it goes to the
      // human here, a reviewed item after its pass (settle)
      const hit = isDoc(r)
        ? null
        : await mods().touched(r, st.baseSha ?? st.baseBranch, r.sha, c!.protected ?? FACTORY_PROTECTED)
      if (!still(r, 'claimed')) return
      if (hit) mods().raiseClass(r)
      // done already, unreviewed: the human's (no PR of no commits)
      const already = alreadyOf(r)
      if (direct) return hit ? park(r, hit) : already ? park(r, because('already', { ref: already.ref })) : mods().pr(r)
      // Only a clean tree is reviewed: HEAD then names its content, which a count of dirty paths never would. A
      // document is its own content: its tree may be anything.
      if (st.dirty && !isDoc(r)) return park(r, because('dirty', { n: st.dirty }))
      const risk = await mods().riskOf(r, c!, st, r.sha, hit)
      if (!still(r, 'claimed')) return
      move(r, 'reviewing', null, { ...roundOf(r, c, st), ...risk })
      viewsAt(r, 'accept')
      return again(r)
    }
    if (c!.check?.length && !isDoc(r) && r.check_out === null) return check(r, c!.check)
    if (!reviewerOrder(c, 'claude').length) return park(r, because('poolOff', {})) // out ones wait; off ones never come back
    const s = reviewerOf(r),
      v = verdictOf(r, r.round, r.seat)
    // On an out provider with another pool entry in: the seat's prompt goes to a new chat there (the old one idles
    // out by itself); with none in, it waits. The seat's turns stay counted: both chats share its budget, so
    // providers out by turns never make a round endless.
    const canReplace = (s: Session) => {
      const wait = sessions.limitOf(s.id)
      return !wait?.resuming && !wait?.uncertain
    }
    if (s && settled(s.status) && !v && canReplace(s) && (await mods().outFor(s.agent, r.project, s.id))) {
      const e = await mods().seat(r, c!)
      if (!e || !still(r, 'reviewing') || !canReplace(s)) return
      set(r, { ...NO_REVIEWER, wait_until: null, review_sent: r.review_turns })
      sessions.clearLimit(s.id)
      log(r, r.state, r.state, `reviewer ${r.seat + 1}: ${s.agent} out, to ${e.agent}`)
      return again(r)
    }
    if (!s || (s.status === 'error' && !r.wait_until)) {
      // the seat's first chat, or the one before failed: a new one, of the pool entry the seat takes now
      const b = chat(r),
        e = await mods().seat(r, c!)
      if (!e || !still(r, 'reviewing')) return
      const n = await sessions.create(
        {
          workspace: r.workspace!,
          agent: e.agent,
          permission: 'bypass',
          plan: false,
          ...(e.model && { model: e.model }),
          ...(e.effort && { effort: e.effort }),
          ...(e.fast && { fast: true }),
        },
        undefined,
        {
          factory: true,
          factoryKey: r.race ?? r.key,
          reviewer: true,
          ...(b && { itemReviewOf: b.id, title: `reviewer${r.seat ? ` ${r.seat + 1}` : ''}: ${b.title}` }),
        },
      )
      set(r, { reviewer: n.id, reviewer_agent: e.agent, reviewer_fallback: e.fallback })
      return again(r)
    }
    // A turn runs: its turn_end calls again. Failed at the provider (wait_until): sent to again (its agent restarts);
    // one with its verdict waits for nothing.
    if (!settled(s.status) || (!v && (sessions.limitOf(s.id) || r.wait_until! > Date.now()))) return
    const n = reviewNext(r, !!v, () => !!db.lastEvent(s.id, 'user')) // a new chat (a fallback's) gets the brief
    if ('cut' in n) set(r, { review_turns: r.review_sent })
    if (n.to === 'park') return park(r, n.reason)
    if (n.to === 'settle') {
      if (r.wait_until) set(r, { wait_until: null })
      if (!v!.pass || r.seat + 1 >= seatsOf(r, c!, isDoc(r))) return settle(r, v!)
      // passed with a seat left: the next reviewer, the same round
      const k = r.seat + 1
      set(r, { seat: k, ...NO_REVIEWER, review_sent: 0, review_turns: 0 })
      log(r, r.state, r.state, `reviewer ${k} passed, reviewer ${k + 1} next`)
      return again(r)
    }
    const text = n.text === 'remind' ? REMIND : briefOf(r)
    set(r, { review_sent: r.review_sent + 1, wait_until: null }) // first: a verdict is taken only while a sent turn is unfinished
    await send(r, s.id, text, n.text === 'remind' ? 'remind' : 'review')
  }
  const again = (r: ItemRow) => void setTimeout(() => void serial(r, () => step(r))) // once this call has let go of the item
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
    review_sent: 0,
    review_turns: 0,
    seat: 0,
    ...(r.seat && NO_REVIEWER), // seat 0 again: a new chat, not the last seat's (ponytail: one chat an item; a chat a seat if reuse matters)
    check_out: null,
  }) // the human's drops out
  // The project's check, in the worktree as its scripts run (scripts.ts): a pass goes to the reviewer (its tail in the
  // brief), a failure or the cap back to the builder, an attempt as a claim with no commits is. A restart mid-run runs it
  // again. A flake (runCheck) passes, its files recorded.
  async function check(r: ItemRow, names: string[]) {
    const dir = db.workspace(r.workspace!)?.dir
    if (!dir) return park(r, because('workspaceGone', {}))
    store.dropFlakes(r) // a restart's: this run of the round's check records its own
    const out = await runCheck(settings, r.project, names, dir, limits.factoryCheckMs)
    if (!still(r, 'reviewing')) return
    if (!out.failed) {
      raw.transaction(() => {
        for (const f of out.flaky ?? []) store.putFlake(r, f.file)
        set(r, { check_out: out.tail })
      })()
      if (out.flaky)
        log(
          r,
          r.state,
          r.state,
          `check passed on a rerun of ${out.flaky.map((f) => f.file).join(', ')}: a flake\n${out.flaky.flatMap((f) => f.fails).join('\n')}`,
        )
      return again(r)
    }
    const how = `${out.failed.name}: ${out.failed.how}`,
      what = because('checkFailed', { how })
    if (!retryLeft(r)) return park(r, what)
    const s = chat(r)
    if (!s) return gone(r)
    move(r, 'working', what, { attempts: r.attempts + 1, stall: 0 })
    await send(
      r,
      s.id,
      `duckdock factory: the project's check failed on your work (${how}). Its output's end:\n\n---\n${out.tail || '(no output)'}\n---\n\nFix it on this branch, commit, leave the tree clean, then stop.`,
      'check',
    )
  }

  // The round's verdict, its turn over and counted: void if the worktree moved since the review began (a
  // document's: it cannot change, only a working builder hands one in); a pass gets the PR (a document: delivered), a
  // fail goes back to the builder with what failed.
  async function settle(r: ItemRow, v: FactoryVerdict) {
    const st = await sessions.workspaceStatus({ id: r.workspace! })
    if (!still(r, 'reviewing')) return
    const o = settleOf(r, v, st)
    if (o.to === 'park') return park(r, o.reason)
    if (o.to === 'deliver') return mods().deliver(r)
    if (o.to === 'pr') {
      // a protected path: reviewed, then the human's (resolve to pr carries this verdict)
      const hit = await mods().touched(r, r.base, v.sha, config(r.project)?.protected ?? FACTORY_PROTECTED)
      if (!still(r, 'reviewing')) return
      if (hit) return park(r, hit)
      const w = mods().raced(r)
      if (w && w !== r)
        return void serial(w, async () => (alreadyOf(w) ? mods().doneAlready(w) : await mods().pr(w, v)))
      if (!w) return
      return alreadyOf(r) ? mods().doneAlready(r) : mods().pr(r, v)
    }
    const { failed, what } = o
    void mods().lessonFrom(
      r,
      whyText(what),
      `${failed.map((x) => `${x.id} ${x.text}: ${x.evidence || '(no evidence given)'}`).join('\n')}${v.notes.trim() ? `\nthe reviewer's notes: ${v.notes.trim()}` : ''}`,
      isDoc(r) ? null : { dir: db.workspace(r.workspace!)?.dir, args: ['diff', '--shortstat', `${r.base}...${v.sha}`] },
    )
    set(r, { doc: null }) // failed: never judged again, parked and queued again or not
    const chain = chainOf(r),
      d = divergeOf(store.verdictsAfter(r, chain.at(-1)!.round))
    if (d) return await diverge(r, config(r.project)!, chain, d, what)
    if (!retryLeft(r)) return park(r, what)
    const s = chat(r)
    if (!s) return gone(r)
    move(r, 'working', what, { attempts: r.attempts + 1, stall: 0 })
    await send(r, s.id, reworkText(r, failed, v.notes), 'rework')
  }
  // A review loop that diverged (divergeOf) goes to the next model of the item's row the chain has not used, the other
  // family first: a new chat on the same branch, told the failures (not the history), with retries of its own. None
  // left, or every entry off: the human's. The old builder's chat is archived: no post wakes it, the human may restore it.
  // The old reviewer is stopped; a reviewer off its round is retired already (boardHold). The chain's limits (overOf)
  // hold for it whole.
  const diverge = async (
    r: ItemRow,
    c: FactoryConfig,
    chain: ChainStep[],
    d: NonNullable<ReturnType<typeof divergeOf>>,
    what: FactoryWhy,
  ) => {
    // the last window's builder is the one at work now (a mark names none): the item's own, else its chat's agent
    const now = r.builder_agent ?? chat(r)?.agent,
      steps = now
        ? [...chain.slice(0, -1), { ...chain.at(-1)!, agent: now, model: r.builder_model ?? r.builder_asked }]
        : chain,
      real = steps.flatMap((u) => (u.agent ? [{ agent: u.agent, model: u.model ?? null }] : [])),
      row = builderModels(c, r.class),
      // a model as its builder reported it; a step's unknown (its agent's default ran) rules out that agent's default
      // entry only
      seen = (a: AgentKind, m: string | null | undefined) => (m ? reportedOf(r.project, a, m) : null),
      used = real.map((u) => ({ agent: u.agent, model: seen(u.agent, u.model) })),
      left = (row?.length ? row : AGENTS.map((agent): AgentConfig => ({ agent }))).filter(
        (e) =>
          !off(e.agent) && !used.some((u) => u.agent === e.agent && (!e.model || seen(e.agent, e.model) === u.model)),
      ),
      other = now && otherAgent(now),
      order = [...left.filter((e) => e.agent === other), ...left.filter((e) => e.agent !== other)],
      p = taskPick(
        { models: order },
        { bounds: settings.spawnOf(r.project), on: AGENTS, out: new Set(), author: { agent: 'claude' } },
      ),
      next = order.length > 0 && 'pick' in p && p.pick
    const models = (xs: { agent: string; model?: string | null }[]) =>
      [...new Set(xs.map((x) => `${x.agent} ${x.model ?? 'default'}`))].join(', ')
    if (!row || !next) return park(r, because('diverge', { criterion: d.id, rounds: d.rounds, models: models(real) }))
    // stopped while the item holds them: a turn cut short charges the item still
    if (r.reviewer) await sessions.interrupt({ session: r.reviewer }).catch(() => {})
    if (r.session) await sessions.archive({ session: r.session }).catch(() => {})
    if (must(r.project, r.key).state !== r.state) return // moved meanwhile (the human's stop, say)
    const why = `${d.id} failed ${d.rounds} review rounds in a row, each time with new evidence:\n${d.evidence.map((e) => `- ${gist(e) || '(no evidence given)'}`).join('\n')}`
    move(r, 'working', what, {
      attempts: 0,
      stall: 0,
      session: null,
      ...NO_REVIEWER, // its next round's seat takes the other family of the new builder
      builder_agent: next.agent,
      builder_model: next.model ?? null,
      builder_asked: null,
      chain: JSON.stringify([
        ...steps,
        { agent: next.agent, model: next.model ?? null, round: r.round, why } satisfies ChainStep,
      ]),
    })
    log(r, 'working', 'working', `diverged on ${d.id}: to ${models([next])}`)
    setTimeout(tick) // its new chat (start)
  }

  // Only the item whose chat it is: a stale row can hold the same id.
  const bySession = (id: string) => store.workingOn(id).find((r) => chat(r)) ?? null

  // The item whose chat it is, in any live state (LIVE): a line chat's tracker writes and proposals.
  const byChat = (id: string) => store.liveOn(id).find((r) => chat(r)) ?? null

  // all: whatever its state (its turns count on the item even after it moved on).
  const byReviewer = (id: string, all = false) =>
    (all ? store.ofReviewer(id) : store.reviewingWith(id)).find((r) => reviewerOf(r)) ?? null
  // An agent the human turned off on this host: no builder starts on it, a review seat skips it.
  const off = (a: AgentKind) => !settings.agentOn(a)
  // Whether the builder the item would start on is (maybe) out: start asks again for sure.
  const waitsOut = (r: ItemRow, c: FactoryConfig) => {
    const out = new Set(
      [...(c.tasks?.code ?? []), ...(c.tasks?.routine ?? [])]
        .map((e) => e.agent)
        .filter((a) => mods().outNow(a, r.project)),
    )
    const b = builderAgentOf(r, c, out)
    return !!b && mods().outNow(b.agent, r.project)
  }

  // Its waiting builder told to carry on, once the wait is over, its provider back and its chat idle or failed (a send
  // to a failed chat starts its agent again); a turn still running ends and is judged as usual.
  const resume = (r: ItemRow) =>
    serial(r, async () => {
      const s = chat(r)
      if (!s) return gone(r)
      if (
        !settled(s.status)
        || sessions.limitOf(s.id)
        || must(r.project, r.key).state !== 'working'
        || halted(r.project)
      )
        return
      const o = await mods().outFor(s.agent, r.project, s.id)
      if (o) return void set(r, { wait_until: Math.max(o.until, Date.now() + 60_000) }) // not again each tick
      // Its own turn failed (outage's reason): told to carry on; one held before a send: judged as it would have been.
      const why = whyOf(r.why),
        out = why?.code === 'outage' ? why.args.err : undefined
      set(r, { wait_until: null, ...(out !== undefined && said(null)) })
      if (out === undefined) return judgeNow(r)
      await send(r, s.id, `duckdock factory: the provider was out (${out}). Carry on with the task.`, 'notice')
    })
  // Queued items start while the host (its factory.wip) and their project (wip) have room, the projects in turn (after:
  // the last to get a place); claimed and reviewing ones step (after a halt, a restart).
  let after: ProjectId | null = null
  function tick() {
    if (cx.down) return
    mods().probeOuts()
    const items = store.toTick()
    for (const r of store.owingComment()) void serial(r, () => mods().comment(r))
    for (const r of store.roleAccepts()) void serial(r, () => mods().roleStep(r)) // a role accepts: no wip place
    mods().productTick()
    for (const r of items) {
      if (r.race && mods().raceTick(r)) continue
      mods().watch(r)
      if (STEPPED.includes(r.state) || (r.state === 'planning' && r.workspace)) void serial(r, () => step(r))
      else if ((r.state === 'working' && !r.session) || r.state === 'planning') void start(r) // a restart between worktree and chat
      else if (r.state === 'working' && (r.asking || r.dispute)) void serial(r, () => mods().roleStep(r))
      else if (r.state === 'working' && r.wait_until && r.wait_until <= Date.now()) void resume(r)
      else if (r.state === 'queued' && r.file) void mods().file(r)
    }
    // after moves on with each pick, even one whose start bails (its provider out after all): the next project's turn.
    for (const r of picks(items, busy, canStart(), (p) => config(p)?.wip ?? 0, db.settings('host').factory?.wip, after))
      ((after = r.project), void start(r))
  }
  // A blocked one waits for prPoll's blocks, one whose ticket was unreadable for its wait: neither holds a place. One
  // whose builder's provider is (maybe) out holds none either: busy would count it; nor one of a halted project.
  // One canStart() judges a whole queue: the PRs and the halts are read once for it, not once an item.
  const canStart = (outs = store.providersOut().length) => {
    let pr: ItemRow[] | undefined
    const stops = new Map<ProjectId, boolean>()
    const stopped = (p: ProjectId) => stops.get(p) ?? (stops.set(p, halted(p)), stops.get(p)!)
    const inPr = (p: ProjectId) => (pr ??= store.inPr()).filter((x) => x.project === p).length
    return (r: ItemRow) => {
      const c = config(r.project)
      return (
        !r.file
        && !stopped(r.project)
        && !(r.wait_until! > Date.now())
        && !!c
        && !serialHolds(c.merge?.serial, isDoc(r), inPr(r.project))
        && !(outs && waitsOut(r, c))
      )
    }
  }
  // The item tick starts once a place frees (protocol.ts FactoryNext).
  const next = () => nextStart(store.toTick(), busy, canStart(), after)
  // The wip places held now, by project, as picks counts them.
  const held = () => {
    const n: Record<ProjectId, number> = {}
    for (const x of store.toTick()) if (holds(x, busy)) n[x.project] = (n[x.project] ?? 0) + 1
    return n
  }
  const ownOf = (r: ItemRow): string[] => (r.acceptance ? JSON.parse(r.acceptance) : acceptanceOf(r.prompt)) // an FP-<n>'s: its own text's
  return {
    api: {
      holds: (session: SessionId) => db.sessionOpts(session).factory === true, // a chat the line started
      // A chat an item on the line works or reviews with: session.archive refuses it.
      onLine: (session: SessionId) => !!byChat(session) || !!byReviewer(session) || !!mods().byPlanner(session, true),
      plans: (session: SessionId) => !!mods().byPlanner(session), // a planner chat: its MCP server lists factory_plan alone
      named: (session: SessionId) => store.namesChat(session), // a chat whose events a prune keeps (server.ts)
      // A workspace an item still on the line works in: session.start never puts a user's chat there.
      busy: (workspace: string) => store.inWorkspace(workspace).some((r) => !OFF_LINE.includes(r.state)),
      documents: (session: string) => ((r) => !!r && isDoc(r))(bySession(session)), // a builder whose result is a document: its MCP server lists factory_result
      // protocol.ts view.run and view.open, on an item.
      viewRun: (p: { project: ProjectId; key: string; name: string }) => viewRun(must(p.project, p.key), p.name),
      viewOpen,
      // A document kind's builder hands in its result: only a working item's own chat. The text is untrusted: stored to
      // be judged and read, never run. The latest one of the stint is what its turn's end judges.
      result(p: Params<'factory.result'>): Result<'factory.result'> {
        const id = sessions.caller(p.token),
          r = bySession(id)
        if (!r) throw new Error('factory_result: this chat builds no item now')
        if (!isDoc(r)) throw new Error(`factory_result: ${r.key} is a code task: commit your work instead`)
        const text = settings.redact(p.text, sessions.secrets(id)) // as the chat's events are: it is shown and sent out
        raw.transaction(() =>
          set(r, {
            doc: store.putResult(r, text),
          }),
        )()
        return {}
      },
      // A code builder's claim that the base does its task already (no commits): its turn's end claims the base, a
      // reviewer checks it. ref and evidence are untrusted: stored redacted, shown and sent to the reviewer as data.
      already(p: Params<'factory.already'>): Result<'factory.already'> {
        const id = sessions.caller(p.token),
          r = bySession(id)
        if (!r) throw new Error('factory_already: this chat builds no item now')
        if (isDoc(r))
          throw new Error(`factory_already: ${r.key} is a document task: hand in its result with factory_result`)
        const red = (x: string) => settings.redact(x, sessions.secrets(id))
        set(r, { already: JSON.stringify({ ref: red(p.ref.replace(/\s+/g, ' ').trim()), evidence: red(p.evidence) }) }) // ref: one line, it goes into the why
        return {}
      },
      // The reviewer's answer: only its own item's, while reviewing, once a round. Checked whole before it is
      // stored; an error goes back to the tool, which may call again.
      async verdict(p: Params<'factory.verdict'>) {
        const id = sessions.caller(p.token)
        const r = byReviewer(id)
        if (!r) throw new Error('factory_verdict: this chat reviews no item now')
        if (verdictOf(r, r.round, r.seat)) throw new Error('factory_verdict: this round already has its verdict')
        // Only within a turn this round sent it: a call held from an earlier round, or after its turn, judges nothing.
        if (r.review_turns >= r.review_sent)
          throw new Error('factory_verdict: no review turn of this round is under way')
        const criteria = checkCriteria(JSON.parse(r.criteria ?? '[]'), p, (x) =>
          settings.redact(x, sessions.secrets(id)),
        )
        const s = reviewerOf(r)! // byReviewer found it so
        store.putVerdict(
          r,
          criteria.every((x) => x.pass) ? 1 : 0,
          JSON.stringify(criteria),
          settings.redact(p.notes ?? '', sessions.secrets(id)),
          {
            agent: s.agent,
            model: db.lastEvent(id, 'turn_end')?.model ?? reportedOf(r.project, s.agent, s.model ?? null),
          },
        )
        return {} // acted on once its turn ends and is counted (step)
      },
    },
    blocksOf,
    builderOf,
    builderAgentOf,
    byReviewer,
    start,
    byChat,
    midChats,
    bySession,
    view: (r: ItemRow) => view(r), // one argument: a map's index is no light
    lightView: (r: ItemRow) => view(r, true),
    tick,
    held,
    next,
    serial,
    serving: (r: Pick<ItemRow, 'project' | 'key'>) => busy.has(`${r.project}\n${r.key}`),
    reviewerOf,
    dropDir,
    again,
    roundOf,
    viewsAt,
    gateViews,
    judgeNow,
  }
}
