import { AGENT_TRAITS } from '../agents.ts'
import {
  AGENTS,
  because,
  settled,
  FACTORY_CLASS,
  plannerPick,
  PLANNER_ROLE,
  type Params,
  type Result,
  type SessionId,
} from '../protocol.ts'
import { reviewNext, type FactoryConfig } from './factory-policy.ts'
import { createPrompt, REMIND_PLAN } from './factory-prompt.ts'
import { subtasksOf, type ItemRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'

// The planning stage of a deep item: its planner chat (plannerPick), the plan's turns, factory_plan, and the plan in:
// to working, or split by its subtasks (splitPlan).
export function createPlan(cx: Deps, mods: () => Ctx) {
  const { db, log, transition, must, ownedChat, hold, send, sessions, patch, settings, apply, store } = cx
  const { planBrief } = createPrompt(cx, mods)
  // A deep item's planner chat (plan), only while it is the one the line started: a read-only chat, as a role's.
  const plannerOf = (r: ItemRow) => ownedChat(r.planner, r.workspace, (o) => o.role === PLANNER_ROLE)
  // planning: only while it plans.
  const byPlanner = (id: string, planning = false) =>
    store.ofPlanner(id).find((r) => (!planning || r.state === 'planning') && plannerOf(r)) ?? null
  // The planner of a queued or planning item (plannerPick): its class's, its builder the author.
  const planPick = async (r: ItemRow, c: FactoryConfig) =>
    plannerPick(c, r.class ?? FACTORY_CLASS, {
      bounds: settings.spawnOf(r.project),
      on: (a) => settings.agentOn(a),
      out: await mods().outsOf(
        c,
        r.project,
        AGENTS.filter((a) => AGENT_TRAITS[a].roles),
      ),
      author: mods().builderAgentOf(r, c) ?? { agent: 'claude' },
    })
  // Its plan in, or none to come: to working, its builder starts in its worktree (tick's start).
  const toBuild = (r: ItemRow, note: string | null) => {
    if (note) log(r, r.state, r.state, note)
    transition(r, 'working', null, { review_sent: 0, review_turns: 0 })
    setTimeout(mods().tick)
  }
  // Its plan in: split by its subtasks (dropped, its settled planner archived), else (none, or refused) to working.
  const planned = (r: ItemRow) => {
    const tasks = subtasksOf(r.subtasks),
      not = tasks && mods().splitPlan(r, tasks)
    if (!tasks || not) return toBuild(r, not ? `no split: ${not}` : null)
    if (r.planner) void sessions.archive({ session: r.planner }).catch(() => {})
    setTimeout(mods().tick)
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
      if (!apply(r, 'planning')) return
      patch(r, { workspace: null, planner: null })
      return void setTimeout(mods().tick)
    }
    if (!apply(r, 'planning')) return
    if (!s || (s.status === 'error' && !r.wait_until)) {
      const p = await planPick(r, c)
      if (!apply(r, 'planning')) return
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
      patch(r, { planner: s.id })
      if (!apply(r, 'planning')) return
    }
    const n = reviewNext(r, false, () => !!db.lastEvent(s.id, 'user'))
    if ('cut' in n) patch(r, { review_turns: r.review_sent })
    if (n.to !== 'send') return hold(r, because('noPlan', {}))
    patch(r, { review_sent: r.review_sent + 1, wait_until: null })
    await send(r, s.id, n.text === 'remind' ? REMIND_PLAN : planBrief(r), n.text === 'remind' ? 'remind' : 'task')
  }
  // A planner chat removed: its items let go of it; a planning one builds on its plan, else without one.
  const plannerGone = (id: SessionId) => {
    for (const r of store.ofPlanner(id)) {
      patch(r, { planner: null })
      if (r.state === 'planning')
        void mods().serial(r, async () => {
          const now = must(r.project, r.key)
          if (now.state === 'planning')
            now.plan ? planned(now) : toBuild(now, 'planner chat removed: built without a plan')
        })
    }
  }
  return {
    api: {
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
        patch(r, { plan: settings.redact(p.plan, secrets), subtasks: tasks ? JSON.stringify(tasks) : null })
        return {}
      },
    },
    plannerOf,
    byPlanner,
    planPick,
    plan,
    plannerGone,
  }
}
