// A judgment of an item's work, without I/O: its criteria, a claim, a check's failed files, a review's verdict.
import {
  type Result,
  type FactoryVerdict,
  type FactoryWhy,
  because,
  type Went,
  type Said,
  type FactoryKind,
  type Params,
  type FactoryCriterion,
} from '../protocol.ts'
import { acceptanceOf } from '../tickets.ts'
import { seatsOf } from './factory-policy-rules.ts'
import { isDoc, type FactoryConfig } from './factory-policy.ts'
import type { VerdictRow } from './factory-store-rows.ts'
import { amendedOf, droppedOf, type ItemRow, whyOf, wentOf } from './factory-store.ts'

// A working item's claim of done, as its worktree has it (st): null when it is the candidate (a document handed in;
// commits ahead and a clean tree), else the defect it is sent back with.
// A code item claimed done already (factory_already) with no commits: only a dirty tree is a defect.
export const defectOf = (
  r: Pick<ItemRow, 'done' | 'doc' | 'already'>,
  st: Pick<Result<'workspace.status'>, 'ahead' | 'dirty'>,
): string | null => {
  if (isDoc(r)) return r.doc ? null : 'no result document'
  if (!st.ahead && !r.already) return 'no commits on the branch'
  return (st.ahead ? st.dirty === 0 : !st.dirty) ? null : `${st.dirty} uncommitted change(s)`
}

// The round's verdict against the worktree now (st): void if it moved since the review began (a document's cannot
// change); a pass gets the PR (pr: stopsPush first) or, a document, is delivered; a fail goes back to the
// builder with what failed.
export const settleOf = (
  r: Pick<ItemRow, 'done'>,
  v: FactoryVerdict,
  st: Pick<Result<'workspace.status'>, 'head' | 'dirty'>,
):
  | { to: 'park'; reason: FactoryWhy }
  | { to: 'deliver' }
  | { to: 'pr' }
  | { to: 'fail'; failed: FactoryVerdict['criteria']; what: FactoryWhy } => {
  if (!isDoc(r) && ((st.head?.sha ?? null) !== v.sha || st.dirty))
    return { to: 'park', reason: because('worktreeMoved', {}) }
  if (v.pass) return { to: isDoc(r) ? 'deliver' : 'pr' }
  const failed = v.criteria.filter((x) => !x.pass)
  return { to: 'fail', failed, what: because('reviewFailed', { ids: failed.map((x) => x.id).join(', ') }) }
}

// Whether a reviewed change of protected paths (touched's) is the human's before its push: a pushed branch runs its own
// CI files with the repository's secrets, and an unlisted diff may hold one. Any other waits for them before its merge.
const CI_FILES = [
  '.github/',
  '.gitlab-ci.yml',
  '.gitlab/',
  '.circleci/',
  '.buildkite/',
  '.travis.yml',
  'Jenkinsfile',
  'azure-pipelines.yml',
  'bitbucket-pipelines.yml',
]
export const stopsPush = (hit: FactoryWhy) =>
  hit.code !== 'protected'
  || String(hit.args.paths)
    .split(', ')
    .some((p) => CI_FILES.some((x) => p.startsWith(x)))

// A file a reviewer names: a path (at least one /) with an extension, its line if given (src/a.ts:12). No / is no ref
// (e.g., JSON.parse, example.com, 0.9.x).
const REF = /[\w.@-]+(?:\/[\w.@-]+)+\.[A-Za-z]\w{0,7}(?::\d+)?/g
// Evidence with no file named, as compared: lowercased, whitespace collapsed, hex runs (a sha) and digits out.
const plain = (t: string) =>
  t
    .toLowerCase()
    .replace(/[0-9a-f]{7,}/g, '')
    .replace(/\d+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
// A review loop that does not converge on its builder (vs: the verdicts of its rounds, in round order, a seat's each):
// one criterion failed in each of the last k rounds, each time with new evidence: a file or a line (REF, in that
// criterion's own evidence) no earlier round named for it; when neither names one, text (plain) no earlier round gave.
// Reworded evidence on the same file and line is a plain retry (retryLeft). rounds: the run of such rounds; evidence:
// theirs. null: none diverges.
export const divergeOf = (
  vs: {
    round: number
    criteria: Pick<FactoryVerdict['criteria'][number], 'id' | 'pass' | 'evidence'>[]
  }[],
  k = 3,
): { id: string; rounds: number; evidence: string[] } | null => {
  const rounds = [...new Set(vs.map((v) => v.round))],
    last = rounds.at(-1)
  const failsOf = (n: number | undefined, id?: string) =>
    vs
      .filter((v) => v.round === n)
      .flatMap((v) => v.criteria.filter((x) => !x.pass && (id === undefined || x.id === id)))
  for (const id of new Set(failsOf(last).map((x) => x.id))) {
    const ev = (n: number) => failsOf(n, id).map((x) => x.evidence.replace(/\s+/g, ' ').trim())
    const refs = (n: number) => ev(n).flatMap((t) => t.match(REF) ?? [])
    // new: a ref no earlier round named; when neither names one, a text no earlier round gave
    const fresh = (i: number) => {
      const now = refs(rounds[i]!),
        before = rounds.slice(0, i).flatMap(refs)
      if (now.length || before.length) return now.some((x) => !before.includes(x))
      const seen = new Set(rounds.slice(0, i).flatMap((x) => ev(x).map(plain)))
      return ev(rounds[i]!).some((e) => !seen.has(plain(e)))
    }
    let n = 0
    for (let i = rounds.length - 1; i >= 0 && ev(rounds[i]!).length && fresh(i); i--) n++
    if (n >= k) return { id, rounds: n, evidence: rounds.slice(-n).map((x) => ev(x).join('; ')) }
  }
  return null
}

// The criterion that failed the most of a run's last rounds (vs: its verdicts, in round order), one after another, by
// its text; null: none failed two.
export const repeatOf = (
  vs: { round: number; criteria: Pick<FactoryCriterion, 'id' | 'text' | 'pass'>[] }[],
): { id: string; n: number } | null => {
  const rounds = [...new Set(vs.map((v) => v.round))].reverse(),
    failed = (n: number | undefined) =>
      vs.filter((v) => v.round === n).flatMap((v) => v.criteria.filter((x) => !x.pass))
  let top: { id: string; n: number } | null = null
  for (const c of failed(rounds[0])) {
    const end = rounds.findIndex((x) => !failed(x).some((f) => f.text === c.text)),
      n = end < 0 ? rounds.length : end
    if (n > (top?.n ?? 1)) top = { id: c.id, n }
  }
  return top
}

// The criteria that a claim of the commit sha failed already (vs: its last round's verdicts) and that are still asked:
// a review again would judge the same work by the same words. null: it is new work, or what failed is dropped.
export const failedSame = (
  vs: { sha: string | null; criteria: Pick<FactoryCriterion, 'id' | 'text' | 'pass'>[] }[],
  sha: string | null,
  dropped: readonly string[],
): string[] | null => {
  const ids = vs
    .filter((v) => sha !== null && v.sha === sha)
    .flatMap((v) => v.criteria.filter((x) => !x.pass && !dropped.includes(x.text)).map((x) => x.id))
  return ids.length ? ids : null
}

// The rounds of a run (vs: its verdicts, in round order) that failed: a seat's no fails its round.
export const failedRounds = (vs: { round: number; criteria: Pick<FactoryCriterion, 'pass'>[] }[]) =>
  new Set(vs.filter((v) => v.criteria.some((x) => !x.pass)).map((v) => v.round)).size
// From this many failed rounds on, a reviewer judges what changed, not the whole work again.
const NARROW = 2
// What a reviewer (by: its seat's agent now) judges once the run failed NARROW rounds: the work since its own last
// verdict (sha), with each finding given from then on, any seat's, on a criterion still asked. null: it judges the whole
// work: too early, nothing found or changed since (a document's commit never does: doc), or this agent never judged at
// this seat.
export const sinceOwn = (
  vs: (Pick<VerdictRow, 'round' | 'seat' | 'sha' | 'agent'> & { criteria: FactoryCriterion[] })[],
  r: Pick<ItemRow, 'round' | 'seat' | 'sha' | 'criteria'>,
  by: string | null | undefined,
  doc = false,
): { sha: string; found: FactoryCriterion[] } | null => {
  const before = vs.filter((v) => v.round < r.round),
    own = before.findLast((v) => v.seat === r.seat && v.agent === by)
  if (!own || failedRounds(before) < NARROW || (!doc && (!own.sha || own.sha === r.sha))) return null
  const asked = (JSON.parse(r.criteria ?? '[]') as { id: string }[]).map((x) => x.id),
    found = before
      .filter((v) => v.round >= own.round)
      .flatMap((v) => v.criteria.filter((x) => !x.pass && asked.includes(x.id)))
  return found.length ? { sha: own.sha ?? '', found } : null
}

// The seat whose pass is the round's: an earlier seat's is not every reviewer's (a human resolve past a later seat).
export const lastSeat = (r: Parameters<typeof seatsOf>[0], c: FactoryConfig) => Math.max(0, seatsOf(r, c) - 1)
// Whether the verdict (the round's last seat's) passes this commit.
export const reviewPassed = (sha: string | null, iv: Pick<FactoryVerdict, 'pass' | 'sha'> | undefined) =>
  !!sha && !!iv?.pass && iv.sha === sha
// How its run went, for its path (protocol.ts pathMarks). verdictOf: its run's latest, of a round and a seat when given.
export const wentSo = (
  r: Parameters<typeof seatsOf>[0] & Pick<ItemRow, 'done' | 'sha' | 'round' | 'check_out' | 'why' | 'went'>,
  c: FactoryConfig,
  verdictOf: (round?: number, seat?: number) => Pick<FactoryVerdict, 'pass' | 'sha'> | undefined,
): Went & { said: Said } => {
  const v = verdictOf(),
    checkFailed = whyOf(r.why)?.code === 'checkFailed'
  return {
    verdict: v?.pass ?? null,
    checkFailed,
    said: {
      check: r.check_out !== null || (checkFailed ? false : null),
      review:
        reviewPassed(r.sha, verdictOf(r.round, lastSeat(r, c))) || (v && !v.pass && v.sha === r.sha ? false : null),
      own: Object.entries(wentOf(r.went)).flatMap(([k, x]) => (x.sha && x.sha === r.sha ? [k] : [])),
    },
  }
}
// The test files a check's failed step names as failed, each with its `(fail)` lines: bun test's, under the file's
// `path.test.ts:` header, read till the repeat block of a long run (`N tests failed:`) or the summary. Any doubt is an
// ordinary failure, none (the check reruns nothing, runCheck): a `(fail)` under no test header (any other unindented
// line that ends in `:` ends one), an odd path, no summary or one whose ` N fail` is not the count of `(fail)` lines,
// an ` N error` (a file that did not load), an unhandled error, a bail.
export function failedFiles(out: string): { file: string; fails: string[] }[] {
  const files = new Map<string, string[]>()
  let file: string | undefined,
    n = 0
  for (const l of out.split('\n')) {
    if (/^\d+ tests? (?:failed|skipped|todo):?$/.test(l) || /^ \d+ (?:pass|fail)$/.test(l)) break
    if (/^\S.*:$/.test(l)) {
      const h = /^(.+[._](?:test|spec)\.[cm]?[jt]sx?):$/.exec(l)
      file = h && /^[\w./@+][\w./@+-]*$/.test(h[1]!) ? h[1] : undefined
    } else if (l.startsWith('(fail)')) {
      n++
      if (!file) return []
      files.set(file, [...(files.get(file) ?? []), l])
    }
  }
  const sums = [...out.matchAll(/^\s*(\d+) fail$/gm)]
  if (!n || !sums.length || sums.reduce((k, m) => k + Number(m[1]), 0) !== n) return []
  if ([...out.matchAll(/^\s*(\d+) errors?$/gm)].some((m) => Number(m[1]) > 0)) return []
  if (/Unhandled error|\bbailed out\b/i.test(out)) return []
  return [...files].map(([file, fails]) => ({ file, fails }))
}
// What the reviewer judges: the task's own criteria (else the task itself), its kind's own ([factory.kinds]), and two
// that always hold for its done (doc: a document). ids c1, c2, ...
export const criteriaOf = (
  own: string[],
  kind: FactoryKind = 'code',
  extra: string[] = [],
  doc = kind !== 'code',
): { id: string; text: string }[] =>
  [
    ...(own.length ? own : ['the task in the prompt is done']),
    ...extra,
    ...(!doc
      ? [
          'tests and checks are not weakened (no stubs, skips, return true)',
          'changes stay within the task (Out of scope untouched)',
        ]
      : [
          'its conclusions rest on sources or data, not on assumptions',
          "it answers the task's question, and nothing outside the task",
        ]),
  ].map((text, i) => ({ id: `c${i + 1}`, text }))
// The task's own criteria as its ticket has them (an FP-<n>'s: its own text's), and as the human changed them for the run.
type Asked = Pick<ItemRow, 'acceptance' | 'prompt' | 'amended' | 'dropped_criteria'>
const writtenOf = (r: Asked): string[] => (r.acceptance ? JSON.parse(r.acceptance) : acceptanceOf(r.prompt))
const idOf = (n: number) => `c${n + 1}`
export const ownOf = (r: Asked) => {
  const xs = amendedOf(r.amended)
  return writtenOf(r).map((text, n) => xs.findLast((x) => x.id === idOf(n))?.to ?? text)
}
// Those a review still asks, with their ids there (criteriaOf): what the human may change.
export const ownAsked = (r: Asked) =>
  ownOf(r)
    .map((text, n) => ({ id: idOf(n), text }))
    .filter((x) => !droppedOf(r.dropped_criteria).includes(x.text))
// Where the two differ.
export const amendsOf = (r: Asked) => {
  const now = ownOf(r)
  return writtenOf(r).flatMap((from, n) => (now[n] === from ? [] : [{ id: idOf(n), from, to: now[n]! }]))
}
// The texts that a review asked in the run and asks no more: dropped, or changed.
export const goneOf = (r: Asked) => {
  const now = ownAsked(r).map((x) => x.text)
  return [...droppedOf(r.dropped_criteria), ...amendedOf(r.amended).map((x) => x.from)].filter((x) => !now.includes(x))
}
// One of the two criteria that always hold for the item's done: never disputed, never dropped (6b).
export const fixedCriterion = (r: Pick<ItemRow, 'kind' | 'done'>, text: string) =>
  criteriaOf([], r.kind, [], isDoc(r))
    .slice(-2)
    .some((x) => x.text === text)
// A factory_verdict's criteria checked against those asked (want), in their order: each once, evidence on a pass,
// redacted (stored as the chat's events are: shown, indexed and sent out). Its notes too. Errors go back to the tool.
export function checkCriteria(
  want: { id: string; text: string }[],
  p: Pick<Params<'factory.verdict'>, 'criteria'>,
  redact: (s: string) => string,
): FactoryCriterion[] {
  const seen = new Map<string, FactoryCriterion>()
  for (const o of p.criteria) {
    const w = want.find((y) => y.id === o.id)
    if (!w) throw new Error(`factory_verdict: no criterion ${o.id}`)
    if (seen.has(o.id)) throw new Error(`factory_verdict: criterion ${o.id} given twice`)
    const evidence = o.evidence ? redact(o.evidence.trim()) : ''
    if (o.pass && !evidence) throw new Error(`factory_verdict: criterion ${o.id} passes without evidence`)
    seen.set(o.id, { id: o.id, text: w.text, pass: o.pass, evidence })
  }
  const missing = want.filter((y) => !seen.has(y.id)).map((y) => y.id)
  if (missing.length) throw new Error(`factory_verdict: missing criteria ${missing.join(', ')}`)
  return want.map((y) => seen.get(y.id)!)
}
export const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ')
export const criteriaTable = (cs: Pick<FactoryCriterion, 'pass' | 'text' | 'evidence'>[]) => [
  '| | Criterion | Evidence |',
  '|---|---|---|',
  ...cs.map((c) => `| ${c.pass ? 'pass' : 'FAIL'} | ${cell(c.text)} | ${cell(c.evidence)} |`),
]
export const tableOf = (v: FactoryVerdict) =>
  [
    `duckdock factory review, round ${v.round} at ${v.sha ?? '?'}: ${v.pass ? 'all criteria pass' : 'failed'}`,
    '',
    ...criteriaTable(v.criteria),
    ...(v.notes.trim() ? ['', v.notes.trim()] : []),
  ].join('\n')
