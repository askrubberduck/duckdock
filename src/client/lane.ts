// The ticket lane, as both clients read a factory item: its stage pips (the ticket page's and the queue's), its place
// in the queue (lanes in order: needs you, running, queued, blocked, held, done) and one sentence of where it stands.
import { kindName, t, tn } from '../i18n/index.ts'
import { asProjectId } from '../ids.ts'
import {
  AFTER_MERGE,
  type AgentKind,
  type AskOption,
  DECIDE_QUESTIONS,
  type DecideQuestion,
  ENDS,
  factoryClasses,
  FACTORY_DEFAULTS,
  type FactoryDecision,
  type FactoryHalt,
  type FactoryItem,
  type FactoryLog,
  type FactoryNext,
  type FactoryMetrics,
  type FactoryReview,
  type FactorySettings,
  type FactoryState,
  type FactoryVerdict,
  GATE,
  HELD,
  landed,
  OFF_LINE,
  type ProjectId,
  type PullRequest,
  queueOf,
  rankThen,
  RUNNING,
  STARTED,
  type Result,
  type TodoItem,
  RECIPE_RUNNING,
} from '../protocol.ts'
import { acceptanceOf, type Ticket, type TicketView } from '../tickets-shared.ts'
import { BLOCKED_GLYPH, fmtTime, REVIEW_ROLE, REWORK_GLYPH, type Role } from './look.ts'
import { ago, state } from './store.ts'
import { heldOf } from './system.ts'
import type { Card, WorkWs } from './work.ts'

// The line's stations in order; a pip each: d done, c current, w current and waiting for you, x failed, h held
// (its window open), "" ahead.
export const STAGES = ['in', 'build', 'check', 'reviewers', 'review', 'pr', 'merge', 'release'] as const
export type Pip = 'd' | 'c' | 'w' | 'x' | 'h' | ''
// Where each state stands: the station it is at (c), the ones before it done; null: all done.
const AT: Partial<Record<FactoryItem['state'], number>> = {
  proposed: 0,
  deferred: 0,
  queued: 1,
  working: 1,
  'waiting-human': 1,
  claimed: 2,
  reviewing: 3,
  delivered: 4,
  pr: 5,
  closed: 5,
  merged: 7,
  escaped: 7,
}
export function pipsOf(i: FactoryItem): Pip[] {
  if (i.state === 'dropped' || (i.state === 'queued' && i.blocked)) return STAGES.map(() => '')
  const at = i.state === 'kept' || i.state === 'accepted' || i.state === 'applied' ? STAGES.length : AT[i.state]!
  const ps = STAGES.map((_, n): Pip => (n < at ? 'd' : n === at && i.state !== 'queued' ? 'c' : ''))
  if (ps[at] === 'c' && needsHuman(i)) ps[at] = 'w'
  if (i.state === 'merged') ps[at] = 'h'
  if (i.state === 'closed' || i.state === 'escaped') ps[at] = 'x'
  if (i.verdict && !i.verdict.pass && at < 3) ps[3] = 'x' // its latest review failed: built again, or waiting
  return ps
}
// Their glyphs, every client's.
export const PIP_GLYPH: Record<Pip, string> = { d: '●', c: '◉', w: '!', x: '●', h: '◐', '': '○' }
// Their colours, every client's: done and ahead dim, current ok, waiting for you the accent, failed err, held merged's.
// As the design's (factory-motion PIPC): done green, the current the foreground (bold: PIP_BOLD), waiting for you accent
// (bold), failed red, held muted; ahead muted too, not the design's faint: the TUI's faint is under the glyphs' contrast
// floor on its grounds (APCA Lc 30).
export const PIP_ROLE: Record<Pip, Role> = { d: 'ok', c: 'text', w: 'accent', x: 'err', h: 'dim', '': 'dim' }
export const PIP_BOLD: Record<Pip, boolean> = { d: false, c: true, w: true, x: false, h: false, '': false }
const pipLook = (p: Pip) => ({ glyph: PIP_GLYPH[p], role: PIP_ROLE[p] })
// A station's look by its mark: its pip's, or f, ahead of the path: ◌ (dashed).
export const STATION_LOOK: Record<Station['mark'], { glyph: string; role: Role }> = {
  d: pipLook('d'),
  c: pipLook('c'),
  w: pipLook('w'),
  x: pipLook('x'),
  h: pipLook('h'),
  f: { glyph: '◌', role: PIP_ROLE[''] },
}
export const pipText = (i: FactoryItem) =>
  pipsOf(i)
    .map((p) => PIP_GLYPH[p])
    .join('')

// Its title: the prompt's first line (draftOf's "KEY: title"), its key off.
export const titleOf = (i: FactoryItem) => {
  const l = i.prompt.split('\n', 1)[0]!.trim()
  return l.startsWith(`${i.key}: `) ? l.slice(i.key.length + 2) : l
}

// Waits for the human: what needOf says it owes (an answered question no more), a To PR under way or not.
export const needsHuman = (i: FactoryItem) => !!needOf({ ...i, busy: undefined })
// A host's Factory counts, as its screen lists them: Needs you (lost admissions, proposed lessons, pending decisions,
// items waiting) and the Gate; the sidebar's while the screen is closed.
export const factoryCounts = (r: Result<'factory.list'>) => ({
  needs:
    Object.values(r.admission ?? {}).filter((a) => a.lost).length
    + (r.lessons ?? []).length
    + (r.decisions ?? []).filter((d) => d.pending).length
    + r.items.filter(needsHuman).length,
  gate: r.items.filter((i) => GATE.includes(i.state)).length,
})

// The line's numbers over every project shown (the app's Line header, the TUI's status line). usdPerKept: the closed
// runs' dollars over kept; by: the moves in the metrics' days decided by the decide model, the product, the human;
// trend: by day, oldest first, the line's $/result, fpy and the human's minutes (null: no runs kept, none merged).
// wip: the slots held over the hosts, of their caps summed (null: a host has none); live: the matters open (factory.list decisions); merge, release: a project
// has the rule on.
export function lineStats(lists: Result<'factory.list'>[], metrics: FactoryMetrics[], now = Date.now()) {
  const sum = (f: (m: FactoryMetrics) => number) => metrics.reduce((n, m) => n + f(m), 0)
  const kept = sum((m) => m.closed.kept),
    usd = sum((m) => m.daily.reduce((t, d) => t + d.usd, 0)),
    fpy = { k: sum((m) => m.fpy.k), n: sum((m) => m.fpy.n) }
  // A day's sums over the projects, their series aligned on today.
  const len = Math.max(0, ...metrics.map((m) => m.daily.length))
  const days = Array.from({ length: len }, (_, d) =>
    metrics.reduce(
      (t, m) => {
        const x = m.daily[d - len + m.daily.length]
        return x
          ? { kept: t.kept + x.kept, usd: t.usd + x.usd, k: t.k + x.fpy.k, n: t.n + x.fpy.n, min: t.min + x.humanMin }
          : t
      },
      { kept: 0, usd: 0, k: 0, n: 0, min: 0 },
    ),
  )
  const n = Math.ceil(metrics[0]?.days ?? 7),
    since = now - (metrics[0]?.days ?? 7) * 86_400_000,
    by = { decide: 0, product: 0, human: 0 },
    byDay = days.map(() => ({ decide: 0, product: 0, human: 0 }))
  for (const l of lists.flatMap((r) => r.log))
    if (l.ts >= since && l.by) {
      const k = l.by.startsWith('decide:')
        ? 'decide'
        : l.by.startsWith('product:')
          ? 'product'
          : l.by === 'the human'
            ? 'human'
            : null
      if (!k) continue
      by[k]++
      // its day as hostd's daily (factory-metrics.ts): from since, a day each, the last one open; aligned on today
      const d = byDay[Math.min(n - 1, Math.floor((l.ts - since) / 86_400_000)) - n + len]
      if (d) d[k]++
    }
  // autonomy: the moves decided without the human, of all decided (null: none decided)
  const auto = (b: typeof by) => {
    const n = b.decide + b.product + b.human
    return n ? (b.decide + b.product) / n : null
  }
  const conf = lists.flatMap((r) => Object.values(r.configured))
  return {
    usdPerKept: kept ? usd / kept : null,
    fpy: fpy.n ? fpy.k / fpy.n : null,
    humanMin: sum((m) => m.humanMin),
    by,
    autonomy: auto(by),
    wip: {
      n: lists.reduce((n, r) => n + heldOf(r.slots), 0),
      max: lists.every((r) => r.slots.wip != null) ? lists.reduce((n, r) => n + (r.slots.wip ?? 0), 0) : null,
    },
    live: new Set(lists.flatMap((r) => (r.decisions ?? []).map((d) => `${d.project}/${d.key}/${d.matter}`))).size,
    merge: conf.some((c) => !!c.merge),
    release: conf.some((c) => !!c.release),
    merged: sum((m) => m.inWindow),
    kept,
    escaped: sum((m) => m.closed.escaped),
    blocked: lists.reduce((n, r) => n + r.items.filter((i) => i.blocked).length, 0),
    needs: lists.reduce((n, r) => n + factoryCounts(r).needs, 0),
    stopped: lists.reduce((n, r) => n + new Set([...Object.keys(r.halted), ...r.paused]).size, 0), // halted or paused
    projects: lists.reduce((n, r) => n + lineProjects(r).length, 0),
    running: lists.reduce((n, r) => n + r.items.filter((i) => RUNNING.includes(i.state)).length, 0),
    // over the hosts: the first one's key, else none can start on one (full), else empty
    next: lists.reduce<FactoryNext>(
      (a, r) => (typeof a === 'object' ? a : typeof r.next === 'object' || r.next === 'full' ? r.next : a),
      'empty',
    ),
    halt: lists
      .flatMap((r) => Object.values(r.halted))
      .reduce<FactoryHalt | null>((a, h) => (a && a.at >= h.at ? a : h), null), // the newest
    trend: {
      usd: days.map((d) => (d.kept ? d.usd / d.kept : null)),
      fpy: days.map((d) => (d.n ? d.k / d.n : null)),
      human: days.map((d) => d.min),
      auto: byDay.map(auto),
    },
  }
}
export type LineStats = ReturnType<typeof lineStats>

// A series as a spark, a block a value from its lowest to its highest (all equal: the lowest); null a blank. range: a
// fixed scale instead, a value past it clamped.
const SPARK = '▁▂▃▄▅▆▇█'
export const spark = (v: (number | null)[], range?: [number, number]) => {
  const xs = v.filter((x) => x !== null)
  const [lo, hi] = range ?? [Math.min(...xs), Math.max(...xs)],
    span = hi - lo
  return v
    .map((x) =>
      x === null ? ' ' : SPARK[span ? Math.round(Math.max(0, Math.min(1, (x - lo) / span)) * (SPARK.length - 1)) : 0],
    )
    .join('')
}

// The projects a host's line shows: set up, with items, halted or paused.
export const lineProjects = (r: Result<'factory.list'>) => [
  ...new Set([
    ...Object.keys(r.configured).map(asProjectId),
    ...r.items.map((i) => i.project),
    ...Object.keys(r.halted).map(asProjectId),
    ...r.paused,
  ]),
]
// A halt as the line shows it: who, and when.
export const haltText = (h: FactoryHalt) => `${byText(h.by, null)} · ${fmtTime(h.at)}`
// Whether the line's merge and release rules are on, in a few words (the TUI's head, the app's Andon sign).
export const rulesText = (s: Pick<LineStats, 'merge' | 'release'>) =>
  t(
    s.merge && s.release
      ? 'factory.term.both'
      : s.merge
        ? 'factory.term.mergeOn'
        : s.release
          ? 'factory.term.releaseOn'
          : 'factory.term.none',
  )
// The line's andon over every project: running (how many items, the next start), stopped (all halted or paused: who
// halted, when), or running with some stopped. head, sub: the app's Andon sign, its line and the small one under it
// (host: the next start's, when known).
export const andon = (s: LineStats, host?: string) => {
  const stopped = s.stopped > 0 && s.stopped >= s.projects,
    n = s.next,
    name = (id: ProjectId) => state.hosts.flatMap((h) => h.projects).find((p) => p.id === id)?.name ?? id
  const next =
    typeof n === 'object'
      ? t('factory.stats.next', { key: n.key, project: name(n.project) })
      : t(n === 'full' ? 'factory.stats.full' : 'factory.stats.empty')
  const who = s.halt ? ` · ${haltText(s.halt)}` : ''
  return {
    stopped,
    head: stopped
      ? `${t('factory.stats.stopped')}${who}`
      : `${t('factory.stats.running')} · ${t('factory.stats.inWork', { n: s.running })}`,
    sub: stopped
      ? t('factory.stopRules')
      : [
          host && typeof n === 'object' ? `${next} → ${host}` : next,
          s.live && tn('factory.sign.live', s.live),
          s.stopped && t('factory.stats.nStopped', { n: s.stopped }),
          rulesText(s),
        ]
          .filter(Boolean)
          .join(' · '),
  }
}

export const LANES = ['needs', 'running', 'queued', 'blocked', 'held', 'done'] as const
export type Lane = (typeof LANES)[number]
// An escaped defect can be told (factory.escape) of a run still held: merged, or a document a role accepted, in its
// window; a kept one is past it (hostd factory.ts escape).
export const escapable = (i: FactoryItem, now = Date.now()) =>
  HELD.includes(i.state) && !!i.heldUntil && i.heldUntil > now

// [factory.merge]: a pr item takes the human's accept on its sha (factory.accept accept, M5, M6) till it has it.
export const acceptable = (i: FactoryItem, c?: FactorySettings) =>
  i.state === 'pr' && !!c?.merge && !!i.sha && i.signed !== i.sha
// A waiting-human item's To PR (factory.resolve pr): a workspace's branch of code, or of a kind done by commits.
export const toPrOk = (i: FactoryItem, c?: FactorySettings) =>
  !!i.workspace && (i.kind === 'code' || c?.kinds?.[i.kind]?.done === 'commits')
export const short = (sha: string) => sha.slice(0, 12)
// The merge's, the release's wait as its ticket's status says it (hostd's text), after where it stands.
const waits = (i: FactoryItem) =>
  [
    i.state === 'pr' && i.mergeWait && t('factory.lane.mergeWait', { wait: i.mergeWait }),
    i.state === 'pr' && i.sha && i.signed === i.sha && t('factory.acceptedAt', { sha: short(i.sha) }),
    AFTER_MERGE.includes(i.state) && i.releaseWait && t('factory.lane.releaseWait', { wait: i.releaseWait }),
  ].filter(Boolean)

export function laneOf(i: FactoryItem): Lane {
  if (needsHuman(i)) return 'needs'
  if (RUNNING.includes(i.state)) return 'running'
  if (i.state === 'queued') return i.blocked ? 'blocked' : 'queued'
  if (GATE.includes(i.state)) return 'queued'
  if (i.state === 'pr' || i.state === 'delivered' || i.state === 'merged') return 'held'
  return 'done'
}
const byRank = rankThen((i: FactoryItem) => i.createdAt)
// A project's queue (protocol.ts queueOf), as hostd starts and ranks it: where its rows move to (factory.rank).
export const queueIn = (items: FactoryItem[], project: ProjectId) =>
  queueOf(
    items.filter((x) => x.project === project),
    (x) => x.createdAt,
  )
// The place a queued item moves to, d rows up (-1) or down (1) its project's queue: the key it goes before (null:
// last); undefined: nowhere (an end, or not in the queue).
export const rankBefore = (items: FactoryItem[], i: FactoryItem, d: -1 | 1) => {
  const q = queueIn(items, i.project),
    j = q.indexOf(i)
  if (j < 0 || j + d < 0 || j + d >= q.length) return undefined
  return q[j + (d < 0 ? -1 : 2)]?.key ?? null
}
// The queue's rows: one per ticket on the line (a dropped one is off it, in the log), by lane, then rank (the order
// hostd starts them in), then as put on.
export const laneOrder = (items: FactoryItem[]) =>
  items
    .filter((i) => i.state !== 'dropped')
    .map((i) => ({ i, n: LANES.indexOf(laneOf(i)) }))
    .sort((a, b) => a.n - b.n || byRank(a.i, b.i))
    .map((x) => x.i)

// The shelf's and the backlog's rows a client shows at most (the app's shelf: all of it).
export const SHELF_N = 6,
  BACKLOG_N = 6
// A project's line in sections, a lane each in LANES order, done off it (the shelf's): one shows with rows, running
// and queued always. compact: one line a row; note: blocked's (holds no WIP place), queued's rank while it has more
// than one row to rerank, held's the merge queue (each client its own words). all: the project's items, as hostd ranks
// them (items: a filter's); queue: its merge queue (factory.list mergeQueue), its keys in merge order.
export const sectionsOf = (items: FactoryItem[], all = items, queue: string[] = []) => {
  const rows = laneOrder(items)
  return LANES.filter((l): l is Exclude<Lane, 'done'> => l !== 'done').flatMap((lane) => {
    const rs = rows.filter((i) => laneOf(i) === lane)
    if (!rs.length && lane !== 'running' && lane !== 'queued') return []
    const note =
      lane === 'blocked'
        ? ('blocked' as const)
        : lane === 'queued' && [...new Set(rs.map((i) => i.project))].some((p) => queueIn(all, p).length > 1)
          ? ('rank' as const)
          : lane === 'held' && queue.length
            ? ('merge' as const)
            : undefined
    return [{ lane, rows: rs, compact: lane === 'queued' || lane === 'blocked', note }]
  })
}
// The merge queue as the held section's note shows it: "1 DD-1 → 2 DD-2".
export const mergeLine = (queue: readonly string[]) => queue.map((k, i) => `${i + 1} ${k}`).join(' → ')
// The done shelf: what left the line (not dropped), the newest first; rows the first n of them.
export const shelfOf = (items: FactoryItem[], n = Infinity) => {
  const done = items
    .filter((i) => i.state !== 'dropped' && laneOf(i) === 'done')
    .sort((a, b) => b.updatedAt - a.updatedAt)
  return { rows: done.slice(0, n), of: done.length }
}
// An item's reason as a link (an https URL alone: a PR's, the tracker's); prOf: a PR's, its URL and number.
export const linkOf = (reason: string | null) => (reason && /^https:\/\/\S+$/.test(reason) ? reason : undefined)
export const prOf = (reason: string | null) => {
  const url = linkOf(reason),
    n = url && /\/pull\/(\d+)$/.exec(url)?.[1]
  return url && n ? { url, n } : null
}
// A shelf row as the app's right column says it: its kind, ↺ the times it went back, its PR (from reason) and release;
// then how it ended, its colour's role.
export const shelfLine = (i: FactoryItem) => {
  const pr = prOf(i.reason)?.n
  return {
    out: [kindName(i.kind), i.attempts && `${REWORK_GLYPH}${i.attempts}`, i.release].filter(Boolean).join(' · '),
    end:
      i.state === 'kept'
        ? `✓ ${t('factory.state.kept')}${pr ? ` #${pr}` : ''}`
        : i.state === 'escaped'
          ? `✕ ${t('factory.state.escaped')}`
          : i.state === 'accepted'
            ? `✓ ${acceptorText(i.acceptedBy ?? 'human')}`
            : t(`factory.state.${i.state}`),
    role: (i.state === 'kept' || i.state === 'accepted' ? 'ok' : i.state === 'escaped' ? 'err' : 'dim') as Role,
  }
}
// The backlog: the tracker's open tickets not started that have no item on the line, the newest updated first.
export const backlogOf = (tickets: Ticket[], items: FactoryItem[], n = BACKLOG_N) => {
  const on = new Set(items.filter((i) => i.state !== 'dropped').map((i) => i.key))
  const ts = tickets
    .filter((x) => x.category === 'todo' && !on.has(x.key))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  return { rows: ts.slice(0, n), of: ts.length }
}

// A blocked item's open blockers: those on the line not landed, and those off it (the tracker's to say).
export const openBlockers = (i: FactoryItem, items: FactoryItem[]) => {
  const open = i.blockedBy.filter((k) => {
    const b = items.find((x) => x.key === k)
    return !b || !landed(b.state, !!b.doc)
  })
  return open.length ? open : i.blockedBy
}
// An acceptor or acceptedBy as the screens name it: role:<name> and role+report:<name> its name; acceptorText: the
// human "you".
export const roleName = (a: string) => a.replace(/^role(\+report)?:/, '')
export const acceptorText = (a: string) => (a === 'human' ? t('factory.human') : roleName(a))
const askee = (i: FactoryItem) => (i.asking?.to === 'human' ? t('factory.human') : (i.asking?.to ?? ''))
// Why it waits for the human now, in a few words.
export const whyNow = (i: FactoryItem, now = Date.now()) =>
  [
    i.ask && t('factory.asks', { ago: ago(now - i.ask.ts) }),
    i.dispute && t('factory.disputes', { id: i.dispute.criterion }),
    i.asking && `${t('factory.asksTo', { to: askee(i) })} · ${ago(now - i.asking.ts)}`,
    i.watch,
    i.state === 'waiting-human' && i.reason,
  ]
    .filter(Boolean)
    .join(' · ')
export const needWhy = (i: FactoryItem, now = Date.now()) =>
  i.state === 'delivered' && i.acceptor === 'human'
    ? t('factory.delivered')
    : i.report
      ? t('factory.report', { role: roleName(i.acceptedBy ?? '') })
      : whyNow(i, now)

// A merged run's window: what is left of it (ms) and how long it is (days); null without one.
export const heldWindow = (i: FactoryItem, c?: FactorySettings, now = Date.now()) =>
  i.heldUntil ? { left: Math.max(0, i.heldUntil - now), days: c?.heldDays ?? FACTORY_DEFAULTS.heldDays } : null
// Where it stands, in one sentence; tone: need (the human's: accent), blocked (red, naming its open blockers).
export function standing(
  i: FactoryItem,
  items: FactoryItem[],
  c?: FactorySettings,
  now = Date.now(),
): { text: string; tone: 'need' | 'blocked' | '' } {
  const lane = laneOf(i),
    since = ago(now - i.updatedAt),
    held = heldWindow(i, c, now)
  if (lane === 'needs')
    return {
      text: t('factory.lane.needs', { why: needWhy(i, now) || t('factory.state.waiting-human') }),
      tone: 'need',
    }
  if (lane === 'blocked')
    return {
      text: `${BLOCKED_GLYPH} ${t('factory.lane.waits', { keys: openBlockers(i, items).join(' · ') })}`,
      tone: 'blocked',
    }
  const text =
    i.state === 'working'
      ? t('factory.lane.building', { turns: i.turns, ago: since })
      : i.state === 'claimed'
        ? t('factory.lane.checking', { ago: since })
        : i.state === 'reviewing'
          ? t('factory.lane.reviewing', { ago: since })
          : i.state === 'queued'
            ? t('factory.lane.queued', { n: queueIn(items, i.project).indexOf(i) + 1 })
            : i.state === 'proposed' || i.state === 'deferred' // GATE, narrowed for its words
              ? [t(`factory.lane.${i.state}`), i.reason].filter(Boolean).join(' · ')
              : i.state === 'pr'
                ? t('factory.lane.pr')
                : i.state === 'delivered'
                  ? t('factory.roleAccepts', { role: roleName(i.acceptor) })
                  : i.state === 'merged'
                    ? held
                      ? t('factory.lane.held', { left: ago(held.left), days: held.days })
                      : t('factory.state.merged')
                    : i.state === 'kept'
                      ? t('factory.lane.kept')
                      : i.state === 'accepted' && i.acceptedBy?.startsWith('role:')
                        ? t('factory.acceptedBy', { who: i.acceptedBy.slice(5) })
                        : i.state === 'escaped'
                          ? t('factory.lane.escaped', { why: i.reason ?? '' })
                          : t(`factory.state.${i.state}`)
  return { text: [text, ...waits(i)].join(' · '), tone: '' }
}

export const usdOf = (n: number) => `$${+n.toFixed(2)}`
// A project's ways in to the line: its items by source (a tracker:<status> one the tracker's), its auto rules with
// the week cap (spent: factory.list's week, hostd's; pct of the cap, null with none) and its gate.
export function waysIn(items: FactoryItem[], c: FactorySettings, spent = 0) {
  const src = { agent: 0, chat: 0, tracker: 0, human: 0 }
  for (const { source: s } of items) src[s === 'agent' || s === 'chat' || s === 'human' ? s : 'tracker']++
  const n = (s: FactoryState) => items.filter((i) => i.state === s).length,
    gate = { p: n('proposed'), d: n('deferred'), x: n('dropped') }
  const cap = c.weekUsd ?? FACTORY_DEFAULTS.weekUsd,
    rules = (c.auto ?? []).map(
      (r) => `${t(`factory.ways.${r.from}`)}${r.maxUsd === undefined ? '' : ` ≤ ${usdOf(r.maxUsd)}`}`,
    )
  const week =
    cap === false
      ? t('factory.lane.weekNoCap', { usd: usdOf(spent) })
      : t('factory.lane.week', { usd: usdOf(spent), cap: usdOf(cap) })
  return {
    src,
    gate,
    spent,
    cap,
    pct: cap === false ? null : cap > 0 ? Math.min(1, spent / cap) : 1,
    autoText: rules.length ? `${t('factory.ways.auto')} ${rules.join(', ')} · ${week}` : t('factory.ways.noRule'),
  }
}
// Its epic as the row names it: key and title.
export const epicOf = (i: FactoryItem) => [i.parent, i.parentTitle].filter(Boolean).join(' ')
// Why it runs: its key, its epic, the project's goal; no epic, "no initiative" in its place.
export const chainOf = (i: FactoryItem, goal?: string) =>
  [
    i.key,
    i.parent ? `${i.parent}${i.parentTitle ? `: ${i.parentTitle}` : ''}` : t('factory.noInitiative'),
    goal?.trim(),
  ]
    .filter(Boolean)
    .join(' → ')
// A run on the line serving no epic (its ticket has no parent): runs off the line (OFF_LINE: closed or dropped) and an
// agent's proposal at the gate (FP-<n>, no ticket yet) aside. The line's "no initiative" chip counts them with their spend.
export const unowned = (i: FactoryItem) =>
  !i.parent && !OFF_LINE.includes(i.state) && !(/^FP-\d+$/.test(i.key) && GATE.includes(i.state))
export const unownedOf = (items: FactoryItem[]) => {
  const xs = items.filter(unowned)
  return { n: xs.length, usd: `$${xs.reduce((n, i) => n + i.costUsd, 0).toFixed(2)}` }
}
// The ticket page (app work.tsx Item, TUI lane.ts): the ticket, its factory item and the item's journal (factory.list's
// log, the events DD-36's status comment is made of) as one lane.

// A ticket the line has no item for: its pips by its tracker category.
export const ticketPips = (x?: Pick<Ticket, 'category'>): Pip[] => {
  const n = x?.category === 'done' ? STAGES.length : x?.category === 'started' ? 1 : -1
  return STAGES.map((_, k) => (k < n ? 'd' : k === n ? 'c' : ''))
}
export const pagePips = (i?: FactoryItem, x?: Pick<Ticket, 'category'>) => (i ? pipsOf(i) : ticketPips(x))
type Stage = (typeof STAGES)[number]
const STAGE_OF: Record<FactoryState, Stage> = {
  proposed: 'in',
  deferred: 'in',
  queued: 'in',
  dropped: 'in',
  working: 'build',
  'waiting-human': 'build',
  claimed: 'check',
  reviewing: 'reviewers',
  delivered: 'review',
  pr: 'pr',
  closed: 'pr',
  merged: 'merge',
  kept: 'release',
  escaped: 'release',
  accepted: 'release',
  applied: 'release',
}
const at = (s: Stage) => STAGES.indexOf(s)

// What the human owes the item, the first that applies; the Factory screen's Needs you lists the same items.
export type Need =
  | { k: 'resolve'; why: string; paths?: string } // waiting-human; paths: a protected-path park
  | { k: 'answer'; question: string; options?: AskOption[]; unanswered?: string } // the builder's factory.ask to the human
  | { k: 'dispute'; criterion: string; text: string; why: string }
  | { k: 'accept' } // a delivered document, the human its acceptor
  | { k: 'seen' } // a role's role+report accept
  | { k: 'ask' } // the builder's own question in its chat (session.answer)
  | { k: 'watch'; note: string }
  | { k: 'busy' } // the user's To PR under way: nothing to answer till it lands or fails
export function needOf(i: FactoryItem): Need | null {
  if (i.busy) return { k: 'busy' }
  if (i.asking?.to === 'human' && !i.asking.product && !i.asking.answered)
    return {
      k: 'answer',
      question: i.asking.question,
      ...(i.asking.options && { options: i.asking.options }),
      ...(i.asking.unanswered && { unanswered: i.asking.unanswered }),
    }
  if (i.dispute && !i.dispute.product)
    return { k: 'dispute', criterion: i.dispute.criterion, text: i.dispute.text, why: i.dispute.why }
  if (i.ask) return { k: 'ask' }
  if (i.state === 'delivered' && i.acceptor === 'human') return { k: 'accept' }
  if (i.report) return { k: 'seen' }
  if (i.state === 'waiting-human') {
    const why = i.reason ?? '',
      m = /^protected paths changed: (.+)$/.exec(why)
    return { k: 'resolve', why, ...(m && { paths: m[1] }) }
  }
  if (i.watch) return { k: 'watch', note: i.watch }
  return null
}
// The same need by the Factory screen's name for it (its page.need.* words and answer keys).
const NEED_KIND = {
  busy: 'busy',
  answer: 'asking',
  dispute: 'dispute',
  ask: 'ask',
  accept: 'delivered',
  seen: 'report',
  resolve: 'waiting',
  watch: 'watch',
} as const
export type NeedKind = (typeof NEED_KIND)[Need['k']]
export const needKind = (i: FactoryItem): NeedKind | undefined => {
  const n = needOf(i)
  return n ? NEED_KIND[n.k] : undefined
}

// A criterion of the ticket (its Acceptance criteria) with the latest review's answer; then the line's own (its
// kind's and the two fixed ones) as that review put them. evidence: the reviewer's, untrusted.
export interface Crit {
  id?: string
  text: string
  mark: 'pass' | 'fail' | 'none'
  evidence?: string
}
const clean = (s: string) => s.replace(/^\[[ xX]\]\s*/, '').trim()
export function critsOf(body: string, v?: FactoryVerdict): Crit[] {
  const own = acceptanceOf(body).map(clean),
    vs = v?.criteria ?? []
  const of = (c: FactoryVerdict['criteria'][number]): Crit => ({
    id: c.id,
    text: clean(c.text),
    mark: c.pass ? 'pass' : 'fail',
    ...(c.evidence && { evidence: c.evidence }),
  })
  return [
    ...own.map((text) => {
      const c = vs.find((x) => clean(x.text) === text)
      return c ? of(c) : { text, mark: 'none' as const }
    }),
    ...vs.filter((c) => !own.includes(clean(c.text))).map(of),
  ]
}

// The description's checklist, its Acceptance criteria aside.
export function checklistOf(body: string): { text: string; done: boolean }[] {
  const out: { text: string; done: boolean }[] = []
  let ac = false
  for (const l of body.split('\n')) {
    if (/^\s*(#+\s*)?acceptance criteria\s*:?\s*$/i.test(l)) ac = true
    else if (/^\s*#/.test(l)) ac = false
    const m = !ac && /^\s*[-*+]\s+\[([ xX])\]\s+(.+)$/.exec(l)
    if (m) out.push({ text: m[2]!.trim(), done: m[1] !== ' ' })
  }
  return out
}

// Its blockers: the tracker's relations and the line's blockedBy. open: not done (nor canceled); a key the tracker
// did not give: open while the line still waits on it. holds: what an open one holds, the start or (started) the merge.
export interface Blocker {
  key: string
  ticket?: Ticket
  open: boolean
}
export function blockersOf(
  v?: Pick<TicketView, 'blockedBy'>,
  i?: Pick<FactoryItem, 'blockedBy' | 'blocked' | 'state'>,
): { list: Blocker[]; holds?: 'start' | 'merge' } {
  const keys = [...new Set([...(v?.blockedBy ?? []).map((x) => x.key), ...(i?.blockedBy ?? [])])]
  const list = keys.map((key): Blocker => {
    const x = v?.blockedBy?.find((y) => y.key === key)
    return {
      key,
      ...(x && { ticket: x }),
      open: x ? x.category !== 'done' && x.category !== 'canceled' : !!i?.blocked,
    }
  })
  return {
    list,
    ...(list.some((b) => b.open) && {
      holds: i && STARTED.includes(i.state) ? ('merge' as const) : ('start' as const),
    }),
  }
}

// The rail, oldest first: the item's journal as stations (a run before the current one folded into its run's), then
// the workspaces and PRs no run holds, then (dashed, mark f) the stations still ahead. reviews: the current run's PR's
// rounds (factory.reviews), a review station each in place of the PR's one review state; its release: the version.
export type StationKind =
  | 'in'
  | 'gate'
  | 'queue'
  | 'run'
  | 'check'
  | 'reviewers'
  | 'review'
  | 'pr'
  | 'merge'
  | 'release'
  | 'human'
  | 'ws'
// The station it stands at now: c, or w when it waits for you.
export const isCurrent = (s: Pick<Station, 'mark'>) => s.mark === 'c' || s.mark === 'w'
export type GateVerdict = 'go' | 'clarify' | 'defer' | 'kill' | 'research'
export interface Station {
  kind: StationKind
  mark: 'd' | 'c' | 'w' | 'x' | 'h' | 'f' // w: current, waiting for you (a pip's w)
  gate?: GateVerdict // a gate step's verdict (pathOf)
  by?: string // who decided its move, worded (byText); absent: the line's own
  ts?: number
  end?: number
  run?: number
  reason?: string | null // the log's: the PR's URL, the landed SHA, why it failed or waits
  ws?: WorkWs
  pr?: PullRequest
  verdict?: FactoryVerdict
  plan?: TodoItem[]
  item?: FactoryItem
  review?: FactoryReview
  folded?: Station[] // an earlier run's own stations
  agent?: AgentKind // the current run's builder (run) or reviewer (reviewers): pathOf
  cls?: string // the item's class, on its last go (pathOf)
  back?: { kind: Rework; why: string | null } // the rework that led to it (pathOf): the screens draw ↺ before it
}
// A review station's mark by its role (look.ts REVIEW_ROLE): approved done, changes asked failed, else current.
const REVIEW_MARK = { ok: 'd', err: 'x', warn: 'c' } as const
export const stationLabel = (s: Station) =>
  s.kind === 'run'
    ? t('page.st.run', { n: s.run ?? 1 })
    : s.review
      ? t('lane.card.review', { round: s.review.round })
      : s.kind === 'ws'
        ? (s.ws!.ws.branch ?? s.ws!.ws.name)
        : t(`page.st.${s.kind}`)
const KIND: Partial<Record<FactoryState, StationKind>> = {
  claimed: 'check',
  reviewing: 'reviewers',
  delivered: 'review',
  pr: 'pr',
  merged: 'merge',
  kept: 'release',
  escaped: 'release',
  accepted: 'release',
  applied: 'release',
  'waiting-human': 'human',
}

// A project's classes in order (factoryClasses); the human's class change: an item on the line (hostd refuses the rest);
// an item's class with its limits, as a tip.
export const classNames = (c?: FactorySettings) => Object.keys(factoryClasses(c))
export const classable = (i: FactoryItem) => !OFF_LINE.includes(i.state)
export const classTip = (i: FactoryItem) =>
  t('factory.classTip', {
    cls: i.class ?? '',
    by: i.classBy ? t(`factory.classBy.${i.classBy}`) : '',
    usd: i.limits.maxUsd,
    turns: i.limits.maxTurns,
    n: i.limits.reviewers,
  })

export function railOf(
  c: Pick<Card, 'key' | 'workspaces' | 'prs'>,
  i?: FactoryItem,
  log: FactoryLog[] = [],
  reviews: FactoryReview[] = [],
): Station[] {
  const rows = log.filter((l) => l.key === c.key && (!i || l.project === i.project)).sort((a, b) => a.ts - b.ts)
  const wsOf = (id: string | null) => c.workspaces.find((w) => w.ws.id === id)
  const prOf = (url?: string | null) => c.prs.find((p) => p.url === url)
  const usedWs = new Set<WorkWs>(),
    usedPr = new Set<PullRequest>()
  const out: Station[] = rows.length
    ? [{ kind: 'in', mark: 'd', ts: rows[0]!.ts, run: rows[0]!.run, reason: rows[0]!.reason }]
    : []
  for (const run of [...new Set(rows.map((r) => r.run))]) {
    const rs = rows.filter((r) => r.run === run),
      moves = rs.filter((r) => r.from !== r.to),
      cur = i?.run === run
    const head: Station = {
      kind: 'run',
      run,
      mark: 'd',
      ts: (moves.find((r) => r.to === 'working') ?? rs[0]!).ts,
      end: rs.at(-1)!.ts,
    }
    const st: Station[] = []
    moves.forEach((r, j) => {
      const next = moves[j + 1]
      if (r.to === 'dropped' || r.to === 'closed') {
        const last = st.at(-1) ?? head
        return void ((last.mark = 'x'), (last.reason ??= r.reason))
      }
      const kind = KIND[r.to]
      if (!kind) return
      const s: Station = { kind, run, ts: r.ts, reason: r.reason, mark: r.to === 'escaped' ? 'x' : 'd' }
      if (kind === 'reviewers' && (next?.to === 'working' || next?.to === 'waiting-human'))
        ((s.mark = 'x'), (s.reason = next.reason))
      if (kind === 'pr' || kind === 'merge') {
        const p = prOf(kind === 'pr' ? r.reason : moves.find((x) => x.to === 'pr')?.reason)
        if (p) ((s.pr = p), usedPr.add(p))
      }
      st.push(s)
    })
    if (cur) {
      // the item as it stands: its latest station is the current one; its run's chat, its plan, its review
      const last = st.at(-1),
        now = needsHuman(i) ? 'w' : 'c'
      if (last && i.state !== 'working' && !ENDS.includes(i.state)) last.mark = i.state === 'merged' ? 'h' : now
      else if (i.state === 'working') head.mark = now
      const revs = st.filter((s) => s.kind === 'reviewers').at(-1)
      if (revs && i.verdict) revs.verdict = i.verdict
      const w = wsOf(i.workspace)
      if (w) ((head.ws = w), usedWs.add(w))
      const plan = w?.sessions.find((s) => s.id === i.session)?.todos
      Object.assign(head, { item: i, ...(plan?.length && { plan }) })
      if (i.release) {
        const rel = st.find((s) => s.kind === 'release'),
          at = rs.find((r) => r.reason === `released in ${i.release}`)?.ts
        if (rel) rel.reason = i.release
        else st.push({ kind: 'release', run, mark: 'd', ts: at ?? rs.at(-1)!.ts, reason: i.release })
      }
    } else if (st.some((s) => s.mark === 'x')) head.mark = 'x'
    // a PR's review: the GitHub one, after its PR
    const rounds = cur
      ? reviews.map((r): Station => ({
          kind: 'review',
          run,
          ts: r.ts,
          review: r,
          mark: REVIEW_MARK[REVIEW_ROLE[r.verdict]],
        }))
      : []
    const withReview = rounds.length
      ? [...st, ...rounds].sort((a, b) => (a.ts || 0) - (b.ts || 0))
      : st.flatMap((s) =>
          s.kind === 'pr' && s.pr?.review
            ? [
                s,
                {
                  kind: 'review' as const,
                  run,
                  ts: s.ts,
                  pr: s.pr,
                  mark: REVIEW_MARK[REVIEW_ROLE[s.pr.review]],
                },
              ]
            : [s],
        )
    out.push(...(cur || !i ? [head, ...withReview] : [{ ...head, folded: withReview }]))
  }
  for (const w of c.workspaces)
    if (!usedWs.has(w))
      out.push({ kind: 'ws', mark: w.ws.archivedAt ? 'd' : 'c', ts: w.ws.createdAt, ws: w, ...(w.pr && { pr: w.pr }) })
  for (const p of c.prs)
    if (!usedPr.has(p)) {
      out.push({
        kind: 'pr',
        mark: p.state === 'open' ? 'c' : p.state === 'closed' ? 'x' : 'd',
        ts: Date.parse(p.mergedAt ?? p.updatedAt),
        pr: p,
      })
      if (p.review)
        out.push({
          kind: 'review',
          mark: REVIEW_MARK[REVIEW_ROLE[p.review]],
          ts: Date.parse(p.mergedAt ?? p.updatedAt),
          pr: p,
        })
      if (p.state === 'merged') out.push({ kind: 'merge', mark: 'd', ts: Date.parse(p.mergedAt!), pr: p, reason: null })
    }
  // undated (a workspace of an older hostd): first
  return [
    ...out.sort((a, b) => (a.ts || 0) - (b.ts || 0)),
    ...aheadOf(c, i).map((kind): Station => ({ kind, mark: 'f' })),
  ]
}

// The stations still ahead: the item's past its state (a document kind's have no PR or merge); with no item, a PR and its
// merge till one is merged.
function aheadOf(c: Pick<Card, 'prs'>, i?: FactoryItem): StationKind[] {
  if (!i)
    return c.prs.some((p) => p.state === 'merged')
      ? []
      : c.prs.some((p) => p.state === 'open')
        ? ['merge']
        : ['pr', 'merge']
  if (ENDS.includes(i.state) || GATE.includes(i.state)) return []
  const doc = i.kind !== 'code' // ponytail: a configured kind done by commits shows no PR ahead; pass its settings if that matters
  const n = at(STAGE_OF[i.state])
  return (['check', 'reviewers', 'review', 'pr', 'merge', 'release'] as const).filter(
    (k) =>
      at(k) > n
      && !(doc && (k === 'pr' || k === 'merge'))
      && !(i.state === 'pr' && k === 'review')
      && !(i.release && k === 'release'),
  )
}

// A review round's line: reviewer · sha · what changed since the last round · fixed/open/declined counts.
export const reviewLine = (r: FactoryReview) =>
  [
    r.reviewer,
    r.sha?.slice(0, 7),
    r.changed && t('lane.review.changed', { prev: r.round - 1, n: r.changed.length }),
    ...(['fixed', 'open', 'declined'] as const).flatMap((s) => {
      const n = r.findings.filter((f) => f.status === s).length
      return n ? [`${n} ${t(`lane.find.${s}`)}`] : []
    }),
  ]
    .filter(Boolean)
    .join(' · ')

// The runs the item had: its journal's, else its own number.
export const runsOf = (i?: FactoryItem, log: FactoryLog[] = []) =>
  new Set(log.filter((l) => l.key === i?.key && l.project === i?.project).map((l) => l.run)).size || (i?.run ?? 0)

// A journal move's by as the screens say it: the human → you, decide:<spec> → decide, product:<role> → product +
// watch (a product's decision takes effect only past its watch), role:<name> → the name, a rule as is; then its p
// (.96). null, the line's own move: ''.
export const fp = (p: number) => {
  const n = Math.round(p * 100)
  return n >= 100 ? '1.0' : `.${String(n).padStart(2, '0')}`
}
export function byText(by: string | null, p: number | null): string {
  if (!by) return ''
  const [k, name] = by.split(/:(.*)/)
  const who =
    by === 'the human'
      ? t('factory.by.human')
      : k === 'decide'
        ? t('factory.by.decide')
        : k === 'product'
          ? t('factory.by.product')
          : k === 'role'
            ? name!
            : by
  return p == null ? who : `${who} ${fp(p)}`
}

// A matter's rungs on an item's run (factory.list's decisions): decide's answers, the latest a question, in
// DECIDE_QUESTIONS order; the product's latest decision (its watch's answer on it).
export function stagesOf(ds: readonly FactoryDecision[], i: Pick<FactoryItem, 'project' | 'key' | 'run'>) {
  const mine = ds
    .filter((d) => d.project === i.project && d.key === i.key && d.run === i.run)
    .sort((a, b) => b.id - a.id)
  const fast = mine
    .filter((d): d is FactoryDecision & { question: DecideQuestion } => !!d.question)
    .filter((d, n, xs) => xs.findIndex((x) => x.question === d.question) === n)
    .sort((a, b) => DECIDE_QUESTIONS.indexOf(a.question) - DECIDE_QUESTIONS.indexOf(b.question))
  return { fast, product: mine.find((d) => !d.question) }
}
// Who decides a matter now (stagesOf): you (pending the human), the product (asked of it, or a decide answer unsure
// with no decision of its yet), the watch (on the product's decision), decide (its answers alone); null: no one.
export const decidingOf = (s: ReturnType<typeof stagesOf>): 'you' | 'product' | 'watch' | 'decide' | null => {
  const d = s.product
  return d?.pending
    ? 'you'
    : d?.outcome === 'asked' || (!d && s.fast.some((x) => x.outcome === 'unsure'))
      ? 'product'
      : d?.outcome === 'watching'
        ? 'watch'
        : !d && s.fast.length
          ? 'decide'
          : null
}
// A decide answer as its rung says it: a yes/no/none is its bar alone, a choice (class, route) its word.
export const answerWord = (v: string | null) => (v && !['yes', 'no', 'none'].includes(v) ? v : '')

// The gate's verdict a journal row says (hostd's gateBy): a move out of the gate; a product's revision (a go of a
// dropped item, a kill of a queued one); research (deferred "after <its FP key>", or logged where it stands); a clarify
// (it stays proposed); an epic's go (it leaves, split into its tickets).
const VERDICT: Partial<Record<FactoryState, GateVerdict>> = { queued: 'go', deferred: 'defer', dropped: 'kill' }
export function verdictOf(r: FactoryLog): GateVerdict | undefined {
  if (!r.from) return undefined
  if (r.from === 'dropped' && r.to === 'queued') return 'go'
  if (r.from === 'queued' && r.to === 'dropped') return 'kill'
  if (!GATE.includes(r.from)) return undefined
  if (/^after FP-\d+$/.test(r.reason ?? '') && (r.to === 'deferred' || r.from === r.to)) return 'research'
  if (r.from === r.to) return r.to === 'proposed' && r.reason?.startsWith('clarify') ? 'clarify' : undefined
  if (r.to === 'dropped' && r.reason?.startsWith('split into its tickets: ')) return 'go'
  return VERDICT[r.to]
}

// A queue row's path, oldest first: each run's entry, each gate verdict (one step: who decided, its p), the rail's
// stations passed (railOf, none ahead, no run not started), then where it stands: at the gate, in the queue, or
// railOf's current.
export function pathOf(i: FactoryItem, log: FactoryLog[] = []): Station[] {
  const rows = log.filter((l) => l.key === i.key && l.project === i.project).sort((a, b) => a.ts - b.ts)
  const started = new Set(rows.filter((r) => r.to === 'working').map((r) => r.run))
  const steps = rows.flatMap((r): Station[] => {
    const by = byText(r.by, r.p),
      who = { run: r.run, ts: r.ts, reason: r.reason, ...(by && { by }) }
    if (!r.from) return [{ kind: 'in', mark: 'd', ...who }]
    const verdict = verdictOf(r)
    if (!verdict) return []
    return [{ kind: 'gate', mark: verdict === 'clarify' || verdict === 'kill' ? 'x' : 'd', gate: verdict, ...who }]
  })
  const now: Station[] = GATE.includes(i.state)
    ? [{ kind: 'gate', mark: 'c', run: i.run }]
    : i.state === 'queued'
      ? [{ kind: 'queue', mark: i.blocked ? 'x' : 'c', run: i.run }]
      : []
  const rail = railOf({ key: i.key, workspaces: [], prs: [] }, i, log).filter(
    (s) => s.kind !== 'in' && s.mark !== 'f' && !(s.kind === 'run' && !started.has(s.run!)),
  )
  // its own current step: railOf's (a requeued run's last station) is passed
  if (now.length) for (const s of rail) if (isCurrent(s)) s.mark = 'd'
  // who works the current run: its builder on its run, its reviewer on its last reviewers; the class on the last go
  const mine = rail.filter((s) => s.run === i.run)
  const run = mine.find((s) => s.kind === 'run'),
    revs = mine.filter((s) => s.kind === 'reviewers').at(-1),
    go = steps.filter((s) => s.gate === 'go').at(-1)
  if (run && i.agent) run.agent = i.agent
  if (revs && i.reviewerAgent) revs.agent = i.reviewerAgent
  if (go && i.class) go.cls = i.class
  const all = [...[...steps, ...rail].sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0)), ...now]
  // a rework's ↺ goes on the first step after it, else on the current one (built again: its run's head)
  for (const r of rows) {
    const kind = reworkOf(r),
      s = all.find((s) => s.ts != null && s.ts >= r.ts) ?? all.find(isCurrent)
    if (kind && s) s.back ??= { kind, why: r.reason }
  }
  return all
}
// Where it stands, as both screens draw its path: its origin always first, its end (kept, escaped, accepted, applied)
// last, and its current station when the journal has not said it yet (a run not started in it, say): its builder or
// its reviewer on it, w while it waits for the human.
const NOW_KIND: Partial<Record<FactoryState, StationKind>> = {
  working: 'run',
  claimed: 'check',
  reviewing: 'reviewers',
  delivered: 'review',
  pr: 'pr',
  merged: 'merge',
  'waiting-human': 'human',
}
export function stepsOf(i: FactoryItem, log: FactoryLog[] = []): Station[] {
  const path = pathOf(i, log),
    kind = NOW_KIND[i.state]
  if (path[0]?.kind !== 'in') path.unshift({ kind: 'in', mark: 'd' })
  if (
    ENDS.includes(i.state)
    && i.state !== 'closed'
    && i.state !== 'dropped'
    && !path.some((s) => s.kind === 'release')
  )
    path.push({ kind: 'release', mark: i.state === 'escaped' ? 'x' : 'd' })
  if (kind && !path.some(isCurrent))
    path.push({
      kind,
      mark: needsHuman(i) ? 'w' : 'c',
      run: i.run,
      agent: (i.state === 'working' ? i.agent : i.state === 'reviewing' ? i.reviewerAgent : null) ?? undefined,
    })
  return path
}
// The moves that send an item back (↺): its check or review failed, or the human rejected it (built again); its
// builder stopped short (retry); its PR's head moved past the reviewed commit (reviewed again); the human requeued it.
export type Rework = 'fail' | 'retry' | 'rereview' | 'requeue'
const REWORK: Partial<Record<`${FactoryState}>${FactoryState}`, Rework>> = {
  'reviewing>working': 'fail',
  'delivered>working': 'fail',
  'pr>reviewing': 'rereview',
  'waiting-human>queued': 'requeue',
}
export const reworkOf = (r: Pick<FactoryLog, 'from' | 'to' | 'reason'>): Rework | null =>
  r.from === 'working' && r.to === 'working' && r.reason?.startsWith('retry: ')
    ? 'retry'
    : (r.from && REWORK[`${r.from}>${r.to}`]) || null
// Where a shown step's rework arc starts (the app draws it under the steps): reviewed again, at the last reviewers;
// requeued, at the last run; built again, at its run's head or its last rebuild. null: none, or the step right before
// (no arc, the ↺ alone).
export function loopOf(steps: Station[], n: number): number | null {
  const s = steps[n]
  if (!s?.back) return null
  const k = s.back.kind
  const at = steps
    .slice(0, n)
    .findLastIndex((x) =>
      k === 'rereview'
        ? x.kind === 'reviewers'
        : k === 'requeue'
          ? x.kind === 'run'
          : x.run === s.run && (x.kind === 'run' || x.back?.kind === 'fail' || x.back?.kind === 'retry'),
    )
  return at >= 0 && at < n - 1 ? at : null
}
// A path step as one line: a gate step gate · go · decide .96 · its class, another its station and who moved it. Its
// agent is not in it: the screens draw it in its colour after.
// label: a station's word (a screen's own words; the app's stationLabel).
export const pathText = (s: Station, label: (s: Station) => string = stationLabel) =>
  (s.kind === 'gate' ? [label(s), s.gate && t(`factory.path.${s.gate}`), s.by, s.cls] : [label(s), s.by])
    .filter(Boolean)
    .join(' · ')
// The step a running item is at, the same on both screens: building, its builder and wait (its last turn failed at the
// provider, till waitUntil) or ask (its question is the human's); reviewing, its reviewer, its wait as the builder's
// and the entry that was out.
export const nowOf = (
  i: FactoryItem,
  now: number,
): { agent: AgentKind | null; mark?: 'wait' | 'ask'; fallback?: AgentKind | null } | null => {
  const wait = !!i.waitUntil && i.waitUntil > now && { mark: 'wait' as const }
  return i.state === 'working'
    ? { agent: i.agent, ...(wait || ((i.asking?.to === 'human' || i.ask) && { mark: 'ask' as const })) }
    : i.state === 'reviewing'
      ? { agent: i.reviewerAgent, ...wait, fallback: i.fallback }
      : null
}
// A section's rows as a tree (on: from the screens' wide layout): a follow-up (spawnedFrom) right under its parent of
// its project in its lane (all the sections' rows), unless it needs you or is queued (its place there is its rank);
// across: under its parent in any lane (the TUI's), drawn there and not in its own section. depth its level; kids its
// follow-ups drawn under it; rail, a level each down to it: that level's follow-up has one after it (│ goes on).
export function nestOf(rows: FactoryItem[], lane: FactoryItem[], on: boolean, across = false) {
  const byKey = new Map<string, FactoryItem[]>()
  for (const p of lane) byKey.set(p.key, [...(byKey.get(p.key) ?? []), p])
  const parentOf = (i: FactoryItem) =>
    on && laneOf(i) !== 'needs' && i.state !== 'queued' && i.spawnedFrom
      ? byKey.get(i.spawnedFrom)?.find((p) => p !== i && p.project === i.project && (across || laneOf(p) === laneOf(i)))
      : undefined
  const kids = new Map<FactoryItem, FactoryItem[]>()
  for (const k of lane) {
    const p = parentOf(k)
    if (p) kids.set(p, [...(kids.get(p) ?? []), k])
  }
  // a follow-up whose parents lead back to it: no root to hang under
  const cyclic = (i: FactoryItem) => {
    const up = new Set<FactoryItem>()
    for (let p = parentOf(i); p; p = parentOf(p)) {
      if (up.has(p) || p === i) return true
      up.add(p)
    }
    return false
  }
  const seen = new Set<FactoryItem>()
  type Node = { i: FactoryItem; depth: number; kids: number; rail: boolean[] }
  const under = (i: FactoryItem, depth: number, rail: boolean[]): Node[] => {
    if (seen.has(i)) return []
    seen.add(i)
    const ks = (kids.get(i) ?? []).filter((k) => !seen.has(k))
    return [
      { i, depth, kids: ks.length, rail },
      ...ks.flatMap((k, n) => under(k, depth + 1, [...rail, n < ks.length - 1])),
    ]
  }
  return [
    ...rows.filter((i) => !parentOf(i)).flatMap((i) => under(i, 0, [])),
    ...rows.filter((i) => !seen.has(i) && cyclic(i)).flatMap((i) => under(i, 0, [])), // a cycle of follow-ups
  ]
}

// [factory.merge]'s facts M1–M9 and [factory.release]'s R1–R5 as a scale, from the wait its item carries ("waits for
// M6 (...)", hostd's mergeWait, releaseWait): those before it met (d), it the current (c), the rest ahead; no wait,
// or any other text ("ready at …"): all met.
export const MERGE_FACTS = ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8', 'M9'] as const
export const RELEASE_FACTS = ['R1', 'R2', 'R3', 'R4', 'R5'] as const
export function factsOf(
  wait: string | null | undefined,
  ids: readonly string[],
): { id: string; mark: 'd' | 'c' | '' }[] {
  const at = ids.indexOf(/^waits for ([MR]\d)\b/.exec(wait ?? '')?.[1] ?? '')
  return ids.map((id, n) => ({ id, mark: at < 0 || n < at ? 'd' : n === at ? 'c' : '' }))
}
// The facts waiting on the human: M5, M6 (their accept), R5 (their sign-off).
export const HUMAN_FACTS: readonly string[] = ['M5', 'M6', 'R5']
// A fact on its scale: met ✓, the current ✋ when it waits for the human, else ✗; ahead ·. Its role: met ok, the
// current the human's accent or err, ahead dim.
export const factGlyph = (f: ReturnType<typeof factsOf>[number]) =>
  f.mark === 'd' ? '✓' : f.mark === 'c' ? (HUMAN_FACTS.includes(f.id) ? '✋' : '✗') : '·'
export const factRole = (f: ReturnType<typeof factsOf>[number]) =>
  f.mark === 'd' ? 'ok' : f.mark === 'c' ? (HUMAN_FACTS.includes(f.id) ? 'accent' : 'err') : 'dim'
// The project's runs joined to its release candidate: landed, merged, not yet released.
export const candidateOf = (items: FactoryItem[]) => items.filter((i) => i.state === 'merged' && i.releaseWait)
// Its R1–R5: from its runs' wait; none left but the human's sign-off (signoff, its sha) pending, R5 the current one.
export const candidateFacts = (runs: FactoryItem[], signoff?: string) =>
  factsOf(runs[0]?.releaseWait ?? (signoff ? 'waits for R5' : null), RELEASE_FACTS)
// The candidate's line after its facts: hold when all hold and the recipe runs in this tick (hostd's "recipe running
// on …"), else its runs' wait as hostd wrote it, or null.
export const releaseLine = (wait: string | null | undefined) =>
  wait?.startsWith(RECIPE_RUNNING) ? 'hold' : (wait ?? null)
