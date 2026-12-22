// The merge by rule and the blockers, without I/O: what a PR waits for, and the merge queue's head.
import {
  type FactoryVerdict,
  type FactoryWhy,
  because,
  type Standing,
  isDead,
  placeOf,
  landed,
  factOf,
  whyText,
  FACTORY_HEAD,
} from '../protocol.ts'
import { type Ticket, blockerCleared } from '../tickets.ts'
import { reviewPassed } from './factory-policy-verdict.ts'
import { isDoc, FP } from './factory-policy.ts'
import type { ItemRow, MergeStep } from './factory-store.ts'

// [factory.merge]'s first facts on a pr item (protocol.ts FactoryMerge), from its candidate sha, the review's
// verdict (iv), the commit the human accepted over it (signed: to PR, or its sign-off) and GitHub's PR head and checks:
// the first missing one of M1–M3, else null. The human's accept stands for the review, never for CI.
export const mergeFirstWait = (
  sha: string | null,
  iv: Pick<FactoryVerdict, 'pass' | 'sha'> | undefined,
  head: string | null | undefined,
  checks: { state: string; name?: string; unrun?: true }[],
  signed: string | null = null,
): FactoryWhy | null => {
  const at = sha?.slice(0, 12) ?? '?'
  if (!sha || (signed !== sha && !reviewPassed(sha, iv))) return because('M1', { sha: at })
  if (head !== sha) return because('M2', { head: head?.slice(0, 12) ?? 'unknown', sha: at })
  const red = checks.filter((x) => x.state === 'fail' && !x.unrun), // the rest is no builder's to fix
    fail = checks.filter((x) => x.state === 'fail').length,
    pending = checks.filter((x) => x.state === 'pending').length
  if (!checks.length) return because('M3none', { sha: at }) // just pushed: GitHub has not registered them
  if (red.length && !pending) {
    const names = [...new Set(red.map((x) => x.name ?? 'a check'))]
    return because('M3red', {
      sha: at,
      failing: red.length,
      names: `${names.slice(0, 5).join(', ')}${names.length > 5 ? ` and ${names.length - 5} more` : ''}`.slice(0, 300),
    })
  }
  if (fail || pending) return because('M3', { sha: at, failing: fail, pending })
  return null
}
// A run's blockers at its first start (by), each still open: a link's ticket (links) off the line, or dropped from it
// (rows: the line's item of each key), clears by the tracker as read now (one reopened blocks); any other only as
// blocks last cleared it (cleared) and, on the line, still landed.
// A blocker off the line without its code kept (DEAD) clears only by its ticket done in the tracker.
export const openBlockers = (
  by: string[],
  rows: Map<string, Pick<ItemRow, keyof Standing | 'hold' | 'done'> | null | undefined>,
  links: Ticket[],
  cleared: string[],
) =>
  by.filter((k) => {
    const b = rows.get(k),
      l = links.find((x) => x.key.toUpperCase() === k)
    if (l && (!b || isDead(placeOf(b)))) return !blockerCleared(l)
    return b ? !cleared.includes(k) || !landed(placeOf(b), isDoc(b)) : !cleared.includes(k)
  })
// A park for a blocker that will never land (blockerWhy's dead): prPoll looks again whether it still holds.
export const DEAD_BLOCKER: readonly string[] = ['blockerDead', 'blockerNoTicket']
// What a queued item's blocker k (b: its line's item) holds it for, at a check: 'ticket' when that is for its ticket
// to say (t: what it waits for, as tracked: null, cleared); one off the line by hand clears by its ticket alone, else
// the human must act (dead). An FP-<n> off the line has no ticket to clear it: dead at once (a killed subtask's next
// one goes to the human). A landed document clears; landed code ('landed') only once its SHA is in the base.
export const blockerWhy = (
  k: string,
  b: Pick<ItemRow, keyof Standing | 'hold' | 'done'> | null | undefined,
  t?: string | null,
): 'ticket' | 'landed' | { wait: string } | { dead: FactoryWhy } | null => {
  if (b && isDead(placeOf(b)) && FP.test(k)) return { dead: because('blockerNoTicket', { key: k, state: placeOf(b) }) }
  if (!b || isDead(placeOf(b))) {
    if (t === undefined) return 'ticket'
    if (!b || t?.startsWith('tracker: ')) return t ? { wait: t } : null
    return t ? { dead: because('blockerDead', { key: k, state: placeOf(b) }) } : null
  }
  if (!landed(placeOf(b), isDoc(b))) return { wait: placeOf(b) }
  return isDoc(b) ? null : 'landed'
}

// A pr item's blockers (keys: its run's and its ticket's now; rows: the line's item of each; links: its ticket's
// blocked-by) that hold its merge: each "key (what it waits for)"; a code blocker holds it till merged, one off the
// line till its ticket is done. [] : none holds it.
export const mergeBlockers = (
  keys: string[],
  rows: Map<string, Pick<ItemRow, keyof Standing | 'hold' | 'done'> | null | undefined>,
  links: Pick<Ticket, 'key' | 'category' | 'state'>[],
) =>
  keys.flatMap((k) => {
    const l = links.find((x) => x.key.toUpperCase() === k)
    const w = blockerWhy(k, rows.get(k), l ? (blockerCleared(l) ? null : l.state || l.category) : null)
    return w && typeof w === 'object' ? [`${k} (${'wait' in w ? w.wait : w.dead.code})`] : []
  })
// A merge wait that no poll ends by itself: red CI, the human's (M1, M4–M8), a blocker's, or the head's own that no
// builder takes (no chat or no attempt left: a failed base test, a conflict, behind), or a held head's (headHeld). Its
// PR yields the head.
const STUCK = new Set([
  'M1',
  'M3test',
  'M4',
  'M4changes',
  'M4unread',
  'M5',
  'M5unlisted',
  'M6',
  'M7',
  'M7changed',
  'M8',
  'blockers',
  'conflict',
  'behind',
  'headHeld',
])
const stuck = (w: FactoryWhy | null) => !!w && (STUCK.has(w.code) || (factOf(w) === 'M3' && Number(w.args.failing) > 0))
// A merge wait's code: its fact (M1–M9), or a failure's kind (ghFailed, ghWait); else its text (the merge queue's).
export const waitCode = (w: FactoryWhy | null) => w && (factOf(w) ?? (w.code === 'mergeQueue' ? whyText(w) : w.code))
// The head of a project's merge queue (keys, in mergeQueueOf's order; waitOf: each one's wait at the last poll): the
// first not stuck; all stuck, the first.
export const mergeHead = (keys: readonly string[], waitOf: (key: string) => FactoryWhy | null) =>
  keys.find((k) => !stuck(waitOf(k))) ?? keys[0]
// The step a merge wait counts in (MergeStep.code): pending (M1, M2, M3 pending: one budget), blocked (M9 but no
// conflict), conflict (M9 conflicting too), gh (ghWait, ghFailed); else its waitCode.
const stepCode = (w: FactoryWhy | null) => {
  const f = factOf(w)
  if (!w) return null
  if (w.code === 'ghWait' || w.code === 'ghFailed') return 'gh'
  if (f === 'M1' || f === 'M2' || (f === 'M3' && w.code !== 'M3test' && !Number(w.args.failing))) return 'pending'
  if (f === 'M9') return w.args.state === 'conflicting' ? 'conflict' : 'blocked'
  return waitCode(w)
}
// A pr item's merge step after a poll at sha whose wait is w (prev: the last one; head: it heads the queue now). The
// same step goes on; another begins now, or goes on (since, fails) if it was the step before and ended within
// FACTORY_HEAD.sameMs. since restarts as it becomes the head: its deadline counts from then. A new sha begins anew.
// held: the head yields (headHeldOf); off the head it stays held while its wait is met or the same step, as the head's
// own waits (updating, gh, a failed base test) end as it leaves the head; another fact ends it.
export const mergeStepOf = (
  prev: MergeStep | null,
  sha: string,
  w: FactoryWhy | null,
  head: boolean,
  now: number,
): MergeStep => {
  const p = prev?.sha === sha ? prev : null,
    code = stepCode(w)
  if (!head && p?.held && (!w || w.code === 'mergeQueue' || code === p.code)) return { ...p, head: false }
  const same = !!p && p.code === code,
    back = !same && p?.was?.code === code && now - p.was.at <= FACTORY_HEAD.sameMs ? p.was : null,
    fails = code === 'gh' ? (same ? p!.fails : (back?.fails ?? 0)) + 1 : 0,
    since = head && !p?.head ? now : same ? p!.since : (back?.since ?? now),
    was = same ? p!.was : p?.code ? { code: p.code, since: p.since, fails: p.fails, at: now } : undefined
  return { sha, code, since, fails, head, held: head && headHeldOf(w, since, fails, now), ...(was && { was }) }
}
// The queue's head waiting on w since since (fails: gh failures in a row) yields to the next PR (FACTORY_HEAD): others'
// checks or GitHub's review pending, GitHub's merge blocked but no conflict, its own update, gh failing; at once on a
// wait of its own that no builder takes.
export const headHeldOf = (w: FactoryWhy | null, since: number, fails: number, now: number) => {
  if (w && (w.code === 'M3test' || w.code === 'conflict' || w.code === 'behind')) return true
  const c = stepCode(w)
  if (c === 'gh') return fails >= FACTORY_HEAD.ghFails
  const ms =
    c === 'pending'
      ? FACTORY_HEAD.pendingMs
      : c === 'blocked'
        ? FACTORY_HEAD.blockedMs
        : c === 'updating'
          ? FACTORY_HEAD.updatingMs
          : null
  return ms !== null && now - since >= ms
}
// The wait a pr item shows after a poll (w: its own; was: the one it showed; s: its step; head: it heads the queue): a
// held head's headHeld with its step, unless its wait is stuck by itself; one held off the head keeps what it showed.
export const shownWait = (s: MergeStep, w: FactoryWhy | null, was: FactoryWhy | null, head: boolean) =>
  !s.held ? w : !head ? (was ?? w) : w && !stuck(w) ? because('headHeld', { wait: String(s.code) }) : w
// [factory.merge] serial: a code item starts only while its project has no item in pr (inPr: its count).
export const serialHolds = (serial: boolean | undefined, doc: boolean, inPr: number) => !!serial && !doc && inPr > 0
