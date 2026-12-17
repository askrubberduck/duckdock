import {
  because,
  FACTORY_CLASS,
  OFF_LINE,
  RUNNING,
  builderModels,
  configText,
  spawnPick,
  type AgentConfig,
  type AgentKind,
  type FactoryWhy,
} from '../protocol.ts'
import { isDoc, limitsOf, raceOf, seatsOf, type FactoryConfig } from './factory-policy.ts'
import type { ItemRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'

// The race (raceOf): an item's twin put on at its first start, the first of the two to pass review wins and hands its
// build on, the loser or a twin whose race is over dropped.
export function createRace(cx: Deps, mods: () => Ctx) {
  const { db, get, log, transition, must, raw, sessions, patch, settings, store } = cx
  // A race (raceOf) at its item's first start: its twin, put on and started at once, its builder the rival. The twin
  // takes a wip place of its own: none free (the project's or the host's), no race. The week cap counts its dollars
  // (its put-on row, 'race of'), and each open twin's class limit left as spent already.
  const race = (r: ItemRow, c: FactoryConfig, b: AgentConfig, out: ReadonlySet<AgentKind>) => {
    const bounds = settings.spawnOf(r.project),
      cls = r.class ?? FACTORY_CLASS,
      key = `${r.key}-RACE${r.run}`,
      twins = store.toTick().filter((x) => x.project === r.project && x.race)
    const rival = raceOf({
      key: r.key,
      cls,
      doc: isDoc(r),
      seats: seatsOf(r, c, false),
      first: b.agent,
      row: builderModels(c, cls),
      fit: (e) => (!settings.agentOn(e.agent) || out.has(e.agent) ? null : spawnPick(bounds, e)),
      week: {
        cap: c.weekUsd,
        spent: () =>
          mods().weekSpent(r.project) + twins.reduce((t, x) => t + Math.max(0, limitsOf(x, c).maxUsd - x.spent), 0),
        usd: limitsOf(r, c).maxUsd,
      },
    })
    if (!rival || get(r.project, key)) return
    const n = mods().held(),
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
      transition(t, 'working', null)
      log(r, r.state, r.state, `race: ${configText(b)} against ${configText(rival)} in ${key}`)
    })()
    void mods().start(must(r.project, key))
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
  const buildOf = (x: ItemRow): Pick<ItemRow, (typeof BUILD)[number]> =>
    Object.fromEntries(BUILD.map((k) => [k, x[k]])) as Pick<ItemRow, (typeof BUILD)[number]>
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
    const chats = mods().midChats(r),
      s = r.session
    if (!transition(r, 'dropped', why)) return // moved meanwhile: its chats stay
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
      if (o.state === 'working') transition(o, 'claimed', null)
      patch(o, mine)
      patch(r, its)
      store.swapRun(o, r.key)
      log(o, o.state, o.state, `race won by ${builtText(o)} in ${r.key}: its build goes on here`)
      lose(r, because('raceLost', { to: builtText(o) }))
    })()
    return o
  }
  // The tick's look at a twin: its race over, it drops (in its own serial run) and the tick passes it by (true).
  const raceTick = (r: ItemRow) => {
    if (!raceGone(r)) return false
    void mods().serial(r, async () => {
      const t = get(r.project, r.key),
        gone = t && !OFF_LINE.includes(t.state) && raceGone(t)
      if (gone) lose(t, because('raceOff', { text: gone }))
    })
    return true
  }
  return { race, raced, raceTick, lose }
}
