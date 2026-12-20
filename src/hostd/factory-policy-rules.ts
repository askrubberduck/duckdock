// The line's rules and limits, without I/O: an item's class, seats, risk, race and bounds, and what the rules make of it.
import { AGENT_TRAITS } from '../agents.ts'
import { sha256 } from '../kit.ts'
import {
  seatsFor,
  type Standing,
  type LineFacts,
  FACTORY_CLASSES,
  type WhenFacts,
  FACTORY_CLASS,
  type AgentKind,
  type AgentConfig,
  classLimits,
  type FactoryWhy,
  because,
  FACTORY_LOOP,
  type FactoryLogCode,
  type FactoryRule,
  type Holds,
  readWhen,
  readsWork,
  readsDiff,
  readsTicket,
  isAfterMerge,
  FACTORY_PROTECTED,
  FACTORY_PROTECTED_CLASS,
} from '../protocol.ts'
import { type FactoryConfig, isDoc, FP } from './factory-policy.ts'
import { type ItemRow, diffOf, wentOf, keysOf } from './factory-store.ts'

// How many reviewers pass the item in turn: its class's, a document's at least one, plus its risk (risksOf, kept at its
// highest). Never fewer than the class's; a class with none stays unreviewed.
export const seatsOf = (r: Own & Pick<ItemRow, 'risk' | 'done'>, c: FactoryConfig) =>
  ((n) => n && n + r.risk)(seatsFor(limitsOf(r, c).reviewers, isDoc(r)))
// What the line and the rules read of an item: a ticket's that is not on the line has them too (factory.line).
export type Reads = Own
  & Pick<
    ItemRow,
    | keyof Standing
    | 'key'
    | 'hold'
    | 'kind'
    | 'done'
    | 'source'
    | 'labels'
    | 'parent'
    | 'priority'
    | 'class_by'
    | 'risk'
    | 'plan'
    | 'diff'
    | 'went'
    | 'rules'
  >
// What its own line is made of (protocol.ts walkOf). plan: a class with one till it builds, then whether it got one.
export const lineFacts = (r: Reads, c: FactoryConfig | null): LineFacts => ({
  doc: isDoc(r),
  plan: !!r.plan || (!r.step && !r.end && !!FACTORY_CLASSES[r.class ?? '']?.plan),
  reviewers: c ? seatsOf(r, c) : 0,
  check: !!c?.check?.length,
  merge: !!c?.merge,
  about: whenFacts(r),
})
// What a step's when reads of it (protocol/factory-when.ts).
const whenFacts = (r: Reads): WhenFacts => {
  const diff = diffOf(r.diff),
    went = wentOf(r.went)
  return {
    kind: r.kind,
    class: r.class ?? FACTORY_CLASS,
    source: r.source,
    labels: keysOf(r.labels),
    parent: r.parent,
    priority: r.priority,
    touches: (g) => !!diff?.paths.some((p) => new Bun.Glob(g).match(p)),
    lines: diff?.lines ?? null,
    steps: Object.fromEntries(Object.entries(went).map(([k, x]) => [k, x.outcome])),
    facts: Object.assign({}, ...Object.values(went).map((x) => x.facts)), // of two with one name, the later step's
    yet: { diff: !isDoc(r) },
  }
}
// The risk signals' bounds: a diff of more lines, an escape in its last days.
export const RISK = { lines: 500, escapeMs: 30 * 86_400_000 }
// A path's area: its directory; a file at the root is its own.
const areaOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : path)
// A review round's risk signals, a seat each: a protected path (or a diff git could not list) its class did not already
// rise for (raiseClass), a diff over RISK.lines, an area an escape of the last RISK.escapeMs touched, a run whose review
// loop diverged.
export const risksOf = (x: {
  hit: 'protected' | 'unlisted' | null
  lines: number
  paths: string[]
  escaped: string[]
  diverged: boolean
}) => {
  const hot = new Set(x.escaped.map(areaOf))
  return [
    x.hit ?? false,
    x.lines > RISK.lines && `${x.lines} lines`,
    x.paths.some((p) => hot.has(areaOf(p))) && 'escape',
    x.diverged && 'diverged',
  ].filter((s) => s !== false)
}
// A race (the human, 2026-12-17): a share of the code items of a class with race (light, standard) builds twice, its builder (first) and a
// twin of the row's other family, each in its own worktree; the first to pass review wins (factory-race.ts raced). The
// share is by a hash of the key, so a key is sampled or not for good. The rival: the first entry of the class's row
// (builderModels) of another family that fit takes (on, not out, in the human's bounds). Inside the week cap: the
// twin's class limit fits in what the week has left. A class with no reviewers never races: its claim goes to its PR at
// once, with no pass to race to. null: no race.
export const RACE = { share: 0.1 }
export const raceOf = (x: {
  key: string
  cls: string | null
  doc: boolean
  seats: number
  first: AgentKind
  row: AgentConfig[] | null
  fit: (e: AgentConfig) => AgentConfig | null
  week: { cap: number | false; spent: () => number; usd: number }
}): AgentConfig | null => {
  if (x.doc || !x.seats || !FACTORY_CLASSES[x.cls ?? FACTORY_CLASS]?.race) return null
  if (parseInt(sha256(x.key).slice(0, 8), 16) / 2 ** 32 >= RACE.share) return null
  const family = AGENT_TRAITS[x.first].anthropic,
    rival = (x.row ?? []).flatMap((e) => (AGENT_TRAITS[e.agent].anthropic === family ? [] : (x.fit(e) ?? [])))[0]
  return rival && overWeek(x.week) === null ? rival : null
}
// The entry seat n takes: order's entries not out (out: by index), in turn, n past their count starting over; null:
// none in, the item waits.
export const seatOf = <E>(order: E[], n: number, out: boolean[]) => {
  const free = order.filter((_, i) => !out[i])
  return free.length ? free[n % free.length]! : null
}
// The agent a seat's entry e stands in for: the one seat n takes with none out, when that one is out and e is another
// agent; else null.
export const fallbackOf = <A>(order: { agent: A }[], n: number, out: boolean[], e: { agent: A }) => {
  const k = n % order.length
  return out[k] && order[k]!.agent !== e.agent ? order[k]!.agent : null
}
// An item's limits by its class (none yet: the default's): max_usd and max_turns, the rules' own, cap them, and
// reviewers stands in place of the class's count.
type Own = Pick<ItemRow, 'class' | 'max_usd' | 'max_turns' | 'reviewers'>
export const limitsOf = (r: Own, c: FactoryConfig) => {
  const k = classLimits(r.class ?? FACTORY_CLASS, c)
  return {
    ...k,
    maxUsd: Math.min(k.maxUsd, r.max_usd ?? Infinity),
    maxTurns: Math.min(k.maxTurns, r.max_turns ?? Infinity),
    reviewers: r.reviewers ?? k.reviewers,
  }
}
// The item's limits as counted so far (its class's, under a rule's): a park reason, else null; stall only for the
// builder's turns.
export const overOf = (
  r: Own & Pick<ItemRow, 'turns' | 'cost_usd'>,
  c: FactoryConfig | null,
  stall?: number,
): FactoryWhy | null => {
  if (!c) return because('noSettings', {})
  const { maxTurns: turns, maxUsd: usd } = limitsOf(r, c)
  return r.turns >= turns
    ? because('turns', { n: turns })
    : r.cost_usd > usd
      ? because('usd', { usd })
      : stall !== undefined && stall >= FACTORY_LOOP.stallTurns
        ? because('stall', { n: stall })
        : null
}

// The limits that overOf parks for.
export const OVER: ReadonlySet<string | null> = new Set<FactoryLogCode>(['turns', 'usd', 'stall'])

// A defect, a failed check, review or acceptance goes back to the builder while the item has a retry left; past
// them, to the human.
export const retryLeft = (r: Pick<ItemRow, 'attempts'>) => r.attempts < FACTORY_LOOP.retries

// The rules of a started item: its project's as its run started.
export const rulesIn = (r: Pick<ItemRow, 'rules'>): FactoryRule[] => (r.rules ? JSON.parse(r.rules) : [])
// What the project's rules ([[factory.rules]]) say of an item, read in their order. set: a later one's word over an
// earlier one's; class: never over the human's, nor down from a protected path's. go: the last one that lets a proposal go (its
// 1-based number); one that says what a ticket is not does not match an item with no ticket. gate: as the item goes on
// the line, by the rules of now, where a rule that reads the work says nothing; on a started one, by its own (rulesIn),
// where a rule that reads the diff waits for a commit. rules: what each one's when says.
export const rulesOn = (r: Reads, c: FactoryConfig | null, gate: boolean) => {
  const about = whenFacts(r),
    f = { ...about, yet: { ...about.yet, class: mayRise(r, c).classes } },
    set: RuleSet = {},
    mine = r.class_by === 'human',
    rules: (Holds & { rule: FactoryRule })[] = []
  let go: number | null = null
  for (const [i, x] of (gate ? (c?.rules ?? []) : rulesIn(r)).entries()) {
    const is = readWhen(x.when, f),
      // one that holds gives its set now: a raise to come takes nothing back
      { now, ...w } = is.now ? readWhen(x.when, { ...f, yet: { ...f.yet, class: [] } }) : is,
      late = gate ? readsWork(x.when) : !r.diff && readsDiff(x.when),
      bare = x.go && FP.test(r.key) && readsTicket(x.when?.not)
    rules.push({ rule: x, ...(w.is !== 'yes' ? w : bare ? { is: 'no', keys: ['not'] } : late ? { is: 'unknown' } : w) })
    if (late || bare || !now) continue
    Object.assign(set, x.set)
    if (x.set?.class && !mine) {
      f.class = x.set.class
      f.yet.class = f.yet.class.filter((k) => above(k, f.class))
    }
    if (x.go) go = i + 1
  }
  if (mine || (r.class_by === 'protected' && !above(set.class, r.class))) delete set.class
  return { set, go, rules }
}
// An item as the rules (rulesOn's set) set it on the line, each time anew: none, its class's limits again.
export const ruledOf = <R extends Reads>(r: R, set: RuleSet): R => ({
  ...r,
  ...(set.class && { class: set.class }),
  max_usd: set.maxUsd ?? null,
  max_turns: set.maxTurns ?? null,
  reviewers: set.reviewers ?? null,
})
type RuleSet = NonNullable<FactoryRule['set']>
// A class over another; none set yet: under every one.
const above = (to: string | undefined, from: string | null) =>
  to !== undefined
  && ((order) => order.indexOf(to) > (from === null ? -1 : order.indexOf(from)))(Object.keys(FACTORY_CLASSES))
// What the raises of the commits to come may give an item: the classes over its own, never over the human's, and
// whether one may bring a reviewer. None once its code is merged or it ended.
export const mayRise = (r: Reads, c: FactoryConfig | null) => {
  if (!c || r.end || (r.step && isAfterMerge(r.step))) return { classes: [], seats: false }
  const sets = (r.step ? rulesIn(r) : (c.rules ?? [])).flatMap((x) => x.set ?? []),
    guarded = !isDoc(r) && !!(c.protected ?? FACTORY_PROTECTED).length,
    classes = [...(guarded ? [FACTORY_PROTECTED_CLASS] : []), ...sets.flatMap((x) => x.class ?? [])].filter(
      (k) => r.class_by !== 'human' && above(k, r.class ?? FACTORY_CLASS),
    )
  return {
    classes,
    seats: [...sets.map((x) => x.reviewers ?? 0), ...classes.map((k) => classLimits(k).reviewers)].some(
      (n) => seatsFor(n, isDoc(r)) > 0,
    ),
  }
}
// What a raise changes on a started item (to: the rules' by default): its class and its reviewers go up, never down.
export const raiseOf = (r: ItemRow, c: FactoryConfig, to: RuleSet = rulesOn(r, c, false).set) => {
  const cls = r.class_by !== 'human' && above(to.class, r.class) ? to.class! : null,
    next = { ...r, ...(cls && { class: cls }) },
    n = Math.max(limitsOf(r, c).reviewers, to.reviewers ?? (cls ? classLimits(cls).reviewers : 0))
  return { ...(cls && { class: cls }), ...(n !== limitsOf(next, c).reviewers && { reviewers: n }) }
}
// Whether a rule lets a proposal go (rule: its number, rulesOn's go): within the week's cap (weekSpent: the week's spent
// of the runs let go, read only when the cap counts) and unless the autopass is paused; else why it waits.
export const autopassOf = (
  r: Reads,
  c: FactoryConfig | null,
  paused: boolean,
  weekSpent: () => number,
): { rule: number } | { why: FactoryWhy } => {
  const { go } = rulesOn(r, c, true)
  if (!c || go === null) return { why: because('noRule', {}) }
  if (paused) return { why: because('autopassPaused', {}) }
  const spent = overWeek({ cap: c.weekUsd, spent: weekSpent, usd: goUsd(r, c) })
  return spent === null
    ? { rule: go }
    : { why: because('weekCap', { spent: +spent.toFixed(2), cap: c.weekUsd as number }) }
}
// What an item may spend once it is let go: its class's limit, under the rules' own; a class that a rule set goes with
// its rule, as at the start.
export const goUsd = (r: Reads, c: FactoryConfig) => {
  const own = r.class_by === 'rule' ? { ...r, class: null, class_by: null } : r
  return limitsOf(ruledOf(own, rulesOn(own, c, true).set), c).maxUsd
}
// The week cap on work that goes on without the human, counted by what that work may spend (the human, 2026-12-19): the
// week's dollars so far where it would pass the cap, else null. cap false: none.
export const overWeek = (w: { cap: number | false; spent: () => number; usd: number }) => {
  if (w.cap === false) return null
  const spent = w.spent()
  return spent + w.usd > w.cap ? spent : null
}
