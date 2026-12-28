// The merge by rule and the blockers, without I/O: what a PR waits for, and whose turn it is in the merge queue.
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
} from '../protocol.ts'
import { type Ticket, blockerCleared } from '../tickets.ts'
import { reviewPassed } from './factory-policy-verdict.ts'
import { isDoc, FP } from './factory-policy.ts'
import type { ItemRow } from './factory-store.ts'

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
export const deadOf = (w: FactoryWhy | null) => (w && DEAD_BLOCKER.includes(w.code) ? String(w.args?.key ?? '') : null)
// What a queued item's blocker k (b: its line's item) holds it for, at a check: 'ticket' when that is for its ticket
// to say (t: what it waits for, as tracked: null, cleared); one off the line by hand clears by its ticket alone, else
// the human must act (dead). An FP-<n> off the line has no ticket to clear it: dead at once (the human's). A landed document clears; landed code ('landed') only once its SHA is in the base.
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
// A merge wait's code: its fact (M1–M9), or a failure's kind (ghFailed, ghWait); else its text (the merge queue's).
export const waitCode = (w: FactoryWhy | null) =>
  w && (w.code === 'M3late' ? w.code : (factOf(w) ?? (w.code === 'mergeQueue' ? whyText(w) : w.code)))
// Waits of a PR's own turn that only another turn can end: GitHub refused the merge, the base test had no
// checkout, or no builder takes the rest.
const OWN: readonly string[] = ['ghFailed', 'M3test', 'M3untested', 'conflict', 'behind']
// Whose turn it is in a project's merge queue (keys, in mergeQueueOf's order; waitOf: each one's wait at the last poll):
// the first PR that is ready, or that needs its builder for a conflict. None: those not read yet and those with a wait
// of their own turn, one a poll (n: the poll's number), so that none of them holds another. None: the first.
export const mergeHead = (keys: readonly string[], waitOf: (key: string) => FactoryWhy | null, n: number) => {
  const ready = (w: FactoryWhy | null) =>
      w?.code === 'mergeQueue' || (w?.code === 'M9' && w.args.state === 'conflicting'),
    again = keys.filter((k) => {
      const w = waitOf(k)
      return !w || OWN.includes(w.code)
    })
  return keys.find((k) => ready(waitOf(k))) ?? again[n % again.length] ?? keys[0]
}
// The wait a pr item shows after a poll (w: as read; was: the one it showed; turn: it had its turn; quietMs: since its
// last journal row). A wait of its own turn stays till its next one. CI not over for lateMs is said once a commit.
export const shownWait = (
  w: FactoryWhy | null,
  was: FactoryWhy | null,
  turn: boolean,
  quietMs: number,
  lateMs: number,
): FactoryWhy | null => {
  if (!turn && was && OWN.includes(was.code)) {
    if (!w || w.code === 'mergeQueue' || (was.code === 'conflict' && w.code === 'M9')) return was
  }
  if (w?.code !== 'M3none' && !(w?.code === 'M3' && Number(w.args.pending))) return w
  if (was?.code === 'M3late' && was.args.sha === w.args.sha) return was
  return factOf(was) === 'M3' && quietMs >= lateMs
    ? because('M3late', { sha: w.args.sha!, n: Math.round(lateMs / 60_000) })
    : w
}
// [factory.merge] serial: a code item starts only while its project has no item in pr (inPr: its count).
export const serialHolds = (serial: boolean | undefined, doc: boolean, inPr: number) => !!serial && !doc && inPr > 0
