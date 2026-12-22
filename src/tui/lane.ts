import type { Ruling } from '../client/factory-act.ts'
import { advisedFirst, foremanOf } from '../client/foreman.ts'
import {
  askText,
  blockersOf,
  checklistOf,
  critsOf,
  GATE_KEY,
  gateVerdicts,
  itemOf,
  pagePips,
  PIP_GLYPH,
  PIP_ROLE,
  railOf,
  resolveLabel,
  type ResolveAct,
  reviewLine,
  runsOf,
  STATION_LOOK,
  type Shown,
  short,
  shownNeed,
  suggestionOf,
  type Pip,
  type Station,
  stationLabel,
  whyLine,
  roundLine,
  stationWord,
  outcomeText,
  defectText,
} from '../client/lane.ts'
import { BLOCKED_GLYPH, CRITERION_LOOK, REVIEW_ROLE, type Role, spent, itemWord, when } from '../client/look.ts'
import { currentTodo, todoCount } from '../client/steps.ts'
import { hasPr } from '../client/ticket-lane.ts'
import { writeEditOf, writeText } from '../client/tools.ts'
import type { Card } from '../client/work.ts'
// The TUI's ticket page (main.tsx showTicket): the app's blocks in its order (work.tsx Item) as coloured lines. Header,
// needs-you bar, blockers; then task | execution side by side, or under 100 columns one column, execution first.
import { kindName, t } from '../i18n/index.ts'
import {
  actsOf,
  type AskOption,
  type FactoryAct,
  type FactoryDecision,
  type FactoryItem,
  type FactoryLog,
  type FactoryReview,
  type FactoryWrite,
  perKind,
  type ProjectId,
  type WaitOf,
} from '../protocol.ts'
import type { TicketView } from '../tickets.ts'

// A write batch at the gate, as its popup's text: each row [x] checked, [ ] unchecked (off) or [-] changed in the tracker
// since; its op, ticket and why, then an edit's diff or the agent's text, fenced (shown, never rendered).
export const writesDoc = (ws: FactoryWrite[], off: number[]) =>
  ws
    .map((w, n) => {
      const x = writeText(w),
        ed = writeEditOf(w)
      const body = ed
        ? [
            ed.title !== undefined ? `- ${ed.was}\n+ ${ed.title}` : '',
            ...(ed.body?.lines.map((l) => `${l.k} ${l.s}`) ?? []),
          ]
            .filter(Boolean)
            .join('\n')
        : x.text
      return [
        `${w.changed ? '[-]' : off.includes(n) ? '[ ]' : '[x]'} ${n + 1} ${w.op.padEnd(8)} ${x.target}`,
        w.changed ? t('factory.writes.changed') : w.why,
        ...(body ? ['```', body, '```'] : []),
      ].join('\n')
    })
    .join('\n\n')

// A product's decision to confirm, as its popup's text: why, then its own text, fenced.
export const rulingDoc = (d: FactoryDecision) => [d.reason, ...(d.text ? ['', '```', d.text, '```'] : [])].join('\n')

export const optionLine = (o: AskOption, k: number) =>
  `${k + 1}. ${o.label}${o.description ? ` — ${o.description}` : ''}`

type Tone = 'text' | Role
export type Seg = [string, Tone?]
export type Line = Seg[]
// c: the key's card (work.ts), a bare one off the board; i, log: its factory item and its host's journal; kids: a
// child's item on the line; cost: the card's spend, else its item's.
export interface LaneData {
  v: TicketView
  c: Pick<Card, 'key' | 'workspaces' | 'prs' | 'turns'>
  i?: FactoryItem
  log: FactoryLog[]
  kids: (key: string) => FactoryItem | undefined
  cost?: number
  reviews?: FactoryReview[]
  ruling?: FactoryDecision // what its need (ruling) asks to confirm
}
export const WIDE = 100

// The review rounds of the PR of its current run as these lists have it (its item: own's projects first, itemOf), read
// again each time (hostd caches them): a new run without a PR has none, never the last run's. A failed read: none.
export const roundsFor = (
  lists: Parameters<typeof itemOf>[0],
  k: string,
  get: (host: string, p: { project: ProjectId; key: string; run: number }) => Promise<FactoryReview[]>,
  own?: Card['projects'],
): Promise<FactoryReview[]> => {
  const f = itemOf(lists, k, own)
  return f && hasPr(f.i, f.log)
    ? get(f.h, { project: f.i.project, key: k, run: f.i.run }).catch(() => [])
    : Promise.resolve([])
}

const PIP = (p: Pip): Seg => [PIP_GLYPH[p], PIP_ROLE[p]]
const MARK = (m: Station['mark']): Seg => [STATION_LOOK[m].glyph, STATION_LOOK[m].role]
// cut to w columns (… at the cut), padded to w with pad
export function fit(l: Line, w: number, pad = false): Line {
  const out: Line = []
  let n = 0
  for (const [s, tone] of l) {
    if (n >= w) break
    const room = w - n,
      cut = s.length > room ? `${s.slice(0, Math.max(0, room - 1))}…` : s
    out.push([cut, tone])
    n += cut.length
  }
  return pad && n < w ? [...out, [' '.repeat(w - n)]] : out
}
const pips = (p: Pip[]): Line => p.map(PIP)

// A waiting item's answers (resolveActs): their keys and words, the same in the needs-you bar, the ticket page and ^a.
export const RESOLVE_KEYS: Record<ResolveAct, string> = {
  rerun: 'r', // only where the rest but drop are not
  skip: 's',
  rework: 'r',
  already: 'a',
  reviewAgain: 'R',
  amend: 'E',
  requeue: 'q',
  toPr: 'p',
  drop: 'd',
}
export const resolveKeys = (i: FactoryItem, acts: ResolveAct[]) =>
  acts.map((a) => `${RESOLVE_KEYS[a]} ${resolveLabel(i, a)}`).join(' · ')

// A step's outcomes: the key, its word, the outcome. A document's a and r; a project's by number.
export const stepKeys = (w: WaitOf<'step'> | undefined): [string, string, string][] =>
  (w?.outcomes ?? []).map((o, n) => [
    !w!.question && o === 'accept' ? 'a' : !w!.question && o === 'reject' ? 'r' : String(n + 1),
    outcomeText(o),
    o,
  ])
const ACTED = ['go', 'ruling', 'merge', 'defect'] as const
type Acted = (typeof ACTED)[number]
export const hasActs = (n: Shown): n is { [K in Acted]: WaitOf<K> }[Acted] =>
  (ACTED as readonly string[]).includes(n.kind)
// The answers of the gate's, a decision's, a merge's and a late defect's need, their keys /factory's: the key, its word, the act. A write
// batch goes on only in /factory, where its rows show.
export type NeedAct = [key: string, word: string, act: FactoryAct | Ruling]
export const needActs = (i: FactoryItem, n: WaitOf<Acted>): NeedAct[] =>
  perKind<Acted, NeedAct[]>(
    {
      // the advised one first: the TUI has no main button
      go: () => {
        const pick = foremanOf(i)?.pick,
          acts: NeedAct[] = [
            ...(i.writes ? [] : [['g', t('factory.go'), { do: 'go' }] satisfies NeedAct]),
            ...gateVerdicts(i).map((v): NeedAct => [GATE_KEY[v]!, t(`factory.${v}`), { do: v }]),
          ]
        return pick ? acts.toSorted((a, b) => Number(b[2].do === pick) - Number(a[2].do === pick)) : acts
      },
      ruling: ({ decision }) => [
        ['y', t('factory.confirm'), { do: 'confirm', decision, ok: true }],
        ['n', t('factory.rejectDecision'), { do: 'confirm', decision, ok: false }],
      ],
      merge: ({ id }) => [['a', t('factory.accept.sha', { sha: short(id) }), { do: 'sign' }]],
      defect: () => [
        ['y', t('factory.defect'), { do: 'defect' }],
        ['n', t('factory.notDefect'), { do: 'notDefect' }],
      ],
    },
    n,
  )
export const keyWords = (xs: readonly [string, string, ...unknown[]][]) => xs.map(([k, w]) => `${k} ${w}`).join(' · ')
// The needs-you bar's keys, by need (main.tsx binds them): the key, its word.
const NEED_KEYS: Record<Exclude<Shown['kind'], Acted>, [string, string][]> = {
  question: [['a', 'factory.answer']],
  dispute: [
    ['k', 'factory.keep'],
    ['d', 'factory.dropCriterion'],
  ],
  approval: [['c', 'work.openChat']],
  step: [], // stepKeys
  report: [['n', 'factory.seen']],
  hold: [], // resolveKeys
  watch: [['c', 'work.openChat']],
  push: [],
}

export function laneLines(d: LaneData, cols: number): Line[] {
  const { v, c, i, log } = d,
    x = v.ticket
  const crits = critsOf(v.body || i?.prompt || '', i?.verdict, i?.amended),
    passed = crits.filter((y) => y.mark === 'pass').length
  const bl = blockersOf(v, i),
    rail = railOf(c, i, log, d.reviews),
    need = i && shownNeed(i),
    review = c.prs.find((p) => p.review)?.review
  const head: Line[] = [
    [
      [`‹ ${t('work.title')} › ${x.key} `, 'text'],
      [x.title, 'text'],
      [
        `   ${[i && kindName(i.kind), i?.class, x.tracker, x.assignee ?? t('ticket.unassigned'), v.priority && `${t('ticket.priority')} ${v.priority}`, v.parent && `${t('ticket.parent')} ${v.parent}`].filter(Boolean).join(' · ')}`,
        'muted',
      ],
    ],
    [
      ...pips(pagePips(i, x)),
      [
        `  ${[
          i ? itemWord(i) : x.state,
          i?.review && roundLine(i.review),
          crits.length && !i?.review && `${t('page.criteria')} ${passed}/${crits.length}`, // a round under way: not its count
          spent(c.turns ?? i?.turns ?? 0, d.cost ?? 0, true),
          `${t('page.runs')} ${runsOf(i, log)}`,
        ]
          .filter(Boolean)
          .join(' · ')}`,
      ],
      ...(review ? [[` · ${t('page.review')} `] as Seg, [t(`pr.review.${review}`), REVIEW_ROLE[review]] as Seg] : []),
    ],
  ]
  if (i && need) {
    const what =
      need.kind === 'question'
        ? need.text
        : need.kind === 'dispute'
          ? need.criterion
          : need.kind === 'approval'
            ? (need.questions[0]?.text ?? '')
            : need.kind === 'watch'
              ? need.note
              : need.kind === 'hold' || need.kind === 'merge'
                ? whyLine(need.why)
                : need.kind === 'go'
                  ? whyLine(i.why)
                  : need.kind === 'defect'
                    ? defectText(need)
                    : d.ruling
                      ? [askText(d.ruling), d.ruling.matter, d.ruling.reason].join(' · ')
                      : ''
    const keys =
      need.kind === 'hold'
        ? [resolveKeys(i, advisedFirst(i)), foremanOf(i)?.asks && `w ${t('foreman.ask')}`].filter(Boolean).join(' · ')
        : need.kind === 'step'
          ? keyWords(stepKeys(need))
          : hasActs(need)
            ? [keyWords(needActs(i, need)), foremanOf(i)?.asks && `w ${t('foreman.ask')}`].filter(Boolean).join(' · ')
            : [
                ...NEED_KEYS[need.kind],
                ...(need.kind === 'dispute' && actsOf(i, Date.now()).includes('stop') ? [['s', 'factory.stop']] : []),
                ...(foremanOf(i)?.asks ? [['w', 'foreman.ask']] : []),
              ]
                .map(([k, w]) => `${k} ${t(w as 'factory.keep')}`)
                .join(' · ')
    head.push([
      [`▌${t('page.needsYou')}  `, 'warn'],
      [
        `${(need.kind === 'step' && need.question) || t(`page.need.${need.kind}`)}${what ? `: ${what.replace(/\s+/g, ' ')}` : ''}`,
        'warn',
      ],
      [`   ${keys}`, 'muted'],
    ])
    if (need.kind === 'question')
      head.push(...(need.options ?? []).map((o, k): Line => [[`  ${optionLine(o, k)}`, 'warn']]))
    const f = foremanOf(i)
    if (f)
      head.push(
        [[`  ${f.head}`, f.tone || 'warn']],
        ...[f.reason, f.missing, f.does]
          .filter((x) => !!x)
          .flatMap((x) => Bun.wrapAnsi(x!, Math.max(20, cols - 6), { hard: true }).split('\n'))
          .map((l): Line => [[`    ${l}`, 'muted']]),
      )
    // what a product suggests, whole, its keys beside its first line
    const s = suggestionOf(i, d.ruling)
    if (s)
      head.push(
        [
          [`  ${askText(s.d)}`, 'warn'],
          [`   ${keyWords(needActs(i, s.wait))}`, 'muted'],
        ],
        ...[s.d.text, s.d.reason]
          .filter((x) => !!x)
          .flatMap((x) => Bun.wrapAnsi(x!, Math.max(20, cols - 6), { hard: true }).split('\n'))
          .map((l): Line => [[`    ${l}`, 'warn']]),
      )
  }
  if (bl.list.length)
    head.push([
      ...bl.list.flatMap((b): Seg[] =>
        b.open
          ? [
              [`${BLOCKED_GLYPH} ${b.key} ${b.ticket?.state ?? t('page.open')}`, 'err'],
              [` ${b.ticket?.title ?? ''}   `],
            ]
          : [[`✓ ${b.key} ${b.ticket?.state ?? t('page.done')}   `, 'muted']],
      ),
      ...(bl.holds
        ? [
            [
              t(`page.holds.${bl.holds}`, {
                keys: bl.list
                  .filter((b) => b.open)
                  .map((b) => b.key)
                  .join(', '),
              }),
              'muted',
            ] as Seg,
          ]
        : []),
    ])

  const task: Line[] = [[[t('page.task').toUpperCase(), 'muted']]]
  const body = v.body
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  task.push(
    ...body.slice(0, 6).map((l): Line => [[l]]),
    ...(body.length > 6 ? [[[`+${t('page.more')}`, 'muted']] as Line] : []),
    ...(!body.length ? [[[t('ticket.noBody'), 'muted']] as Line] : []),
  )
  if (crits.length)
    task.push(
      [],
      [[t('page.criteriaTitle').toUpperCase(), 'muted']],
      ...crits.flatMap((y): Line[] => [
        [[` ${CRITERION_LOOK[y.mark].glyph} `, CRITERION_LOOK[y.mark].role], [y.text]],
        ...(y.mark === 'fail' && y.evidence ? [[[`   ${y.evidence.replace(/\s+/g, ' ')}`, 'err']] as Line] : []),
      ]),
    )
  const checks = checklistOf(v.body)
  if (v.children?.length || checks.length)
    task.push(
      [],
      [[t('page.subtasks').toUpperCase(), 'muted']],
      ...(v.children ?? []).map((k): Line => {
        const o = d.kids(k.key)
        return [[` ${k.key} `], [`${k.title} `], ...pips(pagePips(o, k)), [` ${o ? itemWord(o) : k.state}`, 'muted']]
      }),
      ...(checks.length
        ? [
            [[` ${t('page.checklist')} ${checks.filter((y) => y.done).length}/${checks.length}`]] as Line,
            ...checks.map((y): Line => [[`  ${y.done ? '☑' : '☐'} ${y.text}`, y.done ? 'muted' : 'text']]),
          ]
        : []),
    )
  if (v.blocks?.length || v.related?.length)
    task.push(
      [],
      [[t('page.links').toUpperCase(), 'muted']],
      ...(v.blocks?.length
        ? [[[` ${t('ticket.blocks')} `, 'muted'], [v.blocks.map((y) => y.key).join(', ')]] as Line]
        : []),
      ...(v.related?.length
        ? [[[` ${t('ticket.related')} `, 'muted'], [v.related.map((y) => y.key).join(', ')]] as Line]
        : []),
    )
  // the last comments, a line each (the tracker's text: shown, never run)
  if (v.comments.length)
    task.push(
      [],
      [[`${t('ticket.comments').toUpperCase()} (${v.comments.length})`, 'muted']],
      ...v.comments.slice(-3).map((y): Line => [[` ${y.author} `, 'muted'], [y.body.replace(/\s+/g, ' ')]]),
    )

  const exec: Line[] = [[[t('page.execution').toUpperCase(), 'muted']]]
  const ahead = rail.filter((s) => s.mark === 'f'),
    timed = new Set<Line>() // a station's line: its time kept, the rest cut
  for (const s of rail.filter((y) => y.mark !== 'f')) {
    const label = stationLabel(s)
    const detail = s.folded
      ? s.folded.map((y) => `${y.mark === 'x' ? '✕' : '✓'} ${stationWord(y)}`).join(' · ')
      : s.kind === 'run' && s.item
        ? spent(s.item.turns, s.item.costUsd, true)
        : s.review
          ? `${t(`lane.verdict.${s.review.verdict}`)} · ${reviewLine(s.review)}`
          : s.round
            ? roundLine(s.round)
            : s.kind === 'review' && s.verdict
              ? t('page.verdict', { k: s.verdict.criteria.filter((y) => y.pass).length, n: s.verdict.criteria.length })
              : (s.kind === 'pr' || s.kind === 'prReview') && s.pr
                ? `#${s.pr.number}${s.pr.review ? ` ${t(`pr.review.${s.pr.review}`)}` : ''}${s.kind === 'pr' && s.pr.checks ? ` · ${t(`pr.checks.${s.pr.checks}`)}` : ''}`
                : s.kind === 'merge' && s.reason && /^[0-9a-f]{40}$/.test(s.reason)
                  ? s.reason.slice(0, 12)
                  : s.kind === 'ws'
                    ? s.ws!.host.name
                    : s.reason && !s.reason.startsWith('https://')
                      ? s.reason
                      : ''
    const l: Line = [
      MARK(s.mark),
      [` ${label.padEnd(10)} `, 'text'],
      [detail, s.mark === 'x' ? 'err' : 'muted'],
      ...(s.kind === 'run' && s.item && need ? [[`  ${t('page.needsYou')}`, 'warn'] as Seg] : []),
      [`  ${when(s.ts)}`, 'muted'],
    ]
    ;(exec.push(l), timed.add(l))
    if (s.plan) {
      const k = todoCount(s.plan).done,
        n = s.plan.length,
        now = currentTodo(s.plan)
      exec.push([
        [
          `   ${t('page.plan')} ${'▰'.repeat(Math.round((5 * k) / n))}${'▱'.repeat(5 - Math.round((5 * k) / n))} ${k}/${n}${now ? ` ${now.text}` : ''}`,
          'muted',
        ],
      ])
    }
    // a round's findings at path:line with their status, then the reviewer's conversation
    if (s.review)
      exec.push(
        ...s.review.findings.map((y): Line => [
          ['   └ ', 'muted'],
          [`${t(`lane.find.${y.status}`)} `, y.status === 'open' ? 'warn' : y.status === 'fixed' ? 'ok' : 'muted'],
          [`${y.path}${y.line !== null ? `:${y.line}` : ''} `, 'text'],
          [y.text.replace(/\s+/g, ' '), 'muted'],
        ]),
        ...(s.review.url
          ? [
              [
                ['   ', 'muted'],
                [`${t('lane.review.chat')} ${s.review.url}`, 'muted'],
              ] as Line,
            ]
          : []),
      )
    if (s.verdict && !s.verdict.pass)
      exec.push(
        ...s.verdict.criteria
          .filter((y) => !y.pass)
          .map((y): Line => [
            ['   └ ', 'muted'],
            [`✕ ${y.text}`, 'err'],
          ]),
      )
  }
  exec.push(...ahead.map((s): Line => [MARK('f'), [` ${stationWord(s)}`, 'muted']])) // one a line, as the stations behind

  const fitx = (l: Line, w: number): Line =>
    timed.has(l) && l.at(-1)![0].length < w ? [...fit(l.slice(0, -1), w - l.at(-1)![0].length), l.at(-1)!] : fit(l, w)
  const w = cols - 2,
    out = [...head.map((l) => fit(l, w)), []]
  if (cols < WIDE) return [...out, ...exec.map((l) => fitx(l, w)), [], ...task.map((l) => fit(l, w))]
  const lw = Math.floor((w - 3) * 0.45),
    rw = w - 3 - lw
  for (let j = 0; j < Math.max(task.length, exec.length); j++)
    out.push([...fit(task[j] ?? [], lw, true), ['   '], ...fitx(exec[j] ?? [], rw)])
  return out
}
