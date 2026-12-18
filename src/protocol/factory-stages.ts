// The factory line's states, the move table, the stations and the sets of states. Free of zod and node imports: the app bundles it.
import type { Params } from './rpc.ts'

// queued → (planning: a deep item's read-only plan, plannerPick) → working → claimed (commits, clean tree) → reviewing (the reviewer chat's factory_verdict; a fail goes
// back to working) → pr (a draft PR) → merged | closed (the PR's outcome, from GitHub) → (merged, in its held window)
// kept | escaped (a revert of its landed SHA on the base branch within the window, or factory.escape). Only hostd
// moves an item, by its artifacts; waiting-human leaves only by factory.resolve (to queued, dropped, pr, already, claimed: the human's review again of its work, or working: a rework), and a pr item may be dropped by it.
// merged and after it, closed and dropped are off the line: the key can be enqueued again, as a new run. proposed (a
// line agent's factory.propose) waits in the gate: factory.gate's go (or an auto rule) queues it, defer parks it in
// deferred (go later), kill drops it; neither proposed nor deferred holds a wip place or starts. A kind other than
// code (FactoryKind) ends in a document, not a PR: working → claimed (its factory.result) → reviewing → delivered
// (waits for its acceptor: factory.accept, or a role's factory_accept_verdict) → accepted (off the line). delivered
// holds no wip place (the work is done). Accepted by a role, it is held heldDays: escaped by factory.escape, or by the
// role's own revert, within them. applied: a batch of tracker writes (FactoryItem.writes) let go, its checked rows
// written in the tracker on its go, never run on the line (off the line). A race's twin (raceOf) drops from working,
// claimed or reviewing: it lost, or its race is over. already: a code item whose builder found the
// task done on the base (factory.already, no commits), its review passed on the base: off the line, landed, no PR.
export type FactoryState =
  | 'proposed'
  | 'deferred'
  | 'queued'
  | 'planning'
  | 'working'
  | 'claimed'
  | 'reviewing'
  | 'pr'
  | 'merged'
  | 'kept'
  | 'escaped'
  | 'closed'
  | 'waiting-human'
  | 'dropped'
  | 'delivered'
  | 'accepted'
  | 'applied'
  | 'already'
// Every move an item can make (hostd's move refuses any other: a bug, not an input). merged from a run's state before
// pr: its work landed outside the line, a PR from its branch the human merged (prPoll's landed check).
const FACTORY_MOVES: Record<FactoryState, readonly FactoryState[]> = {
  proposed: ['queued', 'deferred', 'dropped'],
  deferred: ['queued', 'dropped', 'proposed'], // proposed: the human's go on it, its ticket not ready
  queued: ['working', 'planning', 'waiting-human', 'dropped', 'applied', 'proposed', 'merged'], // dropped: a product's go revised to kill before it starts; applied: a write batch; proposed: its kind changed at its start; planning: a deep item's start (plannerPick)
  planning: ['working', 'waiting-human', 'merged', 'dropped'], // working: its plan is in, or its planner gone with none to take its place; dropped: its plan split it into subtasks
  applied: [],
  already: [],
  working: ['claimed', 'waiting-human', 'merged', 'dropped'], // dropped: a race's twin that lost or parked (raceOf)
  claimed: ['reviewing', 'pr', 'waiting-human', 'merged', 'dropped'],
  reviewing: ['pr', 'delivered', 'working', 'waiting-human', 'already', 'merged', 'dropped'], // already: a pass on a factory_already claim
  delivered: ['accepted', 'working', 'waiting-human'],
  accepted: ['escaped'], // a role's acceptance, in its held window
  'waiting-human': ['queued', 'dropped', 'pr', 'already', 'working', 'claimed', 'merged'], // pr: the human's, over the reviewer (factory.resolve); already: the human's accept of a done-already claim; working: the human's rework, in the builder chat; claimed: the human's review again of its work (resolve to reviewing), claimed again on its HEAD
  pr: ['merged', 'closed', 'dropped', 'reviewing', 'working'], // reviewing: its PR's head moved past the reviewed commit (rereview); working: its PR conflicts with the base, the builder's to merge
  merged: ['kept', 'escaped'],
  kept: [],
  escaped: [],
  closed: [],
  dropped: ['queued'], // a product's kill revised to go (factory.revise)
}
export const canMove = (from: FactoryState, to: FactoryState) => FACTORY_MOVES[from].includes(to)
// factory.resolve takes only a waiting-human item, or a pr one dropped (its PR taken over outside the line: merged and
// closed come from GitHub alone). The refusal's text, or undefined when the item may be resolved.
export const resolveRefusal = (key: string, state: FactoryState, to: Params<'factory.resolve'>['to']) =>
  state === 'waiting-human' || (state === 'pr' && to === 'dropped')
    ? undefined
    : `${key} is ${state}; only a waiting-human item is resolved, or a pr one dropped`
// The line's stations in order (the lane draws a pip each).
export const STATIONS = ['in', 'build', 'check', 'reviewers', 'review', 'pr', 'merge', 'release'] as const
export type LineStation = (typeof STATIONS)[number]
type StateGroup =
  | 'offLine'
  | 'end'
  | 'dead'
  | 'gate'
  | 'synced'
  | 'running'
  | 'begun'
  | 'stepped'
  | 'treeHeld'
  | 'live'
  | 'started'
  | 'held'
  | 'afterMerge'
// The one table of the states (the human, 2026-12-17): each state at exactly one station, and its groups. merged is at
// release: its held window (D4). The sets below are its filters, in its order. hostd puts them into SQL (sqlIn), so the
// key order is part of the SQL text: reorder the keys only with that change in mind.
export const STATES: Record<FactoryState, { station: LineStation; is: readonly StateGroup[] }> = {
  proposed: { station: 'in', is: ['gate', 'synced'] },
  deferred: { station: 'in', is: ['gate', 'synced'] },
  queued: { station: 'in', is: ['synced'] },
  planning: { station: 'build', is: ['running', 'begun', 'live'] },
  working: { station: 'build', is: ['running', 'begun', 'live'] },
  claimed: { station: 'check', is: ['running', 'stepped', 'treeHeld', 'live'] },
  reviewing: { station: 'reviewers', is: ['running', 'stepped', 'treeHeld', 'live'] },
  pr: { station: 'pr', is: ['treeHeld', 'live'] },
  'waiting-human': { station: 'build', is: ['live'] },
  delivered: { station: 'review', is: ['started'] },
  merged: { station: 'release', is: ['offLine', 'held', 'afterMerge'] },
  kept: { station: 'release', is: ['offLine', 'end', 'afterMerge'] },
  escaped: { station: 'release', is: ['offLine', 'end', 'dead', 'afterMerge'] },
  closed: { station: 'pr', is: ['offLine', 'end', 'dead'] },
  dropped: { station: 'in', is: ['offLine', 'end', 'dead'] },
  accepted: { station: 'release', is: ['offLine', 'end', 'held'] },
  applied: { station: 'release', is: ['offLine', 'end'] },
  already: { station: 'release', is: ['offLine', 'end'] },
}
const statesIn = (g: StateGroup): readonly FactoryState[] =>
  (Object.keys(STATES) as FactoryState[]).filter((s) => STATES[s].is.includes(g))
// OFF_LINE: the key is free for a new run; ENDS: a run's end (merged still waits on its window).
export const OFF_LINE = statesIn('offLine')
export const ENDS = statesIn('end')
export const DEAD = statesIn('dead') // a run that ended with none of its code kept
export const GATE = statesIn('gate') // at the gate: no wip place, never starts
// Not started: kept as the tracker has it (sync), and what a hub may move (factory.release).
export const SYNCED = statesIn('synced')
export const RUNNING = statesIn('running')
// A run's start: its first move to one of these (its ticket goes to started then).
export const BEGUN = statesIn('begun')
// Past its claim: the line steps the item alone (factory-engine step).
export const STEPPED = statesIn('stepped')
// The line judges or lands its builder's commit: the builder's board wakes wait (it would move its tree).
export const TREE_HELD = statesIn('treeHeld')
// A chat bound to an item in one of these may write to the tracker (FactoryWrite) and propose.
export const LIVE = statesIn('live')
export const STARTED = [...LIVE, ...statesIn('started')] // a blocker then holds its merge, not its start
export const HELD = statesIn('held') // its held window may be open (factory.escape)
export const AFTER_MERGE = statesIn('afterMerge') // a landed run's release may wait
// Landed: a document accepted, code merged (or kept past its window); doc: its kind is done by a document.
export const landed = (s: FactoryState, doc: boolean) =>
  doc ? s === 'accepted' : s === 'merged' || s === 'kept' || s === 'already'
