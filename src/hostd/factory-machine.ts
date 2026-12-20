import type { SQLQueryBindings } from 'bun:sqlite'

import {
  because,
  canMove,
  isOwn,
  isStep,
  nameOf,
  standsFast,
  nextOf,
  reaches,
  type StepId,
  whyText,
  type Place,
  type FactoryLogWhy,
  type FactoryWhy,
  type ProjectId,
  placeOf,
  isEnd,
  standingAt,
  walksTo,
} from '../protocol.ts'
import { lineFacts, overOf, retryLeft } from './factory-policy-rules.ts'
import { askingOf, said, wentOf, type By, type ItemPatch, type ItemRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'

type Run = Pick<ItemRow, 'project' | 'key' | 'run'>
// A patch whose columns the type names: a Record (an index signature) could carry state or ver past ItemPatch.
type Named<F> = string extends keyof F ? never : F
// What acts after the machine's writes, registered by the module that owns the act (on).
type Listeners = {
  // a logged move (from is not to) of an item or a run, after this call's writes; not once hostd stops
  log: (r: Run, from: Place | null, to: Place) => void
  // an outcome of a step of the item's, r as it was with it; not once hostd stops
  outcome: (r: ItemRow, step: StepId, outcome: string) => void
  // any write of the item's columns, a transition's too
  patch: (r: ItemRow, f: Record<string, SQLQueryBindings>) => void
  // an item's end, before its row is written: its run as it ended
  ending: (r: ItemRow, to: Place, reason: string | null) => void
  // a transition, its row written; from: the row as stored before it
  move: (r: ItemRow, from: ItemRow, to: Place, reason: string | null) => void
}

// The item's state machine: the only writer of its state and its ver (moveItem, which only createMachine gets).
// transition takes a fixed move (canMove) or one that an outcome of the item's step makes (nextOf), and adds one to ver.
// leads is where an outcome goes, on the facts as they are now; advance goes there and counts the attempt it spends.
// patch writes any other column; hold gives the item to the human; apply is the compare-and-set before an act that
// follows an await. A decision made on a row of another ver is dropped, by apply and by transition: the next step
// decides again on the row as stored (the human's engine v2 design, 2026-12-17, I3); judge commits a chat's judged mark
// with its act (I4). The acts on a write (the lessons index of an end, the chat rows, the board wakes, the ticket's
// status) are listeners, not calls of the machine.
export type Machine = {
  on<K extends keyof Listeners>(k: K, f: Listeners[K]): void
  log(r: Run, from: Place | null, to: Place, why: FactoryLogWhy, w?: By): void
  logHere(r: Run & Parameters<typeof placeOf>[0], why: FactoryLogWhy, w?: By): void // no move: a note where r stands
  // A step's outcome to the listeners: advance tells a built-in step's itself; who takes an outcome another way calls it.
  outcomeOf(r: ItemRow, step: StepId, outcome: string): void
  patch<F extends ItemPatch>(r: ItemRow, f: Named<F>): void
  transition<F extends ItemPatch>(r: ItemRow, to: Place, why: FactoryWhy | null, f?: Named<F>, w?: By): boolean
  leads(r: ItemRow, outcome: string, step?: StepId): Place
  walks(r: ItemRow, step: StepId): boolean // its line has the step, on the facts as they are now
  advance<F extends ItemPatch>(r: ItemRow, outcome: string, why: FactoryWhy | null, f?: Named<F>, w?: By): boolean
  hold(r: ItemRow, why: FactoryWhy): undefined
  apply(r: ItemRow): boolean
  judge(r: ItemRow, seq: number, act: () => boolean): boolean
}
// moveItem: the store's write of a row's state and ver (factory-store.ts), kept out of Deps.
export function createMachine(
  cx: Pick<Deps, 'store' | 'settings' | 'raw' | 'stepsIn'> & {
    moveItem: (r: Run, f: Record<string, SQLQueryBindings>) => void
  },
  mods: () => Ctx,
): Machine {
  const { store, settings, raw, moveItem, stepsIn } = cx,
    { must } = store
  const ls: { [K in keyof Listeners]: Listeners[K][] } = { log: [], outcome: [], patch: [], ending: [], move: [] }
  const on = <K extends keyof Listeners>(k: K, f: Listeners[K]) => void ls[k].push(f)
  const log = (r: Run, from: Place | null, to: Place, why: FactoryLogWhy, w?: By) => {
    store.log(r, from, to, why, w)
    if (from !== to)
      setTimeout(() => {
        if (mods().down) return // stopped since: its database is closed
        for (const f of ls.log) f(r, from, to)
      })
  }
  const logHere: Machine['logHere'] = (r, why, w) => log(r, placeOf(r), placeOf(r), why, w)
  const outcomeOf = (r: ItemRow, step: StepId, outcome: string) => {
    const at = { ...r }
    setTimeout(() => {
      if (!mods().down) for (const f of ls.outcome) f(at, step, outcome)
    })
  }
  const write = (
    r: ItemRow,
    f: Record<string, SQLQueryBindings>,
    put: (f: Record<string, SQLQueryBindings>) => void,
  ) => {
    put(f)
    Object.assign(r, f)
    for (const l of ls.patch) l(r, f)
  }
  const patch = <F extends ItemPatch>(r: ItemRow, f: Named<F>) =>
    void (Object.keys(f).length && write(r, f, (f) => store.setItem(r, f)))
  const factsOf = (r: ItemRow) => ({ ...lineFacts(r, mods().config(r.project)), retryLeft: retryLeft(r) })
  const goalOf = (r: ItemRow, outcome: string, step = r.step!) => nextOf(stepsIn(r), step, outcome, factsOf(r))
  const transition = <F extends ItemPatch>(r: ItemRow, to: Place, why: FactoryWhy | null, f?: Named<F>, w?: By) => {
    const now = must(r.project, r.key)
    if (now.ver !== r.ver) return false // moved since r was read (the human's stop while a PR was made, say): dropped
    if (!reaches(stepsIn(r), placeOf(r), to, factsOf(r)))
      throw new Error(`factory item ${r.key} cannot go from ${placeOf(r)} to ${to}`)
    const { reason } = said(why)
    // The log and the move as one: the line reads its log as what happened (movedSince, goesSince).
    raw.transaction(() => {
      // Only a working item asks: its question's wait (human minutes) ends with the move, the human's turn now the item's.
      if (now.ask) logHere(r, { code: 'questionDropped', text: `question dropped (${to})` })
      if (now.asking) logHere(r, { code: 'askClosed', text: `ask closed (${to})` }) // its answer, if one comes, moves nothing
      if (now.dispute) logHere(r, `dispute closed (${to})`) // a drop already made stands
      log(r, placeOf(r), to, why, w)
      if (isEnd(to)) for (const l of ls.ending) l(r, to, reason)
      // A new commit, or a step again: what the project's steps said from there on is of another commit (Z4). An agent
      // that commits works once for each build: its word holds till the builder works again.
      const went = Object.entries(wentOf(now.went)),
        line = stepsIn(now),
        at = isStep(to) ? line.findIndex((s) => s.id === to) : -1,
        built = at > line.findIndex((s) => s.id === 'build'),
        kept =
          at < 0
            ? went
            : went.filter(([k]) =>
                ((n) => n < at || (built && line[n]?.write))(line.findIndex((s) => nameOf(s.id) === k)),
              )
      const fast = to === 'hold' && standsFast(placeOf(now)) // its why stays its PR's, or its merge's
      write(
        r,
        {
          ...f,
          ...(to === 'hold' ? { hold: 1 } : { ...standingAt(to), hold: 0 }),
          ver: now.ver + 1,
          // Its line and its rules from its run's start: none while it is queued, also again. A race's twin has its item's.
          ...(to === 'queued' && { line: null, rules: null }),
          ...(isStep(to)
            && !now.line && {
              line: JSON.stringify(stepsIn({ project: now.project, line: null })),
              rules: JSON.stringify(mods().config(now.project)?.rules ?? []),
            }),
          step_at: Date.now(), // also at the step it stands at: its minutes start again
          ...(now.poll_at && { poll_at: null }),
          ...(now.asked && { asked: null }),
          ...(now.outcome && { outcome: null }),
          ...(kept.length < went.length && { went: JSON.stringify(Object.fromEntries(kept)) }),
          ...(fast ? { hold_why: JSON.stringify(why) } : said(why)),
          ...(!fast && now.hold_why && { hold_why: null }),
          ...(now.ask && { ask: null }),
          ...(now.asking && { asking: null, answer: null }),
          ...(now.dispute && { dispute: null }),
          ...(to === 'build' && now.already && { already: null }), // a claim of done already holds one working stint
        },
        (f) => {
          moveItem(r, f)
          const asked = askingOf(now.asking)?.to // its question's role: its next matter starts its counts again
          if (asked) store.setChats(r, `role:${asked}`, { sent: 0, turns: 0 })
          if (isOwn(to)) store.setChats(r, to, { sent: 0, turns: 0 }) // its agent's: asked anew
        },
      )
    })()
    for (const l of ls.move) l(r, now, to, reason)
    return true
  }
  const walks = (r: ItemRow, step: StepId) => walksTo(stepsIn(r), step, lineFacts(r, mods().config(r.project)))
  const leads = (r: ItemRow, outcome: string, step?: StepId) => goalOf(r, outcome, step).to
  const advance = <F extends ItemPatch>(r: ItemRow, outcome: string, why: FactoryWhy | null, f?: Named<F>, w?: By) => {
    const { to, spends } = goalOf(r, outcome),
      was = { ...r },
      moved = transition(r, to, why, { ...f, ...(spends && { attempts: r.attempts + 1 }) }, w)
    if (moved && !isOwn(was.step!)) outcomeOf({ ...was, ...f, reason: r.reason }, was.step!, outcome) // a merge's: its SHA
    return moved
  }
  // No settings because the trusted file is broken: the item parks with the file's error, not a bare noSettings.
  const brokenOr = (project: ProjectId, why: FactoryWhy) => {
    if (why.code !== 'noSettings') return why
    try {
      settings.effective(project)
      return why
    } catch (e) {
      return because('badSettings', { error: settings.errorText(project, e) })
    }
  }
  // The human's: the item waits for them. A race's twin never waits for the human: it drops, and its item builds on
  // alone (factory-race.ts lose).
  const hold = (r: ItemRow, why: FactoryWhy) =>
    void (r.race && canMove(placeOf(must(r.project, r.key)), 'dropped')
      ? mods().lose(r, because('raceOff', { text: whyText(brokenOr(r.project, why)) }))
      : canMove(placeOf(must(r.project, r.key)), 'hold') && transition(r, 'hold', brokenOr(r.project, why)))
  // After an await, before the act that follows it: r as read is the row as stored (its ver: no transition since) and
  // the line is not halted. Else the decision made on r is dropped (a later step decides again); over a limit, held.
  // An act already under way is not called back (protocol.ts factory.halt).
  const apply = (r: ItemRow) => {
    const now = must(r.project, r.key)
    if (now.ver !== r.ver || mods().halted(r.project)) return false
    const over = overOf(now, mods().config(r.project))
    return over ? (hold(r, over), false) : true
  }
  // A judgment of the builder's turns up to seq (its claim, its retry, a hold): act and the binding's judged mark
  // commit in one transaction, so a turn is judged once (I4). Turns judged already: no act. An act that moved nothing
  // (a stale row's transition, a hold that cannot move) leaves the mark: the next pass judges again.
  const judge = (r: ItemRow, seq: number, act: () => boolean) =>
    raw.transaction(() => {
      if (seq <= (store.chatOf(r, 'builder', 0)?.judged ?? 0) || !act()) return false
      store.putChat(r, 'builder', 0, { judged: seq })
      return true
    })()
  return { on, log, logHere, outcomeOf, patch, transition, leads, walks, advance, hold, apply, judge }
}
