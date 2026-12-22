// The ticket lane, as both clients read a factory item: its stage pips (the ticket page's and the queue's), its place
// in the queue (lanes in order: needs you, running, queued, blocked, held, done) and one sentence of where it stands.
import { t } from '../i18n/index.ts'
import { asProjectId } from '../ids.ts'
import {
  type ActId,
  ACTS,
  actsOf,
  inWindow,
  agentOf,
  builderOf,
  reviewerOf,
  ANSWERED,
  because,
  factOf,
  type AgentKind,
  DECIDE_QUESTIONS,
  type DecideQuestion,
  FACTORY_CLASSES,
  FACTORY_DEFAULTS,
  FACTORY_LOOP,
  type FactoryDecision,
  type FactoryHalt,
  type FactoryItem,
  type FactoryLog,
  type FactoryReview,
  type FactorySettings,
  type BasePlace,
  type Place,
  type FactoryVerdict,
  type FactoryWhy,
  type HostError,
  isKind,
  landed,
  type Need,
  needOf,
  rulingOf,
  needsHuman,
  perKind,
  type ProjectId,
  type PullRequest,
  queueOf,
  rankable,
  type CountedItem,
  type CountedProject,
  type FactoryCounted,
  type GateVerdict,
  type Session,
  type Result,
  type WaitOf,
  waitOf,
  type TodoItem,
  whyText,
  isReviewFail,
  prNumber,
  isHeldWait,
  placeOf,
  atGate,
  takesWip,
  isBegun,
  isStarted,
  isEnd,
  isOffLine,
  isAfterMerge,
  isStep,
  hasPr,
  type Standing,
  type StepId,
  stepChatOf,
  baseOf,
  isOwn,
  nameOf,
  type OwnStep,
  walkOf,
  type LineStep,
} from '../protocol.ts'
import { acceptanceOf, type Ticket, type TicketView } from '../tickets-shared.ts'
import { BLOCKED_GLYPH, fmtTime, REVIEW_ROLE, type Rework, type Role, itemWord } from './look.ts'
import { ago, msg, startChat, state } from './store.ts'
import type { Client } from './types.ts'
import type { Card, WorkWs } from './work.ts'

// A pip for each step of its line (FactoryItem.steps): d done, c current, w current and waiting for you, x failed, h
// held (its window open), "" ahead.
export type Pip = 'd' | 'c' | 'w' | 'x' | 'h' | ''
const PIP: Record<LineStep['mark'], Pip> = { done: 'd', now: 'c', failed: 'x', ahead: '' }
export function pipsOf(i: FactoryItem): Pip[] {
  const ps = i.steps.map((s) => PIP[s.mark]),
    n = ps.indexOf('c')
  if (heldNow(i)) ps[n < 0 ? ps.length - 1 : n] = 'h'
  else if (n >= 0 && needOf(i)) ps[n] = 'w'
  return ps
}
// Their glyphs, every client's.
export const PIP_GLYPH: Record<Pip, string> = { d: '●', c: '◉', w: '!', x: '●', h: '◐', '': '○' }
// Their colours, every client's: done and ahead dim, current ok, waiting for you the accent, failed err, held merged's.
// As the design's (factory-motion PIPC): done green, the current the foreground (bold: PIP_BOLD), waiting for you accent
// (bold), failed red, held muted; ahead muted too, not the design's faint: the TUI's faint is under the glyphs' contrast
// floor on its grounds (APCA Lc 30).
export const PIP_ROLE: Record<Pip, Role> = { d: 'ok', c: 'text', w: 'accent', x: 'err', h: 'muted', '': 'muted' }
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

// The facts waiting on the human: M5, M6 (their accept), R5 (their sign-off).
export const HUMAN_FACTS: readonly string[] = ['M5', 'M6', 'R5']
// What needs you on a host, each thing once: the app's badge, serve's push, the open Factory, its YOU strip and the
// TUI's board read this one list (the human's, 2026-11-22, 2026-11-23 and 2026-12-19). Lost admissions, proposed
// lessons, pending decisions of no item, items the human owes (needsHuman), a project's release to sign off, its chats
// waiting for an approval, and a project whose settings do not read once (settingsError). A waiting item's own chats
// and decisions are that item's one entry.
export function owedOf<R extends FactoryCounted, S extends Pick<Session, 'id' | 'status'>>(
  r: R,
  sessions: readonly S[] = [],
) {
  const ids = (f: (p: CountedProject) => unknown) =>
    Object.entries(r.projects).flatMap(([id, p]) => (f(p) ? [asProjectId(id)] : []))
  const items: R['items'] = r.items.filter(needsHuman)
  // the decisions and chats an owed item's one entry stands for: its run's product decisions pending you ("confirm"),
  // and its chats
  const of = (d: FactoryDecision, i: CountedItem) => d.project === i.project && d.key === i.key && d.run === i.run
  const inItem = (d: FactoryDecision) => !d.question && items.some((i) => of(d, i)),
    theirs = new Set(items.flatMap((i) => [builderOf(i)?.session, reviewerOf(i)?.session].filter(Boolean)))
  return {
    items,
    signoffs: ids((p) => p.signoff),
    admissions: ids((p) => p.admission?.lost),
    lessons: r.lessons as R['lessons'],
    decisions: r.decisions.filter((d) => d.pending && !inItem(d)),
    chats: sessions.filter((s) => s.status === 'needs-approval' && !theirs.has(s.id)),
    settings: ids((p) => p.settingsError !== undefined),
  }
}
export const needsYou = (r: FactoryCounted, sessions?: readonly Pick<Session, 'id' | 'status'>[]) =>
  Object.values(owedOf(r, sessions)).reduce((n, xs) => n + xs.length, 0)
// A host's Factory counts: Needs you (needsYou) and the Gate; the sidebar's while the Factory screen is closed.
export const factoryCounts = (r: FactoryCounted, sessions?: readonly Pick<Session, 'id' | 'status'>[]) => ({
  needs: needsYou(r, sessions),
  gate: r.items.filter((i) => atGate(placeOf(i))).length,
})

// The line's places over the hosts shown: their wip caps summed (null: a host has none).
export const wipMax = (lists: Result<'factory.list'>[]) =>
  lists.every((r) => r.host.wip != null) ? lists.reduce((n, r) => n + (r.host.wip ?? 0), 0) : null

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
export const lineProjects = (r: Result<'factory.list'>) => {
  const having = (k: 'config' | 'halted' | 'paused') =>
    Object.entries(r.projects).flatMap(([id, p]) => (p[k] ? [asProjectId(id)] : []))
  return [...new Set([...having('config'), ...r.items.map((i) => i.project), ...having('halted'), ...having('paused')])]
}
// A halt as the line shows it: who, and when.
export const haltText = (h: FactoryHalt) => `${byText(h.by, null)} · ${fmtTime(h.at)}`

const LANES = ['needs', 'running', 'queued', 'blocked', 'held', 'done'] as const
type Lane = (typeof LANES)[number]
// Held at release now: merged (it waits for its window to keep it), or a document a role accepted, in its window.
const heldNow = (i: FactoryItem) => baseOf(placeOf(i)) === 'window' || inWindow(i, Date.now())

// A direct enqueue on here of a key another host's line has now (lines: each host's factory.list items): the warning,
// else null. A hub places a ticket on one host; the human's own enqueue may still put it on a second.
export const elsewhere = (key: string, here: string, lines: Record<string, FactoryItem[]>) => {
  const k = key.toUpperCase(),
    host = Object.keys(lines).find((h) => h !== here && lines[h]!.some((i) => i.key === k && !isOffLine(placeOf(i))))
  return host ? t('factory.elsewhere', { key: k, host }) : null
}

// An enqueue's refusal as the line says it: a key the hub's claim gives another host names that host.
export const refusalText = (key: string, e: unknown) =>
  isKind(e, 'claimed') && (e as HostError).host
    ? t('factory.claimed', { key: key.toUpperCase(), host: (e as HostError).host! })
    : msg(e)

// A held item its failed review parked: its Rework sends what failed, its To PR goes over the reviewer.
export const failedReview = (i: FactoryItem) =>
  placeOf(i) === 'hold' && isReviewFail(i.why) && !!builderOf(i)?.session && !!i.verdict && !i.verdict.pass
export const short = (sha: string) => sha.slice(0, 12)
// An item held for its ticket's text (not ready at the gate, or unfit at its start): an agent can
// fix the ticket with the human (refine). Its chat works in the project's folder workspace, with ticket_get and
// ticket_edit, which asks the human before it writes.
const UNFIT: readonly string[] = ['notReady', 'clarify', 'clarifyBy', 'unfit']
export const refinable = (i: FactoryItem) =>
  (placeOf(i) === 'hold' || placeOf(i) === 'proposed') && UNFIT.includes(i.why?.code ?? '')
const refinePrompt = (i: FactoryItem) =>
  [
    `The duckdock factory holds ticket ${i.key}: ${i.why ? whyText(i.why) : 'its ticket is not ready'}.`,
    `Read it with ticket_get. Propose a fix of its description to me (its \`Kind:\` line, its \`## Acceptance criteria\` list), ask me what you cannot tell from the ticket and the code, then write it with ticket_edit.`,
    placeOf(i) === 'hold'
      ? 'Then tell me to press Queue again on its card.'
      : 'The gate reads it again once it changes.',
  ].join('\n\n')
export const refine = (call: Client['call'], host: string, i: FactoryItem) =>
  startChat(call, host, i.project, { k: 'folder' }, { agent: 'claude', plan: false, prompt: refinePrompt(i) })
// A why (FactoryItem.why, a wait's) as the screens say it: its code's phrase with its args, those hostd
// words by a fixed set in the language too (by the human, how done or canceled, headHeld's wait).
export const whyLine = (w: FactoryWhy | null | undefined) =>
  w
    ? t(`factory.why.${w.code}`, {
        ...w.args,
        ...(w.args.by === 'the human' && { by: t('factory.why.who.human') }),
        ...((w.args.how === 'done' || w.args.how === 'canceled') && { how: t(`factory.why.how.${w.args.how}`) }),
        ...(w.code === 'headHeld' && isHeldWait(w.args.wait) && { wait: t(`factory.why.held.${w.args.wait}`) }),
      })
    : ''
// The merge's, the release's wait, after where it stands.
const waits = (i: FactoryItem) => {
  const merge = waitOf(i, 'merge'),
    release = isAfterMerge(placeOf(i)) && waitOf(i, 'release')
  return [
    merge?.why && t('factory.lane.mergeWait', { wait: whyLine(merge.why) }),
    hasPr(placeOf(i)) && i.sha && i.signed === i.sha && t('factory.acceptedAt', { sha: short(i.sha) }),
    release && t('factory.lane.releaseWait', { wait: whyLine(release.why) }),
  ].filter(Boolean)
}

function laneOf(i: FactoryItem): Lane {
  if (needOf(i)) return 'needs'
  if (takesWip(placeOf(i))) return 'running'
  if (placeOf(i) === 'queued') return rankable(i) ? 'queued' : 'blocked'
  if (atGate(placeOf(i))) return 'queued'
  if (hasPr(placeOf(i)) || placeOf(i) === 'accept' || baseOf(placeOf(i)) === 'window') return 'held'
  return 'done'
}
// A project's queue (protocol.ts queueOf), as hostd starts and ranks it: where its rows move to (the act rank).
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

// A log row's reason as a link (an https URL alone: a PR's, the tracker's); prOf: a PR's, its URL and number.
export const linkOf = (reason: string | null) => (reason && /^https:\/\/\S+$/.test(reason) ? reason : undefined)
export const prOf = (reason: string | null) => {
  const url = linkOf(reason),
    n = prNumber(url)
  return url && n ? { url, n: String(n) } : null
}
// The backlog: the tracker's open tickets not started that have no item on the line, the newest updated first.
const BACKLOG_N = 6 // its rows a client shows at most
export const backlogOf = (tickets: Ticket[], items: FactoryItem[], n = BACKLOG_N) => {
  const on = new Set(items.filter((i) => placeOf(i) !== 'dropped').map((i) => i.key))
  const ts = tickets
    .filter((x) => x.category === 'todo' && !on.has(x.key))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  return { rows: ts.slice(0, n), of: ts.length }
}

// A blocked item's open blockers: those on the line not landed, and those off it (the tracker's to say).
export const openBlockers = (i: FactoryItem, items: FactoryItem[]) => {
  const open = i.blockedBy.filter((k) => {
    const b = items.find((x) => x.key === k)
    return !b || !landed(placeOf(b), !!b.doc)
  })
  return open.length ? open : i.blockedBy
}
// An acceptor or acceptedBy as the screens name it: role:<name> and role+report:<name> its name; acceptorText: the
// human "you".
export const roleName = (a: string) => a.replace(/^role(\+report)?:/, '')
export const acceptorText = (a: string) => (a === 'human' ? t('factory.human') : roleName(a))
// What its card shows the human to act on: its need (needOf), or its To PR under way, shown and never counted.
export type Shown = Need | WaitOf<'push'>
// A To PR that a screen has sent, before the item's list says it.
export const PUSH: WaitOf<'push'> = { kind: 'push', by: 'line', id: '' }
export const shownNeed = (i: FactoryItem): Shown | undefined => waitOf(i, 'push') ?? needOf(i)
// What it waits for, in a few words, on every screen.
export const needText = (n: Shown): string =>
  perKind(
    {
      push: () => t('lane.need.push'),
      question: () => t('lane.need.question'),
      dispute: (n) => t('lane.need.dispute', { id: n.criterion }),
      approval: () => t('lane.need.approval'),
      ruling: () => t('lane.need.ruling'),
      step: (n) => n.question ?? t('lane.need.step'),
      report: () => t('lane.need.report'),
      hold: ({ why }) =>
        why?.code === 'protected'
          ? t('lane.need.paths', { paths: String(why.args.paths) })
          : whyLine(why) || t('factory.at.hold'),
      go: () => t('lane.need.go'),
      watch: (n) => n.note,
      merge: () => t('lane.need.merge'),
      defect: () => t('lane.need.defect'),
    },
    n,
  )
// What a late defect asks: the commit that may have repaired the item's work.
export const defectText = (n: WaitOf<'defect'>) =>
  t('factory.q.defect', { sha: short(n.fix), n: n.lines, subject: n.subject })
// A product's answer (d, its decision) to the question or the dispute that the human owes, when it waits for the human's
// confirm: each form of the two shows it with Confirm and No beside its own answer (the human, 2026-12-19). A decision on
// another matter, or one that takes an old verdict back, is no answer to it.
export const suggestionOf = (i: FactoryItem, d: FactoryDecision | undefined) => {
  const kind = needOf(i)?.kind,
    w = waitOf(i, 'ruling')
  return d
    && (kind === 'question' || kind === 'dispute')
    && d.subject === kind
    && !d.revises
    && w?.by === 'human'
    && w.decision === d.id
    ? { wait: w, d }
    : undefined
}
// A product's decision put to the human, in a line.
export const askText = (d: FactoryDecision) =>
  [
    t(`factory.ask.${d.outcome as 'confirm' | 'blocked' | 'unsure' | 'escalated'}`, {
      verdict: d.verdict ?? '',
      role: d.by.replace(/^product:/, ''),
    }),
    d.revises && t('factory.revises', { id: d.revises }),
  ]
    .filter(Boolean)
    .join(' · ')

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
    need = needOf(i),
    since = ago(now - i.updatedAt),
    held = heldWindow(i, c, now)
  if (need)
    return {
      text: t('factory.lane.needs', {
        why: [needText(need), 'text' in need && ago(now - need.since)].filter(Boolean).join(' · '),
      }),
      tone: 'need',
    }
  if (lane === 'blocked')
    return {
      text: `${BLOCKED_GLYPH} ${t('factory.lane.waits', { keys: openBlockers(i, items).join(' · ') })}`,
      tone: 'blocked',
    }
  const at = placeOf(i)
  const text = isOwn(at)
    ? itemWord(i)
    : at === 'build'
      ? t('factory.lane.building', { turns: i.turns, ago: since })
      : at === 'check'
        ? t('factory.lane.checking', { ago: since })
        : at === 'review'
          ? t('factory.lane.reviewing', { ago: since })
          : at === 'queued'
            ? t('factory.lane.queued', { n: queueIn(items, i.project).indexOf(i) + 1 })
            : at === 'proposed' || at === 'deferred' // atGate, narrowed for its words
              ? [t(`factory.lane.${at}`), whyLine(i.why)].filter(Boolean).join(' · ')
              : hasPr(at)
                ? t('factory.lane.pr')
                : at === 'accept'
                  ? t('factory.roleAccepts', { role: roleName(i.acceptor) })
                  : at === 'window'
                    ? held
                      ? t('factory.lane.held', { left: ago(held.left), days: held.days })
                      : t('factory.at.window')
                    : at === 'kept'
                      ? t('factory.lane.kept')
                      : at === 'accepted' && i.acceptedBy?.startsWith('role:')
                        ? t('factory.acceptedBy', { who: i.acceptedBy.slice(5) })
                        : at === 'escaped'
                          ? t('factory.lane.escaped', { why: whyLine(i.why) })
                          : itemWord(i)
  return { text: [text, ...waits(i)].join(' · '), tone: '' }
}

// Dollars to the cent, trailing zeros cut ($14, $5.5): a cap and what spends against it, not a turn's cost (look.ts usd).
export const trimDollars = (n: number) => `$${+n.toFixed(2)}`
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
// The ticket page (app work.tsx Item, TUI lane.ts): the ticket, its factory item and the item's journal (factory.list's
// log, the events DD-36's status comment is made of) as one lane.

// A ticket the line has no item for: its pips by its tracker category, on a plain code item's line.
const CODE_LINE = walkOf({ doc: false, plan: false, reviewers: 1, check: true, merge: false })
const ticketPips = (x?: Pick<Ticket, 'category'>): Pip[] => {
  const n = x?.category === 'done' ? CODE_LINE.length : x?.category === 'started' ? 0 : -1
  return CODE_LINE.map((_, k) => (k < n ? 'd' : k === n ? 'c' : ''))
}
// A step's name: a project's own by its title, else its name.
export const stepWord = (s: Pick<LineStep, 'id' | 'title'>) =>
  isOwn(s.id) ? (s.title ?? nameOf(s.id)) : t(`lane.st.${s.id}`)
// Its pips' steps in words.
const stepWords = (xs: readonly Pick<LineStep, 'id' | 'title'>[]) => xs.map(stepWord).join(' · ')
export const pipsTitle = (i?: Pick<FactoryItem, 'steps'>) => (i ? stepWords(i.steps) : stepWords(CODE_LINE))
export const pagePips = (i?: FactoryItem, x?: Pick<Ticket, 'category'>) => (i ? pipsOf(i) : ticketPips(x))

// A criterion of the ticket (its Acceptance criteria) with the latest review's answer; then the line's own (its
// kind's and the two fixed ones) as that review put them. evidence: the reviewer's, untrusted.
interface Crit {
  id?: string
  text: string
  mark: 'pass' | 'fail' | 'none'
  evidence?: string
}
const clean = (s: string) => s.replace(/^\[[ xX]\]\s*/, '').trim()
// amended: the human's new words for the run (FactoryItem.amended), in place of the ticket's.
export function critsOf(body: string, v?: FactoryVerdict, amended: FactoryItem['amended'] = []): Crit[] {
  const own = acceptanceOf(body).map((x) => clean(amended.find((a) => a.from === x)?.to ?? x)),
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
interface Blocker {
  key: string
  ticket?: Ticket
  open: boolean
}
export function blockersOf(
  v?: Pick<TicketView, 'blockedBy'>,
  i?: Pick<FactoryItem, 'blockedBy' | 'waits' | keyof Standing>,
): { list: Blocker[]; holds?: 'start' | 'merge' } {
  const keys = [...new Set([...(v?.blockedBy ?? []).map((x) => x.key), ...(i?.blockedBy ?? [])])]
  const list = keys.map((key): Blocker => {
    const x = v?.blockedBy?.find((y) => y.key === key)
    return {
      key,
      ...(x && { ticket: x }),
      open: x ? x.category !== 'done' && x.category !== 'canceled' : !!i && !!waitOf(i, 'blockers'),
    }
  })
  return {
    list,
    ...(list.some((b) => b.open) && {
      holds: i && isStarted(placeOf(i)) ? ('merge' as const) : ('start' as const),
    }),
  }
}

// The rail, oldest first: the item's journal as stations (a run before the current one folded into its run's), then
// the workspaces and PRs no run holds, then (dashed, mark f) the stations still ahead. reviews: the current run's PR's
// rounds (factory.reviews), a prReview station each in place of the PR's one review state; its window: the version it
// was released in.
// Its steps past build are stations (StepId), its plan and build one: its run.
type StationKind = Exclude<StepId, 'plan' | 'build'> | 'in' | 'gate' | 'queue' | 'run' | 'prReview' | 'human' | 'ws'
// The station it stands at now: c, or w when it waits for you.
export const isCurrent = (s: Pick<Station, 'mark'>) => s.mark === 'c' || s.mark === 'w'
// Who took a step: its agent, who decided it, else the line.
export const whoOf = (s: Station, i: FactoryItem) =>
  s.agent ?? s.by ?? (s.kind === 'run' && s.run === i.run ? agentOf(i) : null) ?? t('factory.card.line')
export interface Station {
  kind: StationKind
  title?: string // a project's step's (LineStep)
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
  round?: NonNullable<FactoryItem['review']> // the review's station while its round is under way
  review?: FactoryReview
  folded?: Station[] // an earlier run's own stations
  agent?: AgentKind // the current run's builder (run) or reviewer (review): pathOf
  cls?: string // the item's class, on its last go (pathOf)
  back?: { kind: Rework; why: string | null } // the rework that led to it (pathOf): the screens draw ↺ before it
}
// A review station's mark by its role (look.ts REVIEW_ROLE): approved done, changes asked failed, else current.
const REVIEW_MARK = { ok: 'd', err: 'x', warn: 'c' } as const
// A project's step: its title, else its name.
export const stationWord = (s: Pick<Station, 'kind' | 'title'>) =>
  s.kind.includes('/')
    ? (s.title ?? nameOf(s.kind as OwnStep))
    : t(`page.st.${s.kind as Exclude<StationKind, OwnStep>}`)
export const stationLabel = (s: Station) =>
  s.kind === 'run'
    ? t('page.st.run', { n: s.run ?? 1 })
    : s.review
      ? t('lane.card.review', { round: s.review.round })
      : s.kind === 'ws'
        ? (s.ws!.ws.branch ?? s.ws!.ws.name)
        : stationWord(s)
// A journal move's station on the rail: its step past build (in and the run have their own); hold: the human's, a park,
// not a step. An end is its line's last one.
const stationOf = (p: Place): StationKind | undefined =>
  p === 'hold'
    ? 'human'
    : p === 'plan' || p === 'build'
      ? undefined
      : isStep(p)
        ? p
        : p === 'accepted'
          ? 'accept'
          : isEnd(p) && p !== 'closed' && p !== 'dropped'
            ? 'window'
            : undefined

// The classes in order (FACTORY_CLASSES); an item's class with its limits, as a tip.
export const CLASS_NAMES = Object.keys(FACTORY_CLASSES)
export const classTip = (i: FactoryItem) =>
  t('factory.classTip', {
    cls: i.class ?? '',
    by: i.classBy ? t(`factory.classBy.${i.classBy}`) : '',
    usd: i.limits.maxUsd,
    turns: i.limits.maxTurns,
    n: i.limits.reviewers,
  })

// A gate proposal's verdicts other than go, each its key (the app's card, the TUI's card).
export const GATE_KEYS: Record<string, Exclude<GateVerdict, 'go'>> = {
  k: 'kill',
  d: 'defer',
  c: 'clarify',
  r: 'research',
}
export const GATE_KEY = Object.fromEntries(Object.entries(GATE_KEYS).map(([k, v]) => [v, k]))
export const gateVerdicts = (i: FactoryItem) => {
  const acts = actsOf(i, Date.now())
  return Object.values(GATE_KEYS).filter((v) => acts.includes(v))
}

// A factory card's acts, in order, the same on each screen (the human, 2026-11-29): the item's own (actsOf), choose as
// a button for each outcome of its step (outcomeText), a write batch's go as go (its unchanged rows) and goAll (its changed ones too); and those on
// no item: its run's product decision to confirm (ruling), its release's sign-off (signoff), a chat to refine its ticket.
const CARD = [
  'answer',
  'keep',
  'dropCriterion',
  'choose',
  'seen',
  'defect',
  'notDefect',
  'confirm',
  'rejectDecision',
  'go',
  'goAll',
  'kill',
  'defer',
  'clarify',
  'research',
  'sign',
  'signoff',
  'refine',
  'rerun',
  'skip',
  'rework',
  'already',
  'reviewAgain',
  'amend',
  'requeue',
  'toPr',
  'drop',
  'stop',
  'settle',
  'escape',
  'class',
] as const
export type CardAct = (typeof CARD)[number]
export function actsFor(
  i: FactoryItem,
  { ruling, signoff }: { ruling?: boolean; signoff?: boolean },
  now: number,
): CardAct[] {
  const on = new Set<string>(
    actsOf(i, now).flatMap((a) => (a === 'go' && i.writes ? i.writes.map((w) => (w.changed ? 'goAll' : 'go')) : [a])),
  )
  if (ruling) on.add('confirm').add('rejectDecision')
  if (signoff) on.add('signoff')
  if (refinable(i)) on.add('refine')
  return CARD.filter((a) => on.has(a))
}
// A step's outcome on its button: the line's own words in the language, a project's as its settings have it (data).
const OUTCOME: Record<string, 'factory.accept' | 'factory.reject' | 'factory.pass' | 'factory.fail'> = {
  accept: 'factory.accept',
  reject: 'factory.reject',
  pass: 'factory.pass',
  fail: 'factory.fail',
}
export const outcomeText = (o: string) => (Object.hasOwn(OUTCOME, o) ? t(OUTCOME[o]!) : o)
// A held item's answers.
export type ResolveAct = Extract<
  CardAct,
  'rerun' | 'skip' | 'rework' | 'already' | 'reviewAgain' | 'amend' | 'requeue' | 'toPr' | 'drop'
>
// Those that a button sends with nothing more to say.
export type PlainAct = Exclude<ResolveAct, 'amend'>
const isResolve = (a: ActId): a is ResolveAct => ACTS[a].on === 'hold'
export const resolveActs = (i: FactoryItem) => (waitOf(i, 'hold') ? actsOf(i, Date.now()).filter(isResolve) : [])
export const resolveLabel = (i: FactoryItem, a: ResolveAct) =>
  t(a === 'already' ? 'factory.doneAlready' : a === 'toPr' && failedReview(i) ? 'factory.toPrAnyway' : `factory.${a}`)
// Drop's confirm, on every screen: no call undoes it, the item comes back only as a new run.
export const dropAsk = (key: string, act: () => unknown) => ({
  text: t('factory.dropAsk', { key }),
  label: t('factory.drop'),
  act,
})

// The card's Diff: its workspace while its host lists it with its folder (not archived); else none, so no diff is asked
// of one gone.
export const itemWorkspace = (host: string, i: Pick<FactoryItem, 'workspace'>) =>
  i.workspace
    ? state.hosts.find((h) => h.name === host)?.workspaces.find((w) => w.id === i.workspace && !w.archivedAt)
    : undefined

// The card's limits: its cost of its cap, its turns of its cap, a code item's turns without a file change of
// FACTORY_LOOP.stallTurns.
export const limitsOf = (i: FactoryItem) => [
  t('factory.card.cost', { usd: trimDollars(i.costUsd), max: trimDollars(i.limits.maxUsd) }),
  t('factory.card.turns', { n: i.turns, max: i.limits.maxTurns }),
  ...(i.doc ? [] : [t('factory.card.stall', { n: i.stall, max: FACTORY_LOOP.stallTurns })]),
]

// The round under way, one line: "r2 · passed: 1 of 2" (the ticket page, the lane's card after "Reviewers").
export const roundLine = (r: NonNullable<FactoryItem['review']>) =>
  t('lane.roundProgress', { round: r.round, done: r.seat, n: r.seats })

// The key's item over each host's list (the Work page's, the TUI's ticket page's): in one of own's projects first (its
// card's), then the latest.
export const itemOf = (
  lists: { h: string; r: Pick<Result<'factory.list'>, 'items' | 'log'> }[],
  k: string,
  own: Card['projects'] = [],
) => {
  const mine = (h: string, i: FactoryItem) => own.some((g) => g.on.some((x) => x.h.name === h && x.p.id === i.project))
  return lists
    .flatMap(({ h, r }) => r.items.filter((i) => i.key === k).map((i) => ({ h, i, log: r.log })))
    .sort((a, b) => Number(mine(b.h, b.i)) - Number(mine(a.h, a.i)) || b.i.updatedAt - a.i.updatedAt)[0]
}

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
      ts: (moves.find((r) => isBegun(r.to)) ?? rs[0]!).ts,
      end: rs.at(-1)!.ts,
    }
    const st: Station[] = []
    moves.forEach((r, j) => {
      const next = moves[j + 1]
      if (r.to === 'dropped' || r.to === 'closed') {
        const last = st.at(-1) ?? head
        return void ((last.mark = 'x'), (last.reason ??= r.reason))
      }
      const prev = st.at(-1),
        kind = r.to === 'escaped' && prev ? prev.kind : stationOf(r.to) // a revert: of what it last landed as
      if (!kind) return
      // it ends where it stood (window → kept or escaped, accept → accepted → escaped): the same station
      if (r.from && isEnd(r.to) && prev?.kind === kind)
        return void Object.assign(prev, { ts: r.ts, reason: r.reason, mark: r.to === 'escaped' ? 'x' : 'd' })
      const s: Station = { kind, run, ts: r.ts, reason: r.reason, mark: r.to === 'escaped' ? 'x' : 'd' }
      if (
        (kind === 'review' || kind === 'check' || kind.includes('/'))
        && (next?.to === 'build' || next?.to === 'hold')
      )
        ((s.mark = 'x'), (s.reason = next.reason))
      // window: its PR merged (the merge station, its SHA; the line's own step stands there already), then its window
      const m: Station | undefined =
        baseOf(r.to) === 'window' && !(r.from && baseOf(r.from) === 'window')
          ? {
              ...(prev?.kind === 'merge' ? st.pop()! : { kind: 'merge', run }),
              ts: r.ts,
              reason: r.reason,
              mark: 'd',
            }
          : undefined
      if (m) s.reason = null
      const ps = kind === 'pr' ? s : m
      if (ps) {
        const p = prOf(kind === 'pr' ? r.reason : moves.find((x) => x.to === 'pr')?.reason)
        if (p) ((ps.pr = p), usedPr.add(p))
      }
      st.push(...(m ? [m] : []), s)
    })
    if (cur) {
      // the item as it stands: its latest station is the current one; its run's chat, its plan, its review
      const last = st.at(-1),
        now = needOf(i) ? 'w' : 'c'
      // held (merged, or accepted in its window): its journal may not have said it yet
      if (heldNow(i)) {
        const kind = stationOf(placeOf(i))!,
          rel = st.find((s) => s.kind === kind)
        if (rel) rel.mark = 'h'
        else st.push({ kind, run, mark: 'h', ts: rs.at(-1)!.ts })
      } else if (last && !isBegun(placeOf(i)) && !isEnd(placeOf(i))) last.mark = now
      else if (isBegun(placeOf(i))) head.mark = now
      // the review's station: the round under way (FactoryItem.review), else the run's latest verdict
      const revs = st.filter((s) => s.kind === 'review').at(-1)
      // the current station only: the run's last move went to review (a broadcast can come ahead of its log row)
      if (revs && i.review && moves.at(-1)?.to === 'review') revs.round = i.review
      else if (revs && i.verdict) revs.verdict = i.verdict
      const w = wsOf(i.workspace)
      if (w) ((head.ws = w), usedWs.add(w))
      const plan = w?.sessions.find((s) => s.id === builderOf(i)?.session)?.todos
      Object.assign(head, { item: i, ...(plan?.length && { plan }) })
      if (i.release) {
        const rel = st.find((s) => s.kind === 'window'),
          at = rs.find((r) => r.code === 'released')?.ts
        if (rel) rel.reason = i.release
        else st.push({ kind: 'window', run, mark: 'd', ts: at ?? rs.at(-1)!.ts, reason: i.release })
      }
    } else if (st.some((s) => s.mark === 'x')) head.mark = 'x'
    // a PR's review: the GitHub one, after its PR
    const rounds = cur
      ? reviews.map((r): Station => ({
          kind: 'prReview',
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
                  kind: 'prReview' as const,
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
          kind: 'prReview',
          mark: REVIEW_MARK[REVIEW_ROLE[p.review]],
          ts: Date.parse(p.mergedAt ?? p.updatedAt),
          pr: p,
        })
      if (p.state === 'merged') out.push({ kind: 'merge', mark: 'd', ts: Date.parse(p.mergedAt!), pr: p, reason: null })
    }
  // undated (a workspace's row from before created_at): first
  return [
    ...out.sort((a, b) => (a.ts || 0) - (b.ts || 0)),
    ...aheadOf(c, i).map((kind): Station => ({ kind, mark: 'f' })),
  ].map((s) => {
    const title = s.kind.includes('/') && i?.steps.find((x) => x.id === s.kind)?.title
    return title ? { ...s, title } : s
  })
}

// The stations still ahead: the item's steps past where it stands; with no item, a PR and its merge till one is merged.
function aheadOf(c: Pick<Card, 'prs'>, i?: FactoryItem): StationKind[] {
  if (!i)
    return c.prs.some((p) => p.state === 'merged')
      ? []
      : c.prs.some((p) => p.state === 'open')
        ? ['merge']
        : ['pr', 'merge']
  if (isEnd(placeOf(i)) || atGate(placeOf(i))) return []
  return i.steps.slice(i.steps.findIndex((s) => s.mark === 'now') + 1).flatMap(({ id }) => {
    const kind = id === 'window' && i.release ? undefined : stationOf(id)
    return kind ? [kind] : []
  })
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

// A journal move's by as the screens say it: the human → you, decide:<spec> → decide, opinion:<spec> → second
// opinion, product:<role> → product + watch (a product's decision takes effect only past its watch), role:<name> →
// the name, a rule as is; then its p (.96). null, the line's own move: ''.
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
        : k === 'opinion'
          ? t('factory.by.opinion')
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
  return { fast, product: rulingOf(mine.filter((d) => !d.question)) }
}
// Who decides a matter now (stagesOf): you (the product's decision pending the human), the product (asked of it), the
// watch (on the product's decision); null: no one of them. Decide's answers are in by the time they show: an unsure one
// asks the product in the same step (a product decision), else the matter is the human's, as the item's need says.
export const decidingOf = (s: ReturnType<typeof stagesOf>): 'you' | 'product' | 'watch' | null => {
  const d = s.product
  return d?.pending ? 'you' : d?.outcome === 'asked' ? 'product' : d?.outcome === 'watching' ? 'watch' : null
}
// A matter's rungs in order (stagesOf), the same in both clients: the fast answers (who: their models' byText, decide
// or second opinion); the product's decision (now: it
// decides); the watch's answer on it (now: it watches, an answer in already or not); the human's (now: it waits for them, else their answer); else
// settled, its verdict and who.
export type Rung =
  | { kind: 'decide'; who: string }
  | { kind: 'product' | 'human'; d: FactoryDecision; now: boolean }
  | { kind: 'watch'; d: FactoryDecision; w: FactoryDecision['watch']; now: boolean }
  | { kind: 'settled'; what: string }
export function rungsOf(s: ReturnType<typeof stagesOf>): Rung[] {
  const d = s.product,
    who = decidingOf(s),
    fast = [...new Set(s.fast.map((x) => byText(x.by, null)))].join(' · ') || t('factory.by.decide')
  if (!d)
    return [
      ...(s.fast.length > 0 ? [{ kind: 'decide', who: fast } as const] : []),
      {
        kind: 'settled',
        what: [s.fast.find((x) => answerWord(x.verdict))?.verdict, fast].filter(Boolean).join(' · '),
      },
    ]
  const rungs: (Rung | false)[] = [
    s.fast.length > 0 && { kind: 'decide', who: fast },
    { kind: 'product', d, now: who === 'product' },
    (who === 'watch' || !!d.watch) && { kind: 'watch', d, w: d.watch, now: who === 'watch' },
    who === 'you' || ANSWERED.includes(d.outcome)
      ? { kind: 'human', d, now: who === 'you' }
      : !who && { kind: 'settled', what: [d.verdict, byText(d.by, null)].filter(Boolean).join(' · ') },
  ]
  return rungs.filter((r): r is Rung => !!r)
}
// A decide answer as its rung says it: a yes/no/none is its bar alone, a choice (class, route) its word.
export const answerWord = (v: string | null) => (v && !['yes', 'no', 'none'].includes(v) ? v : '')

// The gate's verdict a journal row says (hostd's gateBy): a move out of the gate; a product's revision (a go of a
// dropped item, a kill of a queued one); research (deferred "after <its FP key>", or logged where it stands); a clarify
// (it stays proposed); an epic's go (it leaves, split into its tickets).
const VERDICT: Partial<Record<Place, GateVerdict>> = { queued: 'go', deferred: 'defer', dropped: 'kill' }
export function verdictOf(r: FactoryLog): GateVerdict | undefined {
  if (!r.from) return undefined
  if (r.from === 'dropped' && r.to === 'queued') return 'go'
  if (r.from === 'queued' && r.to === 'dropped') return 'kill'
  if (!atGate(r.from)) return undefined
  if (r.code === 'after' && (r.to === 'deferred' || r.from === r.to)) return 'research'
  if (r.from === r.to)
    return r.to === 'proposed' && (r.code === 'clarify' || r.code === 'clarifyBy') ? 'clarify' : undefined
  if (r.to === 'dropped' && (r.code === 'split' || r.code === 'splitSkipped')) return 'go'
  return VERDICT[r.to]
}

// A queue row's path, oldest first: each run's entry, each gate verdict (one step: who decided, its p), the rail's
// stations passed (railOf, none ahead, no run not started), then where it stands: at the gate, in the queue, or
// railOf's current.
export function pathOf(i: FactoryItem, log: FactoryLog[] = []): Station[] {
  const rows = log.filter((l) => l.key === i.key && l.project === i.project).sort((a, b) => a.ts - b.ts)
  const started = new Set(rows.filter((r) => isBegun(r.to)).map((r) => r.run))
  const steps = rows.flatMap((r): Station[] => {
    const by = byText(r.by, r.p),
      who = { run: r.run, ts: r.ts, reason: r.reason, ...(by && { by }) }
    if (!r.from) return [{ kind: 'in', mark: 'd', ...who }]
    const verdict = verdictOf(r)
    if (!verdict) return []
    return [{ kind: 'gate', mark: verdict === 'clarify' || verdict === 'kill' ? 'x' : 'd', gate: verdict, ...who }]
  })
  const now: Station[] = atGate(placeOf(i))
    ? [{ kind: 'gate', mark: needOf(i) ? 'w' : 'c', run: i.run }]
    : placeOf(i) === 'queued'
      ? [{ kind: 'queue', mark: rankable(i) ? 'c' : 'x', run: i.run }]
      : []
  const rail = railOf({ key: i.key, workspaces: [], prs: [] }, i, log).filter(
    (s) => s.kind !== 'in' && s.mark !== 'f' && !(s.kind === 'run' && !started.has(s.run!)),
  )
  // its own current step: railOf's (a requeued run's last station) is passed
  if (now.length) for (const s of rail) if (isCurrent(s)) s.mark = 'd'
  // who works the current run: its builder on its run, its reviewer on its last review; the class on the last go
  const mine = rail.filter((s) => s.run === i.run)
  const run = mine.find((s) => s.kind === 'run'),
    revs = mine.filter((s) => s.kind === 'review').at(-1),
    go = steps.filter((s) => s.gate === 'go').at(-1)
  const built = agentOf(i),
    judge = reviewerOf(i)
  if (run && built) run.agent = built
  if (revs && judge) revs.agent = judge.agent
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
export function trailOf(i: FactoryItem, log: FactoryLog[] = []): Station[] {
  const path = pathOf(i, log),
    at = placeOf(i),
    kind = isBegun(at) ? 'run' : at === 'escaped' && i.doc ? 'accept' : stationOf(at)
  if (path[0]?.kind !== 'in') path.unshift({ kind: 'in', mark: 'd' })
  if (!kind) return path
  if (isEnd(at)) {
    if (!path.some((s) => s.kind === kind)) path.push({ kind, mark: at === 'escaped' ? 'x' : heldNow(i) ? 'h' : 'd' })
  } else if (!path.some((s) => isCurrent(s) || s.mark === 'h'))
    path.push({
      kind,
      mark: at === 'window' ? 'h' : needOf(i) ? 'w' : 'c',
      run: i.run,
      agent: nowOf(i, 0)?.agent ?? undefined,
    })
  return path
}
// The moves that send an item back (↺): its check or review failed, or the human rejected it (built again); its
// builder stopped short (retry); its PR's head moved past the reviewed commit (reviewed again); the human requeued it.
const REWORK: Partial<Record<`${BasePlace}>${BasePlace}`, Rework>> = {
  'check>build': 'fail',
  'review>build': 'fail',
  'accept>build': 'fail',
  'pr>build': 'fail', // a project's step between the PR and its merge
  'merge>build': 'fail', // a conflict, a base that moved on, a failed merge test
  'pr>check': 'rereview',
  'pr>review': 'rereview',
  'merge>check': 'rereview',
  'merge>review': 'rereview',
  'hold>queued': 'requeue',
}
export const reworkOf = (r: Pick<FactoryLog, 'from' | 'to' | 'code'>): Rework | null =>
  r.from === 'build' && r.to === 'build' && r.code === 'retry'
    ? 'retry'
    : (r.from && REWORK[`${baseOf(r.from)}>${baseOf(r.to)}`]) || null
// A path step as one line: a gate step gate · go · decide .96 · its class, another its station and who moved it. Its
// agent is not in it: the screens draw it in its colour after.
// label: a station's word (a screen's own words; the app's stationLabel).
export const pathText = (s: Station, label: (s: Station) => string = stationLabel) =>
  (s.kind === 'gate' ? [label(s), s.gate && t(`factory.path.${s.gate}`), s.by, s.cls] : [label(s), s.by])
    .filter(Boolean)
    .join(' · ')
// The step a running item is at, the same on both screens: planning, its planner and wait; building, its builder and wait (its last turn failed at the
// provider, till the outage's until) or ask (its question is the human's); reviewing, its reviewer, its wait as the builder's
// and the entry that was out; a project's step, its agent and wait.
export const nowOf = (
  i: FactoryItem,
  now: number,
): { agent: AgentKind | null; mark?: 'wait' | 'ask'; fallback?: AgentKind | null } | null => {
  const out = waitOf(i, 'outage'),
    q = waitOf(i, 'question'),
    wait = out && (out.limit || (out.until ?? 0) > now) && { mark: 'wait' as const },
    at = stepChatOf(i)
  return placeOf(i) === 'build'
    ? { agent: agentOf(i), ...(wait || ((q?.by === 'human' || waitOf(i, 'approval')) && { mark: 'ask' as const })) }
    : placeOf(i) === 'review'
      ? { agent: at?.agent ?? null, ...wait, fallback: at?.fallback ?? null }
      : at || placeOf(i) === 'plan'
        ? { agent: at?.agent ?? null, ...wait }
        : null
}

// [factory.merge]'s facts M1–M9 and [factory.release]'s R1–R5 as a scale, from the wait its item carries (merge,
// release, its fact: factOf): those before it met (d), it the current (c), the rest ahead; no wait, or one of no
// fact (ready at …): all met.
export const MERGE_FACTS = ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8', 'M9'] as const
export const RELEASE_FACTS = ['R1', 'R2', 'R3', 'R4', 'R5'] as const
export function factsOf(
  wait: FactoryWhy | null | undefined,
  ids: readonly string[],
): { id: string; mark: 'd' | 'c' | '' }[] {
  const at = ids.indexOf(factOf(wait) ?? '')
  return ids.map((id, n) => ({ id, mark: at < 0 || n < at ? 'd' : n === at ? 'c' : '' }))
}
// A fact on its scale: met ✓, the current ✋ when it waits for the human, else ✕; ahead ·. Its role: met ok, the
// current the human's accent or err, ahead dim.
export const factGlyph = (f: ReturnType<typeof factsOf>[number]) =>
  f.mark === 'd' ? '✓' : f.mark === 'c' ? (HUMAN_FACTS.includes(f.id) ? '✋' : '✕') : '·'
export const factRole = (f: ReturnType<typeof factsOf>[number]) =>
  f.mark === 'd' ? 'ok' : f.mark === 'c' ? (HUMAN_FACTS.includes(f.id) ? 'accent' : 'err') : 'muted'
// The project's runs joined to its release candidate: landed, merged, not yet released.
export const candidateOf = (items: FactoryItem[]) =>
  items.filter((i) => baseOf(placeOf(i)) === 'window' && waitOf(i, 'release'))
// Its R1–R5: from its runs' wait; none left but the human's sign-off (signoff, its sha) pending, R5 the current one.
export const candidateFacts = (runs: FactoryItem[], signoff?: string) =>
  factsOf(
    (runs[0] && waitOf(runs[0], 'release')?.why) ?? (signoff ? because('R5', { sha: short(signoff) }) : null),
    RELEASE_FACTS,
  )
// The candidate's line after its facts: hold when all hold and the recipe runs in this tick (recipeRunning), else its
// runs' wait, or null.
export const releaseLine = (wait: FactoryWhy | null | undefined) =>
  wait?.code === 'recipeRunning' ? 'hold' : wait ? whyLine(wait) : null
