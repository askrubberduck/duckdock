// The merge by rule and the blockers, without I/O: what a PR waits for, and whose turn it is in the merge queue.
import { Duration } from '../../../lib/time.ts'
import {
  type FactoryMerge,
  type FactoryWhy,
  because,
  type Standing,
  isDead,
  placeOf,
  landed,
  factOf,
  whyText,
  mayAlone,
  type MergesAlone,
  MERGE_REST,
  sizeLines,
  sizeOf,
} from '../../../protocol.ts'
import { type Ticket, blockerCleared } from '../../../trackers/tickets.ts'
import { isDoc } from '../store/rows.ts'
import type { ItemRow } from '../store/store.ts'
import { FP } from './policy.ts'

// [factory.merge]'s first facts on a pr item (protocol.ts FactoryMerge), from its candidate sha and GitHub's PR head and
// checks: the first missing one of M2–M3, else null. The human is asked for an accept only after them.
export const mergeFirstWait = (
  sha: string | null,
  head: string | null | undefined,
  checks: { state: string; name?: string; unrun?: true }[],
): FactoryWhy | null => {
  const at = sha?.slice(0, 12) ?? '?'
  if (!sha) return because('M1', { sha: at })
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
// What of a change with every fact before it met waits for the human's accept (M1, M5, M6), else null. unmet: what the
// line could not finish, whatever its review says; reviewed: its review passed. hit: seats.ts touched;
// lines: null, git cannot tell; binary: they leave a file out. bot: the one that put it on the line, up to what size it may merge. rests: till when the
// merges of its size rest.
export const acceptWait = (x: {
  sha: string
  rule: FactoryMerge
  unmet: string | null
  reviewed: boolean
  hit: FactoryWhy | null
  lines: number | null
  binary: boolean
  near: boolean
  deep: boolean
  bot: { name: string; up: MergesAlone } | null | undefined
  rests: number | undefined
}): FactoryWhy | null => {
  const sha = x.sha.slice(0, 12),
    up = x.rule.alone ?? 'none'
  if (x.unmet) return because('M1unmet', { sha, what: x.unmet })
  if (!x.reviewed) return because('M1', { sha })
  if (x.hit?.code === 'protected') return because('M5', { paths: x.hit.args.paths!, sha })
  if (x.hit || x.lines === null) return because('M5unlisted', { sha })
  if (up === 'none') return because('M6', { sha })
  if (x.near) return because('M6near', { sha })
  if (x.deep) return because('M6deep', { sha })
  if (x.binary) return because('M6binary', { sha })
  const size = sizeOf(x.lines, x.rule)
  if (!mayAlone(size, up)) return because('M6big', { sha, lines: x.lines, most: sizeLines(x.rule)[up] })
  if (x.bot && !mayAlone(size, x.bot.up)) return because('M6bot', { sha, name: x.bot.name })
  return x.rests ? because('M6rest', { sha, till: x.rests }) : null
}
// Till when the human merges a size, from its merges without them, the newest first (undone, kept: when their window ended
// so); undefined: the rule holds.
export const aloneRests = (xs: readonly { undone: number | null; kept: number | null }[], now: number) => {
  const last = xs.filter((x) => x.undone || x.kept).slice(0, MERGE_REST.bad),
    bad = last.length === MERGE_REST.bad && last.every((x) => x.undone),
    till = bad ? last[0]!.undone! + MERGE_REST.days * Duration.Day : 0
  return till > now ? till : undefined
}
// The small merges of a bot's tasks in a row that the human took as they were, by when (xs: the newest first): one that
// they sent back or gave up, or that was undone, ends the row.
export const takenRow = (xs: readonly { ts: number; taken: number; undone: number | null }[]) => {
  const end = xs.findIndex((x) => !x.taken || x.undone)
  return (end < 0 ? xs : xs.slice(0, end)).map((x) => x.ts)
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
// What a queued item's blocker k (b: its line's item) holds it for, at a check: 'ticket' when that is for its ticket
// to say (t: what it waits for, as tracked: null, cleared); one off the line by hand clears by its ticket alone. An
// FP-<n> off the line has no ticket to clear it: it holds till it is back. A landed document clears; landed code ('landed') only once its SHA is in the base.
export const blockerWhy = (
  k: string,
  b: Pick<ItemRow, keyof Standing | 'hold' | 'done'> | null | undefined,
  t?: string | null,
): 'ticket' | 'landed' | { wait: string } | null => {
  if (b && isDead(placeOf(b)) && FP.test(k)) return { wait: placeOf(b) }
  if (!b || isDead(placeOf(b))) {
    if (t === undefined) return 'ticket'
    return t ? { wait: t } : null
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
    return w && typeof w === 'object' ? [`${k} (${w.wait})`] : []
  })
// A merge wait's code: its fact (M1–M9), or a failure's kind (ghFailed, ghWait); else its text (the merge queue's).
export const waitCode = (w: FactoryWhy | null) =>
  w
  && (w.code === 'M3late' || w.code === 'M3timeout'
    ? w.code
    : (factOf(w) ?? (w.code === 'mergeQueue' ? whyText(w) : w.code)))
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
    ? because('M3late', { sha: w.args.sha!, n: Math.round(lateMs / Duration.Minute) })
    : w
}
// [factory.merge] serial: a code item starts only while its project has no item in pr (inPr: its count).
export const serialHolds = (serial: boolean | undefined, doc: boolean, inPr: number) => !!serial && !doc && inPr > 0
