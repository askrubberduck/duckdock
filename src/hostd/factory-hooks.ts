import {
  baseOf,
  FACTORY_CLASS,
  hasPr,
  isEnd,
  isOffLine,
  isStep,
  nameOf,
  placeOf,
  type EndId,
  type FactoryHook,
  type FactoryWhy,
  type Place,
  type ProjectId,
  type StepId,
} from '../protocol.ts'
import { whyOf, type ItemRow, type RunRow } from './factory-store.ts'
import type { Deps } from './factory.ts'
import { GIT_SHA } from './git.ts'
import { limits } from './limits.ts'
import { runNamed } from './scripts.ts'

// An item as an event found it, or an earlier run of its key, with the item's class.
type At = Pick<ItemRow, 'project' | 'key' | 'run' | 'class' | 'reason' | 'pr_base'>
  & Partial<Pick<ItemRow, 'race' | 'sha' | 'base'>>
// The landed SHA: the reason of merged work, till its end.
const landedOf = (r: Pick<ItemRow, 'reason'>) => (GIT_SHA.test(r.reason ?? '') ? r.reason : null)

const AT_ONCE = 2 // a project's hooks at one time
const WAITING = 50 // and those that wait for a place: more are left out

// A move's events, as [[factory.hooks]] names them.
const eventsOf = (from: Place | null, to: Place): string[] => [
  ...(to === 'hold' ? ['held'] : []),
  ...(to === 'queued' ? ['queued'] : []),
  ...(from === 'queued' && isStep(to) && !isOffLine(to) ? ['started'] : []),
  ...(hasPr(to) && !(from && hasPr(from)) ? ['pr'] : []),
  ...(baseOf(to) === 'window' && !(from && baseOf(from) === 'window') ? ['merged'] : []),
  ...(isStep(to) ? [`step:${nameOf(to)}`] : []),
  ...(isEnd(to) ? ['ended', `ended:${to}`] : []),
]

// A project's commands on the events of its line ([[factory.hooks]]): in the project's own directory, after the write,
// never in the item's lock. One writes nothing of the item but a log row when it fails or finds no place.
export function createHooks(cx: Deps) {
  const { db, effectiveOr, get, halted, lineOf, log, on, settings } = cx
  const lanes = new Map<ProjectId, { busy: number; queue: (() => Promise<void>)[] }>()
  const pump = (project: ProjectId) => {
    const lane = lanes.get(project)!
    while (lane.busy < AT_ONCE && lane.queue.length) {
      lane.busy++
      void lane.queue.shift()!().finally(() => {
        lane.busy--
        pump(project)
      })
    }
    if (!lane.busy) lanes.delete(project)
  }
  const fire = (r: At, events: string[], step: StepId | null, at: Place, why = '', landed = landedOf(r)) => {
    // a line with an error runs none: half of what the human wrote is not what they wrote
    if (cx.down || r.race || halted(r.project) || lineOf(r.project).error) return
    for (const h of effectiveOr(r.project, (s) => s.factory?.hooks, undefined) ?? []) {
      const event = h.on.find((x) => events.includes(x))
      if (!event) continue
      const note = (how: string) => {
        if (!cx.down) log(r, at, at, `hook on ${event}: ${how}`)
      }
      const lane = lanes.get(r.project) ?? { busy: 0, queue: [] }
      lanes.set(r.project, lane)
      if (lane.queue.length >= WAITING) {
        note(`left out, ${WAITING} others wait`)
        continue
      }
      lane.queue.push(() =>
        run(r, h, {
          DUCKDOCK_EVENT: event,
          DUCKDOCK_KEY: r.key,
          DUCKDOCK_STEP: step ? nameOf(step) : '',
          DUCKDOCK_SHA: landed ?? r.sha ?? '',
          DUCKDOCK_BASE: (landed ? r.pr_base : r.base) ?? '',
          DUCKDOCK_CLASS: r.class ?? FACTORY_CLASS,
          DUCKDOCK_WHY: why, // its code alone: a why's text may be an agent's
          DUCKDOCK_RUN_ID: crypto.randomUUID(),
        }).catch((e) => note(settings.redact(String((e as Error)?.message ?? e)))),
      )
      pump(r.project)
    }
  }
  const run = async (r: At, h: FactoryHook, env: Record<string, string>) => {
    const dir = db.project(r.project)?.path
    if (cx.down || halted(r.project) || !dir || settings.isMoved(r.project)) return
    const ms = limits.factoryHookMs
    const { failed } = await runNamed(settings, r.project, h.run, dir, ms, false, ms, env)
    if (failed) throw new Error(`${failed.name}: ${failed.how}`)
  }
  // The row is the event's own: the item may have moved on, or be another run, once its hook runs.
  const moved = (r: ItemRow, from: Place | null, to: Place, landed?: string | null) => {
    const at = { ...r },
      why = whyOf(to === 'hold' ? (r.hold_why ?? r.why) : r.why)
    setTimeout(() => fire(at, eventsOf(from, to), isStep(to) ? to : at.step, to, why?.code, landed ?? landedOf(at)))
  }
  on('move', (r, was, to) => moved(r, placeOf(was), to, landedOf(was))) // an end's reason takes the SHA's place
  on('log', (r, from, to) => {
    const at = from === null && get(r.project, r.key) // put on the line as queued: no move of the machine's
    if (at) moved(at, from, to)
  })
  on('outcome', (r, step, outcome) => fire(r, [`step:${nameOf(step)}:${outcome}`], step, step))
  return {
    // An earlier run of a key ended, its item another run by now.
    runEnded(r: ItemRow | RunRow, to: EndId, why: FactoryWhy | null) {
      const at = { ...r, class: get(r.project, r.key)?.class ?? null }
      setTimeout(() => fire(at, eventsOf(placeOf(r), to), null, to, why?.code))
    },
  }
}
