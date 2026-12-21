// After the merge, without I/O: the held window, work landed outside the line, the release's facts.
import type { ForgeLanded } from '../forges.ts'
import { type FactoryWhy, because, type FactorySettings } from '../protocol.ts'
import type { FactorySwitches } from './db.ts'
import { DAY } from './factory-policy.ts'
import type { DefectRow, ItemRow } from './factory-store.ts'
import { GIT_SHA } from './git.ts'

// A held run's window end as heldDays is now: a change moves it by the difference (held_days: the length it has).
export const heldUntil = (r: Pick<ItemRow, 'held_until' | 'held_days'>, heldDays: number) =>
  r.held_until! + (heldDays - r.held_days!) * DAY // a held run has both
// git revert's trailer, a line of the body naming the landed SHA itself (a merge's: "…, reversing"): not a subject
// quoting it.
const reverts = (body: string[], sha: string) =>
  body.some(
    (l) => l.trim() === `This reverts commit ${sha}.` || l.trim().startsWith(`This reverts commit ${sha}, reversing`),
  )
// A held run's outcome at now: escaped by a revert of its landed SHA (reason) committed within its window (log: git
// log's "%H %ct%n%b%x00" of the base branch's candidates; null, no landed SHA to look for), else kept once the window
// (until) is over, else none yet.
export const heldOf = (
  r: Pick<ItemRow, 'reason' | 'merged_at'>,
  log: string | null,
  until: number,
  now: number,
): { to: 'escaped'; reason: FactoryWhy } | { to: 'kept' } | null => {
  if (log !== null) {
    const inside = (t: number) => t >= Math.floor((r.merged_at ?? 0) / 1000) && t <= until / 1000 // %ct: whole seconds
    const hit = log
      .split('\0')
      .map((c) => c.trim().split('\n'))
      .find(([head = '', ...body]) => inside(Number(head.split(' ')[1])) && reverts(body, r.reason!))?.[0]
      ?.split(' ')[0]
    if (hit) return { to: 'escaped', reason: because('revert', { sha: hit }) }
  }
  return until <= now ? { to: 'kept' } : null
}

// The tag a release after tag gets, its last number +1 (scripts/release.sh's): null with no tag or a tail not a number.
export const nextTag = (tag: string | null): string | null =>
  ((m) => (m ? `${m[1]}${Number(m[2]) + 1}` : null))(tag?.match(/^(v?\d+(?:\.\d+)*\.)(\d+)$/))

// [factory.release]'s facts on the candidate cand (protocol.ts FactoryRelease) past R1, before the rule's own: bad,
// the escaped runs not settled (R2), then a recorded cut of cand (sw.cut, its outcome). The wait each included item's
// ticket shows, else null.
export const releaseHeldOf = (sw: Pick<FactorySwitches, 'cut'>, cand: string, bad: string[]): FactoryWhy | null =>
  bad.length
    ? because('R2', { list: bad.map((k) => `${k} escaped`).join(', '), key: bad[0]! })
    : sw.cut?.sha === cand
      ? sw.cut.out
      : null
// Then the rule's facts, in order, as the project's switches (sw) recorded them: R4 (no test, or its recorded
// failure), R3 (its tree), R5 the human's sign-off; then ready (no recipe). wait: what each included item's ticket
// shows; test: cand is not tested yet; recipe: all met, the recipe runs.
export const releaseNext = (
  rel: Pick<NonNullable<FactorySettings['release']>, 'test' | 'signoff' | 'recipe'>,
  sw: Pick<FactorySwitches, 'tested' | 'signed'>,
  cand: string,
): { wait: FactoryWhy } | { act: 'test' | 'recipe' } => {
  const at = cand.slice(0, 12)
  if (!rel.test?.length) return { wait: because('R4none', {}) }
  const tested = sw.tested?.sha === cand ? sw.tested : null
  if (!tested) return { act: 'test' }
  if (tested.why) return { wait: tested.why }
  if (rel.signoff && !(sw.signed && cand.startsWith(sw.signed))) return { wait: because('R5', { sha: at }) }
  if (!rel.recipe) return { wait: because('releaseReady', { sha: at }) }
  return { act: 'recipe' }
}
// The run's work merged outside the line (DD-150): of the PRs merged from its branches (prs), one that is not its own
// (own: its number), not a fork's, into the project's base, merged since the run's first start (runStart, ms): its
// number, merge commit and merge time; else null.
export const landedOutside = (prs: readonly ForgeLanded[], own: number | null, base: string, runStart: number) => {
  for (const p of prs) {
    const sha = p.mergeSha ?? '',
      at = Date.parse(p.mergedAt ?? '')
    if (p.number !== own && !p.crossRepo && p.base === base && at >= runStart && GIT_SHA.test(sha))
      return { n: p.number, sha, at }
  }
  return null
}

// A late defect (factory-late.ts): how long after the merge a commit is looked at, and how many of the landed lines it
// changes at least.
export const LATE = { days: 14, lines: 3 }
// Of a landed change's paths, those whose later change may repair it: no test, no translation.
export const lateFiles = (paths: string[]) =>
  paths.filter((p) => !/(^|\/)(tests?|__tests__|i18n|locales?)\/|[._-](test|spec)\.[^/]+$/.test(p))
// A conventional commit says by its type whether it is a fix. Any other subject may be one when a model reads it first
// (asked); with none, only one that names a fix: the human is not asked about every commit.
export const mayFix = (subject: string, asked: boolean) =>
  !/^(feat|docs|refactor|perf|test|build|ci|chore|style)(\([^)]*\))?!?:/i.test(subject)
  && (asked || /\b(hot|bug)?fix(es|ed)?\b|\bbugs?\b|\bregression|^revert\b|исправ|почин/i.test(subject))
// The old side's lines that a -U0 diff of one file removes or changes, as git blame -L takes them.
export const oldLines = (diff: string) =>
  [...diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+/gm)].flatMap(([, at, n = '1']) => (n === '0' ? [] : [`${at},+${n}`]))
// The find that the human rules on now: a run's oldest open one, none once one of them is a defect.
export const suspectOf = <D extends Pick<DefectRow, 'state'>>(ds: readonly D[]): D | undefined =>
  ds.some((d) => d.state === 'defect') ? undefined : ds.find((d) => d.state === 'suspect')
