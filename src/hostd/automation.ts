// This host's automations: its own clock starts the scheduled ones from the last list it was sent, so it needs no
// client and no hub. A run is a row of the journal first (queued), then its check and its action.
import { randomUUID } from 'node:crypto'

import {
  actsAs,
  type Automation,
  type AutomationEvent,
  type AutomationHere,
  type AutomationPlace,
  type AutomationRun,
  botOf,
  byHuman,
  type DuckEvent,
  HostError,
  type Params,
  type Result,
  RUN_QUEUE,
  RUN_SLOTS,
  samePlace,
  settled,
  type Schedule,
  type Session,
} from '../protocol.ts'
import { type ActionDeps, boxOf, createActions, Skip } from './automation-actions.ts'
import { createRunChats } from './automation-chats.ts'
import { createForge, forgeOf } from './automation-forge.ts'
import { lastDue, nextDue, nextTimes, standsStill } from './automation-policy.ts'
import { createAutomationStore, type RunPatch } from './automation-store.ts'
import { createWatch, type WatchDeps } from './automation-watch.ts'
import type { Woken } from './bot-chats.ts'
import { errorHead } from './redact.ts'
import type { Broadcast } from './settings.ts'

export function createAutomations(
  o: ActionDeps
    & WatchDeps & {
      broadcast: Broadcast
      woken: () => Woken[] // what the bots' own times and events start now
      held: boolean // host.shutdown's hold: what waited to start does not, and no missed time comes
    },
) {
  const { db, settings, sessions, broadcast } = o
  const store = createAutomationStore(db.raw)
  let down = false // hostd winds down: its database closes, and the next start reads what was under way
  const stopped = () => down
  const changed = () => broadcast('automations', {})

  store.cut(Date.now())
  if (o.held) {
    store.passAll(Date.now())
    store.unlook()
    for (const r of store.active())
      if (!r.session) store.set(r.id, { state: 'skipped', skip: 'hold', ended: Date.now() })
  }
  // A bot's stay beside the library's in the store, for their since. The library neither sends nor removes one.
  const every = (): Woken[] => store.all().map((k) => k.spec),
    specs = () => every().filter((a) => !a.bot),
    specOf = (id: Automation['id']) => every().find((a) => a.id === id)
  function wake() {
    const was = new Map(store.all().flatMap((k) => ((k.spec as Woken).bot ? [[k.spec.id, k]] : [])))
    for (const spec of settings.botsOn() ? o.woken() : []) {
      const k = was.get(spec.id)
      was.delete(spec.id)
      if (JSON.stringify(k?.spec) === JSON.stringify(spec)) continue
      // one that rested begins from now: no time or event of its rest comes later
      const same = k?.spec.on === spec.on && JSON.stringify(k.spec.sources) === JSON.stringify(spec.sources)
      store.put({ spec, since: k && same ? k.since : Date.now() })
      if (!same) store.unlook(spec.id)
    }
    for (const id of was.keys()) store.remove(id)
  }
  // later: what tells of the event goes out first, and may be in a transaction
  const fired = (a: Automation, e: AutomationEvent, places: AutomationPlace[]) =>
    queueMicrotask(() => {
      if (down) return
      fire(a, e, places)
      changed()
      pump()
    })
  const forge = createForge({ db, settings, sessions, store, stopped, changed, fire: fired }),
    act = createActions({ ...o, store, forge, stopped }),
    chats = createRunChats({
      db,
      sessions,
      store,
      stopped,
      async answer(r, text) {
        const x = specOf(r.automation)?.action
        if (x?.kind === 'chat' && x.reply) await forge.answer(r, text)
      },
      ended: () => (changed(), pump()),
    })

  // The bots, or the automations, are off: it waits, and no time that passes comes later.
  const asleep = (a: Woken) => (!a.bot && !settings.automationsOn()) || (!!(a.bot ?? actsAs(a)) && !settings.botsOn())
  const schedules = (a: Automation) => a.sources.filter((s) => s.kind === 'schedule')
  const times = (a: Automation, f: (s: Schedule) => number | null) => schedules(a).flatMap((s) => f(s) ?? [])

  // e's runs of a, one a place. A schedule's next time comes again, so one that finds the last at work is let go; what
  // happened comes once, so it waits its turn.
  const most = { schedule: 1, duckdock: RUN_QUEUE, forge: RUN_QUEUE, manual: Infinity, bot: Infinity }
  function fire(a: Woken, e: AutomationEvent, places = a.places) {
    if (asleep(a)) return
    const active = store.active().filter((r) => r.automation === a.id && r.source === e.source),
      now = Date.now()
    for (const place of places) {
      if (!byHuman(e.source) && standsStill(store.ran(a.id, place))) continue
      const overlap = active.filter((r) => samePlace(r.place, place)).length >= most[e.source]
      store.add(a.id, e, place, overlap ? { state: 'skipped', skip: 'overlap', ended: now } : { state: 'queued' })
    }
  }

  // The runs at work: those that start, a command, and the chats whose agent works.
  const busy = () => store.active().filter((r) => r.state !== 'queued' && !r.session).length + chats.working()
  // More commits of a PR wait for the chat that has it: its worktree moves to them between its turns.
  function waits(r: AutomationRun, active: AutomationRun[]) {
    const a = r.item && specOf(r.automation)
    if (!a || forgeOf(a)?.event !== 'pr-pushed') return false
    if (
      active.some(
        (x) => x.id < r.id && x.automation === r.automation && samePlace(x.place, r.place) && x.item?.id === r.item!.id,
      )
    )
      return true
    const was = store.before(r),
      s = was && db.get(was.session)
    return !!s && !s.archivedAt && !settled(s.status)
  }
  function pump() {
    if (down) return
    const queued = store.active().filter((r) => r.state === 'queued')
    if (!queued.length) return
    const rests = (a?: Woken) => (a?.bot ? !a.on : !settings.automationsOn()),
      off = queued.filter((r) => rests(specOf(r.automation)))
    if (off.length) {
      for (const r of off) store.set(r.id, { state: 'skipped', skip: 'off', ended: Date.now() })
      changed()
    }
    // read again each time: a run that ends at once has pumped the next one already
    while (busy() < RUN_SLOTS) {
      const active = store.active(),
        r = active.find((x) => x.state === 'queued' && !waits(x, active))
      if (!r) return
      store.set(r.id, { state: 'starting', started: Date.now() }) // here: a write that fails ends the loop
      void start(r)
    }
  }

  async function start(r: AutomationRun) {
    changed()
    let end: RunPatch | null = null
    try {
      const a = specOf(r.automation)
      if (!a) throw new Skip('gone')
      if (!a.on && r.source !== 'manual') throw new Skip('off')
      const did = await act(a, r)
      if (did && 'chat' in did) chats.follow(r, did.chat)
      else end = did
    } catch (e) {
      end =
        e instanceof Skip
          ? { state: 'skipped', skip: e.why }
          : { state: 'error', note: errorHead(e, (x) => settings.redact(x)) }
    }
    if (down) return
    if (end) store.set(r.id, { ...end, ended: Date.now() })
    changed()
    pump()
  }

  const hears = (e: DuckEvent) => (a: Automation) =>
    a.on && a.sources.some((s) => s.kind === 'duckdock' && s.event === e)
  const watch = createWatch({
    ...o,
    store,
    listeners: (e) => (down ? [] : every().filter((a) => !asleep(a) && hears(e)(a))),
    fire: fired,
  })

  return {
    tick() {
      const now = Date.now()
      watch.tick() // while they are off too: what happens then starts none later
      wake()
      for (const { spec: a, since } of store.all()) {
        if (asleep(a)) {
          if (since < now - 60_000) store.passed(a.id, now) // not each tick: it is a write
          store.unlook(a.id)
          continue
        }
        const due = Math.max(...(a.on ? times(a, (s) => lastDue(s, since, now)) : []))
        if (due === -Infinity) continue
        store.transaction(() => {
          store.passed(a.id, now)
          fire(a, { source: 'schedule', key: `schedule:${due}`, at: due })
        })
        changed()
      }
      forge.tick()
      chats.look()
      pump()
    },
    onSession: (s: Session) => (watch.onSession(s), chats.onSession(s)),
    onRemoved: watch.onRemoved,
    onScriptExit: watch.onScriptExit,
    // ponytail: a command under way goes on without hostd, as a factory check does (one in a sandbox stops); its run
    // reads unknown after.
    stop: () => void (down = true),
    has: (id: Automation['id']) => !!specOf(id),
    remembers: (id: Automation['id']) => !!specOf(id)?.memory,
    // Off or on: the human's word for the host holds as long as the automation is here.
    boxHosts: () => specs().flatMap((a) => boxOf(a.action, o.machine()).host ?? []),
    // The host left duckdock, or its database came from another machine's archive.
    forget() {
      for (const { id } of specs()) store.remove(id)
    },
    handlers: {
      // A new schedule, or one turned on again, starts from now: no time before it was missed.
      'automation.sync': ({ automations }: Params<'automation.sync'>) => {
        const was = new Map(store.all().flatMap((k) => ((k.spec as Woken).bot ? [] : [[k.spec.id, k]]))),
          now = Date.now()
        if (JSON.stringify(automations) === JSON.stringify([...was.values()].map((k) => k.spec))) return {}
        store.transaction(() => {
          for (const spec of automations) {
            const k = was.get(spec.id)
            was.delete(spec.id)
            const same = !!k?.spec.on && spec.on && JSON.stringify(k.spec.sources) === JSON.stringify(spec.sources)
            store.put({ spec, since: k && same ? k.since : now })
            sessions.boxPicked(boxOf(spec.action, o.machine()))
            if (!same) store.unlook(spec.id)
          }
          for (const id of was.keys()) store.remove(id)
        })
        changed()
        return {}
      },
      'automation.next': (p: Params<'automation.next'>): Result<'automation.next'> => ({
        times: nextTimes(p, Date.now(), 3),
      }),
      'automation.runs': (p: Params<'automation.runs'>): Result<'automation.runs'> => {
        const now = Date.now(),
          bots = new Set(every().flatMap((a) => (a.bot ? [a.id] : [])))
        return {
          automations: specs()
            .filter((a) => !botOf(a) && (p.id === undefined || a.id === p.id))
            .map((a): AutomationHere => {
              const next = Math.min(...(a.on && !asleep(a) ? times(a, (s) => nextDue(s, now)) : []))
              const looks = forgeOf(a) ? a.places.map((x) => store.looked(a.id, x)) : [],
                looked = Math.min(...looks.map((x) => x?.at ?? Infinity)),
                blind = looks.find((x) => x?.error)?.error
              return {
                id: a.id,
                ...(next < Infinity && { next }),
                stopped: a.places.filter((x) => standsStill(store.ran(a.id, x))),
                ...(looked < Infinity && { looked }),
                ...(blind && { blind }),
              }
            }),
          runs: store.journal(p.id, p.limit).filter((r) => r.source !== 'bot' && !bots.has(r.automation)),
        }
      },
      'automation.items': forge.items,
      'automation.run': ({ id, rid = randomUUID(), item }: Params<'automation.run'>) => {
        const a = specs().find((x) => x.id === id)
        if (!a) throw new HostError('absent', `no automation ${id} on this host`)
        // before 0.16.0: its app still has the button; bot-move.ts made a bot of it
        if (botOf(a)) throw new HostError('refused', `${a.name} is a bot now: write to it in its messenger`)
        if (!settings.automationsOn())
          throw new HostError('refused', 'automations are off: turn them on in Settings, Automations')
        if (asleep(a)) throw new HostError('refused', 'the bots are off: turn them on in Labs')
        const now = Date.now()
        const event = { source: 'manual', key: `manual:${rid}`, at: now } as const,
          source = forgeOf(a)
        const go = () => {
          changed()
          queueMicrotask(pump) // after once.ts's transaction
          return {}
        }
        if (!source) return (fire(a, event), go())
        return forge.picked(a, source, item).then((all) => {
          if (!all.length) throw new HostError('absent', 'nothing matches this automation now')
          for (const x of all) fire(a, { ...event, ...x.event }, [x.place])
          return go()
        })
      },
    },
  }
}
