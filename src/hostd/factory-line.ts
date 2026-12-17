import type { SQLQueryBindings } from 'bun:sqlite'

import { outage as failedAtProvider } from '../adapters/usage-limit.ts'
import { AGENT_TRAITS } from '../agents.ts'
import {
  AGENTS,
  because,
  otherAgent,
  whyText,
  settled,
  midTurn,
  FACTORY_CLASS,
  FACTORY_WATCH,
  OFF_LINE,
  RUNNING,
  STEPPED,
  FACTORY_PROTECTED,
  queueOf,
  rerank,
  type AgentConfig,
  type AgentKind,
  type FactoryKind,
  type FactoryCriterion,
  type FactoryItem,
  type FactoryVerdict,
  type FactoryWhy,
  type Params,
  type Result,
  type Session,
  type SessionEvent,
  reviewerOrder,
  configText,
  builderModels,
  noBuilder,
  linePick,
  plannerPick,
  PLANNER_ROLE,
  spawnPick,
  taskPick,
  type SessionId,
  type ProjectId,
  rankable,
  resolveRefusal,
  titleOf,
} from '../protocol.ts'
import { acceptanceOf } from '../tickets.ts'
import { lessonIds } from './factory-lessons.ts'
import {
  actAfter,
  roleAcceptor,
  defectOf,
  divergeOf,
  gist,
  reviewNext,
  seatOf,
  fallbackOf,
  RISK,
  risksOf,
  seatsOf,
  retryLeft,
  overOf,
  holds,
  nextStart,
  picks,
  settleOf,
  watchLog,
  watchNote,
  backoff,
  isDoc,
  limitsOf,
  raceOf,
  serialHolds,
  type Act,
  type FactoryConfig,
  FP,
} from './factory-policy.ts'
import { createPrompt, REMIND, REMIND_PLAN } from './factory-prompt.ts'
import {
  alreadyOf,
  askingOf,
  askOf,
  droppedOf,
  rolesIn,
  subtasksOf,
  said,
  whyOf,
  type By,
  type ChainStep,
  type Charge,
  type ItemRow,
} from './factory-store.ts'
import { createViews } from './factory-views.ts'
import type { Ctx, Deps } from './factory.ts'
import { GIT_SHA, git, gitLimits, gitNames, tryGit } from './git.ts'
import { limits } from './limits.ts'
import { priceOf } from './prices.ts'
import { runFile } from './proc.ts'
import { runCheck } from './scripts.ts'

// An item's reviewer chat let go: its agent and fallback with it (FactoryItem.reviewerAgent, fallback).
const NO_REVIEWER = { reviewer: null, reviewer_agent: null, reviewer_fallback: null }
// A turn's dollars: the agent's own figure, else its tokens priced (codex reports tokens only).
const costOf = (e: Extract<SessionEvent, { type: 'turn_end' }>) =>
  e.costUsd ?? (e.usage ?? []).reduce((n, u) => n + (u.costUsd ?? priceOf(u.model, u.tokens, u.long, u) ?? 0), 0)
const NONE: Charge = { usd: 0, in: 0, out: 0, cacheRead: 0 }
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
// settled. An item's views live in factory-views.ts, the line's prompts in factory-prompt.ts.
export function createLine(cx: Deps, mods: () => Ctx) {
  const {
    chat,
    config,
    db,
    flip,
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
  // A deep item's planner chat (plan), only while it is the one the line started: a read-only chat, as a role's.
  const plannerOf = (r: ItemRow) => ownedChat(r.planner, r.workspace, (o) => o.role === PLANNER_ROLE)
  // The item's chats mid-turn (builder, reviewer, planner, roles): what a stop interrupts.
  const midChats = (r: ItemRow) =>
    [chat(r), reviewerOf(r), plannerOf(r), ...Object.keys(rolesIn(r.roles)).map((n) => mods().roleOf(r, n))].filter(
      (s): s is Session => !!s && midTurn(s.status),
    )
  // A new builder chat's: the kind's own agent or model; else, with route.auto, the router's best for the kind (why: its
  // log note) when it is one of the class's row's models and in the human's bounds; else the row's pick (linePick).
  const builderOf = (
    r: Pick<ItemRow, 'project' | 'kind' | 'class'>,
    c: FactoryConfig,
    out?: ReadonlySet<AgentKind>,
  ): (AgentConfig & { why?: string }) | null => {
    const k = kindsOf(r.project, c)[r.kind]
    if (k?.builder) return k.builder
    const bounds = settings.spawnOf(r.project),
      row = builderModels(c, r.class)
    const b = c.route?.auto
      ? mods()
          .routeOf(r.project)
          .kinds.find((x) => x.kind === r.kind)?.best
      : null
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
  const bgWait = new Set<SessionId>() // builder chats whose judgment waits for their background tasks (judgeNow)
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

  // Views (factory-views.ts) and prompts (factory-prompt.ts): toPr is the line's, the views show it.
  // The user's To PR under way, by project/key: a repeat click gets the same call (push and gh pr create once).
  const toPr = new Map<string, Promise<FactoryItem>>()
  const { view, viewRun, viewOpen, viewsAt, gateViews, dropDir } = createViews(cx, mods, toPr)
  const { blocksOf, briefOf, planBlock, planBrief, promptVer, reworkText } = createPrompt(cx, mods)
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
        const p = r.plan || store.movedSince(r, 'working', 0) ? null : await planPick(r, c) // planned once a run, before it builds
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
        if (!again && !r.race && !(p && 'pick' in p)) race(r, c, b, outs) // a deep item plans, never races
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
      if (state === 'planning') return plan(r, c) // the worktree its builder takes over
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
  // A race (raceOf) at its item's first start: its twin, put on and started at once, its builder the rival. The twin
  // takes a wip place of its own: none free (the project's or the host's), no race. The week cap counts its dollars
  // (its put-on row, 'race of'), and each open twin's class limit left as spent already.
  const race = (r: ItemRow, c: FactoryConfig, b: AgentConfig, out: ReadonlySet<AgentKind>) => {
    const bounds = settings.spawnOf(r.project),
      cls = r.class ?? c.class ?? FACTORY_CLASS,
      key = `${r.key}-RACE${r.run}`,
      twins = store.toTick().filter((x) => x.project === r.project && x.race)
    const rival = raceOf({
      key: r.key,
      cls,
      doc: isDoc(r),
      seats: seatsOf(r, c, false),
      first: b.agent,
      row: builderModels(c, cls),
      fit: (e) => (off(e.agent) || out.has(e.agent) ? null : spawnPick(bounds, e)),
      week: {
        cap: c.weekUsd,
        spent: () =>
          mods().weekSpent(r.project) + twins.reduce((t, x) => t + Math.max(0, limitsOf(x, c).maxUsd - x.spent), 0),
        usd: limitsOf(r, c).maxUsd,
      },
    })
    if (!rival || get(r.project, key)) return
    const n = held(),
      hostWip = db.settings('host').factory?.wip
    if (
      (n[r.project] ?? 0) >= c.wip
      || (hostWip !== undefined && Object.values(n).reduce((a, x) => a + x, 0) >= hostWip)
    )
      return log(r, r.state, r.state, `no race: no free wip place for ${configText(rival)}`)
    raw.transaction(() => {
      store.putTwin(r, key, rival.agent, rival.model ?? null, Date.now())
      const t = must(r.project, key)
      log(t, null, 'queued', `race of ${r.key}: ${configText(rival)} against ${configText(b)}`)
      move(t, 'working', null)
      log(r, r.state, r.state, `race: ${configText(b)} against ${configText(rival)} in ${key}`)
    })()
    void start(must(r.project, key))
  }
  // The columns of a run's build: a twin's win hands them to its item (raced).
  const BUILD = [
    'workspace',
    'session',
    'reviewer',
    'reviewer_agent',
    'reviewer_fallback',
    'builder_agent',
    'builder_model',
    'builder_asked',
    'pick_agent',
    'pick_model',
    'sha',
    'base',
    'round',
    'seat',
    'dirty',
    'criteria',
    'review_sent',
    'review_turns',
    'attempts',
    'turns',
    'stall',
    'check_out',
    'chain',
    'risk',
    'prompt_ver',
    'already',
    'cost_usd',
    'spent',
    'tokens_in',
    'tokens_out',
    'cache_read',
    'watch',
    'wait_until',
    'waits',
    'lessons',
  ] as const satisfies readonly (keyof ItemRow)[]
  const buildOf = (x: ItemRow): Record<string, SQLQueryBindings> => Object.fromEntries(BUILD.map((k) => [k, x[k]]))
  const builtText = (x: ItemRow) =>
    configText({ agent: x.builder_agent ?? 'claude', ...(x.builder_model && { model: x.builder_model }) })
  // A twin's race is over once its item is built on no more (working, claimed or reviewing; a stop or a park ends it):
  // why, else null.
  const raceGone = (t: ItemRow) => {
    const o = get(t.project, t.race!)
    return !o || o.run !== t.run ? `${t.race} is gone` : RUNNING.includes(o.state) ? null : `${t.race} is ${o.state}`
  }
  // A race's loser, or a twin whose race is over: dropped, its chats stopped, its builder archived as a diverged one's;
  // its worktree stays, as any drop's. Its run counts for its builder as one that kept nothing (routeFrom).
  const lose = (r: ItemRow, why: FactoryWhy) => {
    const chats = midChats(r),
      s = r.session
    move(r, 'dropped', why)
    void (async () => {
      for (const x of chats) await sessions.interrupt({ session: x.id }).catch(() => {})
      if (s) await sessions.archive({ session: s }).catch(() => {})
    })()
  }
  // A pass in a race: the first of the item and its twin to pass wins, the other drops. The item's own pass goes on.
  // A twin's hands its build to the item (the build's columns, verdicts and flakes trade places; a working item is
  // claimed first, so the pass goes on from there), and the twin, now with the item's old build, drops. The item that
  // goes on, else null: none yet (the item's own act under way: the next step settles again), or the twin dropped (its
  // item stopped, parked or gone: never moved on by a twin).
  const raced = (r: ItemRow): ItemRow | null => {
    if (!r.race) {
      const t = get(r.project, `${r.key}-RACE${r.run}`)
      if (t?.race === r.key && !OFF_LINE.includes(t.state)) lose(t, because('raceLost', { to: builtText(r) }))
      return r
    }
    const gone = raceGone(r),
      o = get(r.project, r.race)
    if (gone || !o) return (lose(r, because('raceOff', { text: gone ?? `${r.race} is gone` })), null)
    if (mods().serving(o)) return null
    const mine = buildOf(r),
      its = buildOf(o)
    raw.transaction(() => {
      if (o.state === 'working') move(o, 'claimed', null)
      set(o, mine)
      set(r, its)
      store.swapRun(o, r.key)
      log(o, o.state, o.state, `race won by ${builtText(o)} in ${r.key}: its build goes on here`)
      lose(r, because('raceLost', { to: builtText(o) }))
    })()
    return o
  }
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
    if (defect !== null && (bg || sessions.bgOf(now.id))) return void bgWait.add(now.id)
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
    if (!retryLeft(r, c) || halted(r.project)) return park(r, because('defect', { text: defect }))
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
    if (r.state === 'planning') return plan(r, c!)
    if (r.state === 'claimed') {
      const direct = !seatsOf(r, c!, isDoc(r))
      const st = await sessions.workspaceStatus({ id: r.workspace! })
      if (!still(r, 'claimed')) return
      // the protected check on the claimed SHA: its class raised before any reviewer; unreviewed, it goes to the
      // human here, a reviewed item after its pass (settle)
      const hit = isDoc(r)
        ? null
        : await touched(r, st.baseSha ?? st.baseBranch, r.sha, c!.protected ?? FACTORY_PROTECTED)
      if (!still(r, 'claimed')) return
      if (hit) mods().raiseClass(r)
      // done already, unreviewed: the human's (no PR of no commits)
      const already = alreadyOf(r)
      if (direct) return hit ? park(r, hit) : already ? park(r, because('already', { ref: already.ref })) : mods().pr(r)
      // Only a clean tree is reviewed: HEAD then names its content, which a count of dirty paths never would. A
      // document is its own content: its tree may be anything.
      if (st.dirty && !isDoc(r)) return park(r, because('dirty', { n: st.dirty }))
      const risk = await riskOf(r, c!, st, r.sha, hit)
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
      const e = await seat(r, c!)
      if (!e || !still(r, 'reviewing') || !canReplace(s)) return
      set(r, { ...NO_REVIEWER, wait_until: null, review_sent: r.review_turns })
      sessions.clearLimit(s.id)
      log(r, r.state, r.state, `reviewer ${r.seat + 1}: ${s.agent} out, to ${e.agent}`)
      return again(r)
    }
    if (!s || (s.status === 'error' && !r.wait_until)) {
      // the seat's first chat, or the one before failed: a new one, of the pool entry the seat takes now
      const b = chat(r),
        e = await seat(r, c!)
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
  // The planner of a queued or planning item (plannerPick): its class's, its builder the author.
  const planPick = async (r: ItemRow, c: FactoryConfig) =>
    plannerPick(c, r.class ?? c.class ?? FACTORY_CLASS, {
      bounds: settings.spawnOf(r.project),
      on: (a) => !off(a),
      out: await mods().outsOf(
        c,
        r.project,
        AGENTS.filter((a) => AGENT_TRAITS[a].roles),
      ),
      author: builderAgentOf(r, c) ?? { agent: 'claude' },
    })
  // Its plan in, or none to come: to working, its builder starts in its worktree (tick's start).
  const toBuild = (r: ItemRow, note: string | null) => {
    if (note) log(r, r.state, r.state, note)
    move(r, 'working', null, { review_sent: 0, review_turns: 0 })
    setTimeout(tick)
  }
  // Its plan in: split by its subtasks (dropped, its settled planner archived), else (none, or refused) to working.
  const planned = (r: ItemRow) => {
    const tasks = subtasksOf(r.subtasks),
      not = tasks && mods().splitPlan(r, tasks)
    if (!tasks || not) return toBuild(r, not ? `no split: ${not}` : null)
    if (r.planner) void sessions.archive({ session: r.planner }).catch(() => {})
    setTimeout(tick)
  }
  // A planning item's next (step): a new planner chat, read-only in plan mode, for none or a failed one; then the brief,
  // a reminder, two turns without a plan the human's, as a reviewer's (reviewNext, its counts review_sent and
  // review_turns). Its plan in, at its turn's end: to working. No planner left (plannerPick): built without a plan.
  // A failure once it left planning (stopped, its planner removed) is not its: that move holds it.
  const plan = (r: ItemRow, c: FactoryConfig) =>
    planStep(r, c).catch((e: unknown) => {
      if (must(r.project, r.key).state === 'planning') throw e
    })
  async function planStep(r: ItemRow, c: FactoryConfig) {
    let s = plannerOf(r)
    if (s && (!settled(s.status) || sessions.limitOf(s.id))) return // its turn's end comes back here: its latest plan wins
    if (r.plan) return planned(r)
    if (r.wait_until! > Date.now()) return
    // Its worktree's dir deleted by hand: put back on its branch, else start makes a fresh one (planning, no workspace).
    if (!(await sessions.workspaceRevive(r.workspace!))) {
      if (!still(r, 'planning')) return
      set(r, { workspace: null, planner: null })
      return void setTimeout(tick)
    }
    if (!still(r, 'planning')) return
    if (!s || (s.status === 'error' && !r.wait_until)) {
      const p = await planPick(r, c)
      if (!still(r, 'planning')) return
      if (!p || 'why' in p) return toBuild(r, p ? `no plan: ${p.why}` : null)
      const e = p.pick
      s = await sessions.create(
        {
          workspace: r.workspace!,
          agent: e.agent,
          permission: 'ask',
          plan: true,
          ...(e.model && { model: e.model }),
          ...(e.effort && { effort: e.effort }),
          ...(e.fast && { fast: true }),
        },
        undefined,
        { factory: true, factoryKey: r.key, title: `planner: ${r.key}`, role: PLANNER_ROLE },
      )
      set(r, { planner: s.id })
      if (!still(r, 'planning')) return
    }
    const n = reviewNext(r, false, () => !!db.lastEvent(s.id, 'user'))
    if ('cut' in n) set(r, { review_turns: r.review_sent })
    if (n.to !== 'send') return park(r, because('noPlan', {}))
    set(r, { review_sent: r.review_sent + 1, wait_until: null })
    await send(r, s.id, n.text === 'remind' ? REMIND_PLAN : planBrief(r), n.text === 'remind' ? 'remind' : 'task')
  }
  // The branch's paths matching a protected glob, as a park reason; fails closed when git cannot list them.
  const touched = async (
    r: ItemRow,
    base: string | null | undefined,
    sha: string | null | undefined,
    globs: string[],
  ) => {
    if (!globs.length) return null
    const dir = db.workspace(r.workspace!)?.dir,
      from = await baseRef(r, dir, base)
    const out =
      dir && from && sha
        ? await git(
            dir,
            ['diff', '--name-only', '--no-renames', '-z', `${from}...${sha}`],
            {},
            gitLimits.shortMs,
          ).catch(() => null)
        : null
    if (out === null) return because('unlisted', {})
    const hit = out.split('\0').filter((f) => f && globs.some((g) => new Bun.Glob(g).match(f)))
    return hit.length ? because('protected', { paths: hit.join(', ') }) : null
  }
  // A base branch cut from the remote may have no local copy: then the remote's.
  const baseRef = async (r: ItemRow, dir: string | undefined, base: string | null | undefined) =>
    dir && base && (await tryGit(dir, ['rev-parse', '-q', '--verify', `${base}^{commit}`])) === null
      ? `${settings.remote(r.project)}/${base}`
      : base
  // A new review round's risk (risksOf) on its diff from st's base to sha, for its move to reviewing: a seat a signal, no
  // more than the free review entries outside the builder's family, never fewer than a round before. hit: touched's,
  // when the caller has it. The paths of an escape of the last RISK.escapeMs: its landed commit's against its first
  // parent. ponytail: a git diff per recent escape a round; cache by SHA if escapes pile up.
  const riskOf = async (
    r: ItemRow,
    c: FactoryConfig,
    st: Result<'workspace.status'>,
    sha: string | null | undefined,
    hit?: FactoryWhy | null,
  ): Promise<{ risk?: number }> => {
    if (isDoc(r)) return {}
    const dir = db.workspace(r.workspace!)?.dir,
      repo = db.project(r.project)?.path,
      from = await baseRef(r, dir, st.baseSha ?? st.baseBranch)
    hit ??= await touched(r, from, sha, c.protected ?? FACTORY_PROTECTED)
    const stat =
      (dir && from && sha && (await gitNames(dir, ['diff', '--numstat', '--no-renames', `${from}...${sha}`]))) || []
    const rows = stat.map((l) => l.split('\t')),
      landed = new Map(store.merges(r.project).map((l) => [`${l.key}\0${l.run}`, l.reason ?? ''])),
      shas = store
        .escapesSince(r.project, Date.now() - RISK.escapeMs)
        .flatMap((l) => landed.get(`${l.key}\0${l.run}`) ?? [])
        .filter((x) => GIT_SHA.test(x))
    const escaped = repo
      ? (await Promise.all(shas.map((x) => gitNames(repo, ['diff', '--name-only', `${x}^1`, x])))).flatMap(
          (x) => x ?? [],
        )
      : []
    const now = must(r.project, r.key),
      risks = risksOf({
        hit: hit && now.class_by !== 'protected' ? (hit.code === 'unlisted' ? 'unlisted' : 'protected') : null,
        lines: rows.reduce((n, [a, d]) => n + (Number(a) || 0) + (Number(d) || 0), 0),
        paths: rows.map((x) => x[2] ?? ''),
        escaped,
        diverged: chainOf(r).some((x) => x.why),
      })
    const builder = AGENT_TRAITS[builtBy(r, c)].anthropic,
      pool = reviewerOrder(c, 'claude').filter((e) => AGENT_TRAITS[e.agent].anthropic !== builder),
      out = await Promise.all(pool.map(async (e) => off(e.agent) || !!(await mods().outFor(e.agent, r.project)))),
      free = new Set(pool.filter((_, i) => !out[i]).map(configText)).size,
      kept = risks.slice(0, free),
      capped = risks.slice(free),
      risk = Math.max(now.risk, kept.length),
      base = seatsOf({ ...now, risk: 0 }, c, false)
    if (risks.length <= now.risk) return {}
    const why = `${kept.length ? ` + ${kept.join(' + ')}` : ''}${capped.length ? `; capped: ${capped.join(', ')}` : ''}`
    log(r, r.state, r.state, `seats: ${base + risk} (class ${base}${why})`)
    return risk > now.risk ? { risk } : {}
  }
  // The item's builder's agent: its chat's, else the one it took, else the one the line would pick.
  const builtBy = (r: ItemRow, c: FactoryConfig) =>
    chat(r)?.agent
    ?? r.builder_agent
    ?? linePick(c, r.class, { bounds: settings.spawnOf(r.project), on: (a) => !off(a) })?.agent
    ?? 'claude'
  // The review entry the item's current seat takes, its builder's family last; null: every entry not off is out.
  // fallback: the out agent it stands in for (fallbackOf).
  const seat = async (r: ItemRow, c: FactoryConfig) => {
    const order = reviewerOrder(c, builtBy(r, c))
    const out = await Promise.all(order.map(async (e) => off(e.agent) || !!(await mods().outFor(e.agent, r.project)))),
      e = seatOf(order, r.seat, out)
    return e && { ...e, fallback: fallbackOf(order, r.seat, out, e) }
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
    if (!retryLeft(r, config(r.project)!)) return park(r, what)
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
      const hit = await touched(r, r.base, v.sha, config(r.project)?.protected ?? FACTORY_PROTECTED)
      if (!still(r, 'reviewing')) return
      if (hit) return park(r, hit)
      const w = raced(r)
      if (w && w !== r) return void serial(w, async () => (alreadyOf(w) ? doneAlready(w) : await mods().pr(w, v)))
      if (!w) return
      return alreadyOf(r) ? doneAlready(r) : mods().pr(r, v)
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
    if (!retryLeft(r, config(r.project)!)) return park(r, what)
    const s = chat(r)
    if (!s) return gone(r)
    move(r, 'working', what, { attempts: r.attempts + 1, stall: 0 })
    await send(r, s.id, reworkText(r, failed, v.notes), 'rework')
  }
  // The chain with a new divergence window from the human's resolve or queue: the rounds before it count no more
  // (divergeOf). A mark names no builder: whoever builds then (diverge).
  const chainMark = (r: ItemRow) => JSON.stringify([...chainOf(r), { round: r.round } satisfies ChainStep])
  // The item's builder chat, unless it failed for good: the human's rework goes to it.
  const live = (r: ItemRow) => ((s) => (s?.status === 'error' ? null : s))(chat(r))
  // The run's builder chain (ItemRow.chain): its first window alone till a loop diverged or the human queued it again.
  const chainOf = (r: ItemRow): ChainStep[] => (r.chain ? JSON.parse(r.chain) : [{ round: 0 }])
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
  // A pass on done already: the item ends without a PR, its ticket done, told what did it.
  function doneAlready(r: ItemRow, w?: By) {
    const { ref } = alreadyOf(r)!
    move(r, 'already', because('already', { ref }), {}, w)
    const c = config(r.project)
    if (!c || c.tracker === false) return
    const at = { ...r }
    void cx
      .tell(
        r.project,
        r.key,
        settings.redactStored(
          `duckdock factory: ${r.key} was done already, by ${ref}. A review found every criterion met.`,
        ),
      )
      .then(
        () => !cx.down && mods().ticket(at, 'done'),
        (e) => void (!cx.down && log(at, at.state, at.state, `tracker: ${(e as Error)?.message ?? e}`)),
      )
  }
  // Only a working item needs the human; any other lets go of the ref (start makes a new chat).
  function onRemoved(id: SessionId) {
    if (cx.down) return
    acts.delete(id)
    marks.delete(id) // its id may come back as another chat
    bgWait.delete(id)
    store.dropProductChat(id)
    for (const r of store.ofChat(id)) {
      if (r.state === 'working') gone(r)
      else set(r, { session: null })
    }
    for (const r of store.ofReviewer(id)) {
      set(r, NO_REVIEWER)
      if (r.state === 'reviewing') park(r, because('reviewerRemoved', {}))
    }
    for (const r of store.ofPlanner(id)) {
      set(r, { planner: null })
      if (r.state === 'planning')
        void serial(r, async () => {
          const now = must(r.project, r.key)
          if (now.state === 'planning')
            now.plan ? planned(now) : toBuild(now, 'planner chat removed: built without a plan')
        })
    }
    setTimeout(tick) // a wip place may be free
  }

  // Only the item whose chat it is: a stale row can hold the same id.
  const bySession = (id: string) => store.workingOn(id).find((r) => chat(r)) ?? null

  // The item whose chat it is, in any live state (LIVE): a line chat's tracker writes and proposals.
  const byChat = (id: string) => store.liveOn(id).find((r) => chat(r)) ?? null

  // all: whatever its state (its turns count on the item even after it moved on).
  const byReviewer = (id: string, all = false) =>
    (all ? store.ofReviewer(id) : store.reviewingWith(id)).find((r) => reviewerOf(r)) ?? null
  // planning: only while it plans.
  const byPlanner = (id: string, planning = false) =>
    store.ofPlanner(id).find((r) => (!planning || r.state === 'planning') && plannerOf(r)) ?? null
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

  // The provider's error that ended this turn (cost: its charge) or the chat (error status, NONE), if that is what
  // ended it: its cost counts, nothing else; its provider goes out (markOut), the item waits with it, and nothing
  // judges it meanwhile.
  const outage = (r: ItemRow, id: SessionId, cost: Charge, f: Record<string, SQLQueryBindings> = {}) => {
    const limit = sessions.limitOf(id)
    if (limit?.uncertain) {
      set(r, paid(r, cost))
      return true
    }
    const marked = limit && db.lastEvent(id, 'usage_limit')
    const err = marked?.type === 'usage_limit' ? marked.message : acts.get(id)?.err
    if (!err || (!limit && !failedAtProvider(err))) return false
    const why = said(because('outage', { err: err.slice(0, 300) }))
    set(r, { ...(limit ? {} : f), ...paid(r, cost), wait_until: limit?.resetAt ?? backoff(0, Date.now()), ...why }) // till markOut sets the provider's
    log(r, r.state, r.state, why.reason)
    void mods()
      .markOut(id, r.project, err, limit?.resetAt)
      .catch(() => {})
    const over = overOf(r, config(r.project))
    if (over) park(r, over)
    return true
  }

  // A reviewer's or planner's turn an outage cut short: sent again, review_sent back by one (never below the turns
  // counted).
  const rewound = (r: ItemRow) => ({ review_sent: Math.max(r.review_sent - 1, r.review_turns) })
  // Its item waits on the chat's answer: a reviewing one's verdict of its round, a planning one's plan.
  const owes = (r: ItemRow) =>
    r.state === 'reviewing' ? !verdictOf(r, r.round, r.seat) : r.state === 'planning' && !r.plan
  // The reviewer's or planner's turn, counted on the item (not for stalls); then step acts on what it left. An
  // outage's turn is sent again (review_sent back by one), once the wait is over.
  function onReviewerTurn(r: ItemRow, e: Extract<SessionEvent, { type: 'turn_end' }>) {
    if (owes(r) && outage(r, e.session, chargeOf(e), rewound(r))) return
    set(r, {
      turns: r.turns + 1,
      ...paid(r, chargeOf(e)),
      ...((r.state === 'reviewing' || r.state === 'planning') && { review_turns: r.review_turns + 1 }),
    })
    const over = overOf(r, config(r.project))
    if (over) return park(r, over)
    again(r) // after the turn's own end: hostd sets the chat idle right after this event
  }

  const acts = new Map<string, Act>()
  // A chat the line starts is marked in its own row (sessions.create's factory), for good: replaced or orphaned, it
  // stays a factory one. Never from factory_items.session: that id outlives its chat, and ids come back.
  // A chat's factory mark is set as it is made and never changes: looked up once, not on every event.
  const marks = new Map<SessionId, boolean>()
  const ours = (id: SessionId) => marks.get(id) ?? (marks.set(id, !!db.sessionOpts(id).factory), marks.get(id)!)
  const own = (id: string) => store.ofChat(id).filter((r) => chat(r))

  // A turn's dollars go to the run whose chat it is, whatever it does now (stopped, dropped, enqueued again over); only
  // a working item's turn counts beyond them.
  const charge = (id: string, c: Charge) => {
    const r = own(id)[0]
    if (r) return set(r, paid(r, c))
    store.chargeRun(id, c)
  }

  function boardTurnEnd(e: Extract<SessionEvent, { type: 'turn_end' }>) {
    const c = chargeOf(e),
      q = byReviewer(e.session, true) ?? byPlanner(e.session),
      o = q ? null : mods().byRole(e.session),
      r = q ?? o?.r ?? bySession(e.session)
    if (!r) return charge(e.session, c)
    set(r, paid(r, c))
    const over = overOf(r, config(r.project))
    if (over) return park(r, over)
    if (q) return again(q)
    if (o) return void setTimeout(() => void serial(r, () => mods().roleStep(r)))
    if (!r.asking && !r.dispute) setTimeout(() => void serial(r, () => judgeNow(must(r.project, r.key)))) // as stored then
  }

  // After each turn: the limits, then the artifacts.
  function onEvent(e: SessionEvent) {
    if (cx.down || !ours(e.session)) return
    const now = Date.now(),
      a: Act = acts.get(e.session) ?? { at: now, turn: null, call: '', tool: '', n: 0, asked: new Map() }
    acts.set(e.session, a)
    Object.assign(a, actAfter(a, e, now))
    if (e.type === 'question') {
      a.asked.set(e.id, now)
      for (const r of own(e.session)) if (r.state === 'working') log(r, r.state, r.state, 'question asked') // the wait's start, for metrics
    } else if (e.type === 'answered' && a.asked.has(e.id)) {
      // a wait a move or the turn's end dropped already logged its end
      for (const r of own(e.session))
        if (r.ask)
          log(
            r,
            r.state,
            r.state,
            `question ${e.answers ? 'answered' : e.by === 'agent' ? 'withdrawn' : 'declined'} after ${Math.round((now - a.asked.get(e.id)!) / 60_000)}m`,
          )
      a.asked.delete(e.id)
    }
    if (e.type !== 'turn_end') return
    a.turn = null
    // The model its builder runs, as it reports it, on the run whose chat it is, whatever it does now (as charge).
    const mine = own(e.session)
    if (e.model) {
      for (const r of mine) store.setBuilderModel(r.project, r.key, e.model) // no updated_at: the item did not move
      if (!mine.length) store.setRunModel(e.session, e.model)
    }
    for (const r of mine) if (r.ask) (log(r, r.state, r.state, 'question dropped (turn ended)'), set(r, { ask: null })) // its waits end with it
    // A turn a board post woke it to (a reply to the reviewer, say): paid, but no turn of its work to count; what
    // waited on its chat's turn goes on as after any.
    if (sessions.boardTurn(e.session)) return boardTurnEnd(e)
    const q = byReviewer(e.session, true) ?? byPlanner(e.session)
    if (q) return onReviewerTurn(q, e)
    if (store.reviewedRun(e.session)) return charge(e.session, chargeOf(e)) // a reviewer its key was enqueued again over
    const pp = mods().byProduct(e.session)
    if (pp) return mods().onProductTurn(pp, e)
    const o = mods().byRole(e.session)
    if (o) return mods().onRoleTurn(o.r, o.name, e)
    const r = bySession(e.session)
    if (!r) return charge(e.session, chargeOf(e))
    if (sessions.limitOf(e.session) && outage(r, e.session, chargeOf(e))) return
    // Asked or disputing: its turn's end waits for the answer, judged by none (as an outage's wait: no defect, stall or turn).
    if (r.asking || r.dispute) {
      set(r, paid(r, chargeOf(e)))
      const over = overOf(r, config(r.project))
      return void (over ? park(r, over) : setTimeout(() => void serial(r, () => mods().roleStep(r)))) // an answer in already goes now
    }
    if (outage(r, e.session, chargeOf(e))) return
    const stall = e.diffstat?.length || isDoc(r) || r.already ? 0 : r.stall + 1 // a document's turn need change no file, nor a claim of done already
    set(r, {
      turns: r.turns + 1,
      ...paid(r, chargeOf(e)),
      stall,
      wait_until: null,
    })
    const over = overOf(r, config(r.project), stall)
    if (over) return park(r, over)
    // After the turn's own end: hostd sets the chat idle right after this event.
    setTimeout(() => void serial(r, () => judgeNow(r)))
  }
  // The builder's ask: its oldest pending question, as sessions holds it (each change of them comes with a status).
  // A chat that fails or asks for approval needs the human; one waiting on questions alone does not, nor one failed
  // at the provider (outage).
  function onSession(s: Session) {
    if (cx.down || !ours(s.id)) return
    // A judgment held for background tasks whose end started no turn (one stopped, say): judged once a turn had time
    // to show (claude says turn_started at the model's first answer); one that did is its own turn_end's.
    if (!s.bg && bgWait.delete(s.id)) {
      const turn = db.lastEvent(s.id, 'turn_start')?.seq
      setTimeout(() => {
        if (cx.down) return // stopped within the grace: its database is closed
        const r = bySession(s.id)
        if (r && db.lastEvent(s.id, 'turn_start')?.seq === turn) void serial(r, () => judgeNow(r))
      }, limits.factoryBgGraceMs).unref() // a stopped hostd's exit does not wait out the grace
    }
    const pending = sessions.asks(s.id),
      first = pending.find(([, qs]) => qs)
    const w = bySession(s.id),
      was = askOf(w?.ask)?.id
    if (w && was !== first?.[0]) {
      // gone with no answer event (its agent stopped): the wait's end, for metrics
      if (was && acts.get(s.id)?.asked.delete(was)) log(w, w.state, w.state, 'question dropped (agent stopped)')
      set(w, {
        ask: first
          ? JSON.stringify({ id: first[0], questions: first[1], ts: acts.get(s.id)?.asked.get(first[0]) ?? Date.now() })
          : null,
      })
    }
    if (s.status !== 'error' && s.status !== 'needs-approval') return
    if (w && (s.status === 'error' ? !outage(w, s.id, NONE) : pending.some(([, qs]) => !qs)))
      park(w, because('chat', { status: s.status }))
    mods().onRoleSession(s)
    mods().onProductSession(s)
    // A reviewer failed at the provider: its unfinished turn is sent again to the same chat, once the wait is over.
    const q = byReviewer(s.id) ?? byPlanner(s.id, true)
    if (q && !(s.status === 'error' && owes(q) && (q.wait_until || outage(q, s.id, NONE, rewound(q)))))
      park(q, because(q.state === 'planning' ? 'plannerChat' : 'reviewerChat', { status: s.status }))
  }

  // The watchdog's note on an item's running chat, past a threshold; null once it is not.
  const watchOf = (r: ItemRow) => {
    const s =
        r.state === 'working'
          ? r.asking
            ? null
            : chat(r)
          : r.state === 'reviewing'
            ? reviewerOf(r)
            : r.state === 'planning'
              ? plannerOf(r)
              : null,
      a = s && acts.get(s.id),
      c = config(r.project) // asking: its quiet is the wait
    if (!s || s.status !== 'working' || !a || !c) return null
    return watchNote(a, { ...FACTORY_WATCH, ...c.watch }, Date.now())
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
      if (r.race && raceGone(r)) {
        void serial(r, async () => {
          const t = get(r.project, r.key),
            gone = t && !OFF_LINE.includes(t.state) && raceGone(t)
          if (gone) lose(t, because('raceOff', { text: gone }))
        })
        continue
      }
      const note = watchOf(r),
        w = watchLog(note, r.watch)
      if (w.set) {
        if (w.log) log(r, r.state, r.state, w.log)
        store.setWatch(r.project, r.key, note) // no updated_at: the item did not move
      }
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
      onLine: (session: SessionId) => !!byChat(session) || !!byReviewer(session) || !!byPlanner(session, true),
      plans: (session: SessionId) => !!byPlanner(session), // a planner chat: its MCP server lists factory_plan alone
      limitCanResume(s: Session) {
        if (!db.sessionOpts(s.id).factory) return true
        if (halted(s.workspace.projectId)) return false
        const r = bySession(s.id)
        if (r) return r.state === 'working'
        const q = byReviewer(s.id) ?? byPlanner(s.id)
        if (q) return owes(q)
        const role = mods().byRole(s.id)
        if (role)
          return (
            (role.r.state === 'working' && askingOf(role.r.asking)?.to === role.name && role.r.answer == null)
            || (role.r.state === 'delivered' && roleAcceptor(role.r.acceptor)?.name === role.name)
          )
        const project = mods().byProduct(s.id)
        return !!project && store.decision(store.product(project)?.decision ?? 0)?.outcome === 'asked'
      },
      named: (session: SessionId) => store.namesChat(session), // a chat whose events a prune keeps (server.ts)
      // A workspace an item still on the line works in: session.start never puts a user's chat there.
      busy: (workspace: string) => store.inWorkspace(workspace).some((r) => !OFF_LINE.includes(r.state)),
      documents: (session: string) => ((r) => !!r && isDoc(r))(bySession(session)), // a builder whose result is a document: its MCP server lists factory_result
      // The items going to PR now (FactoryItem.busy 'pr'), held in memory: server.ts factorySeen's gate.
      goingToPr: () => [...toPr.keys()].join(' '),
      onEvent,
      onSession,
      onRemoved,
      // protocol.ts view.run and view.open, on an item.
      viewRun: (p: { project: ProjectId; key: string; name: string }) => viewRun(must(p.project, p.key), p.name),
      viewOpen,
      // The human's order of a queued item in its project's queue (protocol.ts rerank).
      rank(p: Params<'factory.rank'>): FactoryItem {
        const r = must(p.project, p.key.toUpperCase())
        if (!rankable(r))
          throw new Error(`${r.key} is ${r.blocked ? 'blocked' : r.state}: only a queued item is ordered`)
        const queue = queueOf(store.queuedRanks(r.project), (x) => x.created_at),
          ranks = rerank(queue, r.key, p.before?.toUpperCase() ?? null)
        if (!ranks) throw new Error(`${p.before} is not queued in this project`)
        raw.transaction(() => ranks.forEach((x) => store.setRank(r.project, x.key, x.rank)))()
        return mods().view(must(r.project, r.key))
      },
      halt(p: Params<'factory.halt'>) {
        if (!db.project(p.project)) throw new Error(`no project ${p.project}`)
        if (p.on !== halted(p.project)) store.putEvent(p.project, p.on ? 'halt' : 'resume', null, 'the human')
        flip(p.project, { halted: p.on ? { at: Date.now(), by: 'the human' } : undefined })
        if (!p.on) setTimeout(tick)
        return {}
      },
      async resolve(p: Params<'factory.resolve'>): Promise<FactoryItem> {
        const r = must(p.project, p.key.toUpperCase())
        if (r.race) throw new Error(`${r.key} races ${r.race}: it is never resolved`)
        const k = `${r.project}/${r.key}`,
          going = toPr.get(k)
        if (going) {
          if (p.to === 'pr') return going
          throw new Error(`${r.key} is going to PR`)
        }
        const refusal = resolveRefusal(r.key, r.state, p.to)
        if (refusal) throw new Error(refusal)
        if (p.to === 'pr') {
          // The artifacts as the claim's are judged (commits ahead, a clean tree); the verdict is the human's to override.
          const v = (async () => {
            if (isDoc(r))
              throw new Error(`${r.key} is a ${r.kind} item: its document goes to its acceptor, not to a PR`)
            if (halted(r.project)) throw new Error(`the line of ${r.project} is halted: no PR is made`)
            const w = r.workspace ? db.workspace(r.workspace) : null
            if (!w?.branch) throw new Error(`${r.key} has no workspace branch`)
            if (!(await sessions.workspaceRevive(w.id)))
              throw new Error(`${r.key}'s workspace and its branch ${w.branch} are gone: queue it again`)
            const st = await sessions.workspaceStatus({ id: r.workspace! })
            if (!st.ahead) throw new Error(`${r.key} has no commits ahead of ${st.baseBranch ?? 'the base branch'}`)
            if (st.dirty) throw new Error(`${r.key} has ${st.dirty} uncommitted change(s)`)
            if (must(r.project, r.key).state !== 'waiting-human') throw new Error(`${r.key} moved meanwhile`)
            set(r, { sha: st.head?.sha ?? null, signed: st.head?.sha ?? null }) // the human's accept on this sha ([factory.merge] M5, M6)
            log(r, r.state, r.state, 'to PR by the human', { by: 'the human' })
            const verdict = verdictOf(r)
            await mods().pr(r, verdict?.sha === r.sha ? verdict : undefined) // the reviewer's table goes on the PR when it judged this HEAD
            toPr.delete(k) // done: the answer is not busy
            return view(must(r.project, r.key))
          })().finally(() => (toPr.delete(k), r.session && sessions.touch(r.session)))
          toPr.set(k, v)
          if (r.session) sessions.touch(r.session) // its chat owes nothing while busy (Session.owes), and again after
          return v
        }
        if (p.to === 'already') {
          // the human's accept of a claim no reviewer judged (no seats): ends as a reviewer's pass would
          if (!alreadyOf(r)) throw new Error(`${r.key} claims nothing done already`)
          doneAlready(r, { by: 'the human' })
          return view(must(r.project, r.key))
        }
        // a chat mid-turn (an approval waits, say) would go on while the line moves the item
        const busy = (x: ItemRow) => ((s) => !!s && midTurn(s.status))(chat(x))
        if (p.to === 'reviewing') {
          // the human's review again of a parked item's work as it stands: claimed again on its HEAD, so the claim's
          // checks (step) hold for it; a new round, its builder chat not told
          if (p.note) throw new Error(`${r.key}: a review again takes no note`)
          if (!config(r.project)) throw new Error(`${r.key}'s project has no factory settings`)
          if (isDoc(r) && !r.doc) throw new Error(`${r.key} has no document handed in: queue it again`)
          const w = r.workspace ? db.workspace(r.workspace) : null
          if (!w || !(await sessions.workspaceRevive(w.id)))
            throw new Error(`${r.key}'s workspace is gone: queue it again`)
          const st = await sessions.workspaceStatus({ id: w.id })
          if (!isDoc(r) && !st.ahead)
            throw new Error(`${r.key} has no commits ahead of ${st.baseBranch ?? 'the base branch'}`)
          if (toPr.has(k)) throw new Error(`${r.key} is going to PR`)
          const now = must(r.project, r.key)
          if (now.state !== 'waiting-human') throw new Error(`${r.key} moved meanwhile`)
          if (busy(now)) throw new Error(`${r.key}'s builder chat is mid-turn: answer the chat's approval first`)
          move(
            now,
            'claimed',
            because('by', { by: 'the human' }),
            { sha: st.head?.sha ?? null, turns: 0, cost_usd: 0, wait_until: null, stall: 0, chain: chainMark(now) },
            { by: 'the human' },
          )
          again(now)
          return view(must(r.project, r.key))
        }
        if (p.to === 'rework') {
          // the human's one more attempt on a parked item: the same chat gets what failed (a failed review's park) or
          // the human's note alone, no queue, attempts as they are
          const why = whyOf(r.why),
            v = why?.code === 'reviewFailed' ? verdictOf(r) : undefined,
            failed = v && !v.pass ? v : undefined
          if (!why) throw new Error(`${r.key} is not parked: queue it again`)
          if (!live(r)) throw new Error(`${r.key}'s builder chat is gone: queue it again`)
          if (r.workspace && !(await sessions.workspaceRevive(r.workspace)))
            throw new Error(`${r.key}'s workspace is gone: queue it again`)
          // the await let a To PR, a move or the chat's removal in: judged again on the row as it is now
          if (toPr.has(k)) throw new Error(`${r.key} is going to PR`)
          const now = must(r.project, r.key),
            s = live(now)
          if (now.state !== 'waiting-human') throw new Error(`${r.key} moved meanwhile`)
          if (!s) throw new Error(`${r.key}'s builder chat is gone: queue it again`)
          if (busy(now)) throw new Error(`${r.key}'s builder chat is mid-turn: answer the chat's approval first`)
          move(
            now,
            'working',
            because('by', { by: 'the human' }),
            { stall: 0, turns: 0, cost_usd: 0 },
            { by: 'the human' },
          )
          const text = failed
            ? reworkText(
                now,
                failed.criteria.filter((x) => !x.pass),
                failed.notes,
                p.note,
              )
            : `duckdock factory: the human sends this task back to you. It stopped on: ${whyText(why)}.${why.code === 'checkFailed' ? ` Run the project's check to see its output: ${config(now.project)?.check?.join(', ')}.` : ''}${p.note?.trim() ? `\n\nThe human's note: ${p.note.trim()}` : ''}\n\n${isDoc(now) ? 'Hand in your document with the factory_result tool' : 'Commit your work on this branch, leave the tree clean'}, then stop.`
          // not delivered: parked again as it was, so the human can rework again
          await send(now, s.id, text, 'rework').catch((e) => {
            if (must(r.project, r.key).state === 'working') park(now, why)
            throw e
          })
          return view(must(r.project, r.key))
        }
        move(
          r,
          p.to,
          because('by', { by: 'the human' }),
          p.to === 'queued'
            ? {
                attempts: 0,
                turns: 0,
                cost_usd: 0,
                stall: 0,
                wait_until: null,
                waits: 0,
                asks: 0,
                ...(!chat(r) && { session: null }),
                chain: chainMark(r),
              }
            : {},
          { by: 'the human' },
        )
        if (p.to === 'queued') setTimeout(tick)
        return view(r)
      },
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
      // A planner's plan: only its planning item's, within a turn the line sent it; the latest before its turn's end goes
      // to the builder. The text is untrusted: stored redacted, framed as another agent's in the builder's prompt.
      plan(p: Params<'factory.plan'>): Result<'factory.plan'> {
        const id = sessions.caller(p.token),
          r = byPlanner(id, true)
        if (!r) throw new Error('factory_plan: this chat plans no item now')
        if (r.review_turns >= r.review_sent) throw new Error('factory_plan: no plan turn is under way')
        const secrets = sessions.secrets(id),
          tasks = p.subtasks?.map((t) => ({
            title: settings.redact(t.title, secrets),
            ...(t.body !== undefined && { body: settings.redact(t.body, secrets) }),
          })),
          why = tasks && mods().subtasksWhy(r, tasks)
        if (why) throw new Error(`factory_plan: ${why}`)
        set(r, { plan: settings.redact(p.plan, secrets), subtasks: tasks ? JSON.stringify(tasks) : null })
        return {}
      },
      async providerResume(p: Params<'factory.providerResume'>) {
        if (!store.providerOut(p.key)) throw new Error(`no provider ${p.key.slice(0, 100)} out`)
        await mods().clearOut(p.key, 'the human')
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
      // Parked first: the interrupted turns' ends find no working item to judge.
      async stopItem(p: Params<'factory.stop'>): Promise<FactoryItem> {
        const r = must(p.project, p.key.toUpperCase())
        if (!RUNNING.includes(r.state))
          throw new Error(`${r.key} is ${r.state}; only a planning, working, claimed or reviewing item is stopped`)
        if (r.race) return (lose(r, because('raceOff', { text: 'stopped by the human' })), view(must(r.project, r.key)))
        const chats = midChats(r)
        move(r, 'waiting-human', because('stopped', {}), { wait_until: null }, { by: 'the human' })
        for (const s of chats) await sessions.interrupt({ session: s.id })
        return view(must(r.project, r.key))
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
    lose,
    reviewerOf,
    plannerOf,
    dropDir,
    again,
    roundOf,
    riskOf,
    touched,
    viewsAt,
    gateViews,
    judgeNow,
  }
}
