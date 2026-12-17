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
import type { FactoryConfig } from './factory-policy.ts'
import { createPrompt, REMIND_PLAN } from './factory-prompt.ts'
import { planOf } from './factory-steps.ts'
import { subtasksOf, type ItemRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'

// The planning stage of a deep item: its planner chat (plannerPick), the plan's turns, factory_plan, and the plan in:
// to working, or split by its subtasks (splitPlan).
export function createPlan(cx: Deps, mods: () => Ctx) {
  const { bindings, log, transition, must, hold, sessions, patch, settings, apply } = cx
  const { planBrief } = createPrompt(cx, mods)
  // A deep item's planner chat (plan), only while it is the one the line started: a read-only chat, as a role's.
  const plannerOf = (r: ItemRow) => bindings.chatOf(r, 'planner')
  // planning: only while it plans.
  const byPlanner = (id: SessionId, planning = false) => {
    const at = bindings.bindingOf(id)
    return at?.b.role === 'planner' && at.r && (!planning || at.r.state === 'planning') ? at.r : null
  }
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
      author: mods().author(r, 'picked', c) ?? { agent: 'claude' },
    })
  // Its plan in, or none to come: to working, its builder starts in its worktree (tick's start).
  const toBuild = (r: ItemRow, note: string | null) => {
    if (note) log(r, r.state, r.state, note)
    if (transition(r, 'working', null)) setTimeout(mods().tick)
  }
  // Its plan in: split by its subtasks (dropped, its settled planner archived), else (none, or refused) to working.
  const planned = (r: ItemRow) => {
    const tasks = subtasksOf(r.subtasks),
      not = tasks && mods().splitPlan(r, tasks)
    if (!tasks || not) return toBuild(r, not ? `no split: ${not}` : null)
    const s = bindings.of(r, 'planner')?.session
    if (s) void sessions.archive({ session: s }).catch(() => {})
    setTimeout(mods().tick)
  }
  // A planning item's next (step): a new planner chat, read-only in plan mode, for none or a failed one; then the brief,
  // a reminder, two turns without a plan the human's, as a reviewer's (bindings.ask, its binding's counts). Its plan in, at its turn's end: to working. No planner left (plannerPick): built without a plan.
  // A failure once it left planning (stopped, its planner removed) is not its: that move holds it.
  const plan = (r: ItemRow, c: FactoryConfig) =>
    planStep(r, c).catch((e: unknown) => {
      if (must(r.project, r.key).state === 'planning') throw e
    })
  async function planStep(r: ItemRow, c: FactoryConfig) {
    let s = plannerOf(r)
    // read: its planner chat and its plan; decide: planOf (a turn under way comes back here at its end: its latest
    // plan wins); apply it.
    const act = planOf(
      {
        chat: s && { settled: settled(s.status), error: s.status === 'error', limited: !!sessions.limitOf(s.id) },
        plan: !!r.plan,
        waitUntil: r.wait_until,
      },
      Date.now(),
    )
    if (act === 'wait') return
    if (act === 'planned') return planned(r)
    // Its worktree's dir deleted by hand: put back on its branch, else start makes a fresh one (planning, no workspace).
    if (!(await sessions.workspaceRevive(r.workspace!))) {
      if (!apply(r)) return
      patch(r, { workspace: null })
      bindings.unbind(r, 'planner')
      return void setTimeout(mods().tick)
    }
    if (!apply(r)) return
    if (act === 'chat') {
      const p = await planPick(r, c)
      if (!apply(r)) return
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
      bindings.bind(r, 'planner', 0, s.id)
      if (!apply(r)) return
    }
    await bindings.ask(bindings.side(r, 'planner'), s!, {
      answered: false,
      brief: () => planBrief(r),
      remind: REMIND_PLAN,
      note: 'task',
      hold: () => hold(r, because('noPlan', {})),
      sending: () => patch(r, { wait_until: null }),
    })
  }
  // Its planner chat removed (its binding let go of it already): a planning one builds on its plan, else without one.
  const plannerGone = (r: ItemRow) => {
    if (r.state === 'planning')
      void mods().serial(r, async () => {
        const now = must(r.project, r.key)
        if (now.state === 'planning')
          now.plan ? planned(now) : toBuild(now, 'planner chat removed: built without a plan')
      })
  }
  return {
    api: {
      // A planner's plan: only its planning item's, within a turn the line sent it; the latest before its turn's end goes
      // to the builder. The text is untrusted: stored redacted, framed as another agent's in the builder's prompt.
      plan(p: Params<'factory.plan'>): Result<'factory.plan'> {
        const id = sessions.caller(p.token),
          r = byPlanner(id, true)
        if (!r) throw new Error('factory_plan: this chat plans no item now')
        const b = bindings.of(r, 'planner')
        if (!b || b.turns >= b.sent) throw new Error('factory_plan: no plan turn is under way')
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
