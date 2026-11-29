import { readFactory, readReady, readReviews } from '../../client/factory-reads.ts'
// /factory in the TUI (design-factory-floor §6): the app's Factory screen in monospace text, the same vocabulary
// (client/fmt.ts). On top the board's cells (LINE, WORK, YOU, WAIT, FAIL, a provider out; a zero dim), then the YOU
// strip (its first YOU_N entries, +N); then the Floor (the stations as columns from FLOOR_WIDE, else a list by station,
// the queue QUEUE_N and +N) or the Board (the phase columns). Each ticket is its key, COND and DETAIL. j/k move over
// the strip's entries and the view's tickets (a column's down, then the next column), enter opens its card (cardOf).
import { board, COLUMNS, fmt, type Fmt, type FmtCtx, oneSignoff, STATIONS } from '../../client/fmt.ts'
import { type InspectSection, inspectOf, inspectReads } from '../../client/inspect.ts'
import {
  acceptable,
  classable,
  classNames,
  classTip,
  decidingOf,
  escapable,
  GATE_KEYS,
  itemWorkspace,
  gateVerdicts,
  limitsOf,
  lineProjects,
  linkOf,
  needOf,
  needsYou,
  pathText,
  queueIn,
  rankBefore,
  short,
  stagesOf,
  stepsOf,
  stoppable,
  titleOf,
  refinable,
  refine,
  toPrOk,
  alreadyOk,
  reworkOk,
  type Station,
  whyLine,
  wipMax,
} from '../../client/lane.ts'
import { fmtTime, REWORK_GLYPH } from '../../client/look.ts'
import { key, notify, state, type Key } from '../../client/store.ts'
import type { Client } from '../../client/types.ts'
import { kindName, t } from '../../i18n/index.ts'
import { asProjectId } from '../../ids.ts'
import {
  GATE,
  RUNNING,
  type FactoryItem,
  type Params,
  type Project,
  type Session,
  type ProjectId,
  type Result,
  type ViewState,
  type WorkspaceId,
} from '../../protocol.ts'
import { askAnswer } from '../cards.tsx'
import { writesDoc } from '../lane.ts'
import { C } from '../views.tsx'
import { inspectLines } from './factory-inspect.ts'
import { cutCells, segW } from './factory-term.ts'
import type { Cell, Item, Pop, Run, SetPop } from './pop.ts'

type Lists = Record<string, Result<'factory.list'>>
export type FactoryView = 'floor' | 'board'
export const YOU_N = 3,
  QUEUE_N = 3,
  FLOOR_WIDE = 140
const KEY_W = 10

// A ticket on the screen: its host's list, its project, its item and its words; k: host/project/key.
export type Tok = {
  host: string
  r: Result<'factory.list'>
  id: ProjectId
  name: string
  i: FactoryItem
  f: Fmt
  k: string
}
// sessionsOf: a host's chats, for the chats awaiting an approval that Needs you counts (lane.ts needsYou).
type Hosts = {
  connectedHosts: () => string[]
  findProject: (host: string, id: ProjectId) => Project | undefined
  sessionsOf: (host: string) => readonly Pick<Session, 'id' | 'status'>[]
}

const ctxOf = (r: Result<'factory.list'>, id: ProjectId, now: number): FmtCtx => ({
  items: r.items.filter((i) => i.project === id),
  config: r.configured[id],
  decisions: r.decisions.filter((d) => d.project === id),
  halted: !!r.halted[id],
  mergeQueue: r.mergeQueue[id],
  providers: r.providers,
  release: r.releases?.[id],
  signoff: r.signoff?.[id],
  now,
})
// Every connected host's tickets on the line (a dropped one off it, but one back to its author) with their words; the
// YOU ones, a failure's first, then the oldest; the board's cells; the line stopped (all its projects halted).
export function factoryOf(fac: Lists, { connectedHosts, findProject, sessionsOf }: Hosts, now: number) {
  const shown = Object.entries(fac).filter(([h]) => connectedHosts().includes(h))
  const projects = shown.flatMap(([host, r]) =>
    lineProjects(r).map((id) => ({ host, r, id, name: findProject(host, id)?.name ?? id })),
  )
  const toks: Tok[] = projects.flatMap(({ host, r, id, name }) => {
    const x = ctxOf(r, id, now)
    return x
      .items!.filter((i) => i.state !== 'dropped' || i.notReady)
      .map((i) => ({ host, r, id, name, i, f: fmt(i, x), k: `${host}/${id}/${i.key}` }))
  })
  const failing = (i: FactoryItem) => (!!i.verdict && !i.verdict.pass) || !!i.dispute || i.state === 'waiting-human'
  const yous = oneSignoff(
    toks.filter((x) => x.f.cond === 'YOU'),
    (x) => x.r.signoff?.[x.id],
  ).sort((a, b) => +failing(b.i) - +failing(a.i) || a.i.updatedAt - b.i.updatedAt)
  // Needs you as the badge and serve's push count it; the YOU cell's rest (no item on the board): admissions, lessons,
  // decisions, chats.
  const needs = shown.reduce((n, [h, r]) => n + needsYou(r, sessionsOf(h)), 0)
  const stopped = !!projects.length && projects.every((p) => p.r.halted[p.id])
  const cells = board(
    toks.filter((x) => x.f.cond !== 'YOU' || yous.includes(x)).map((x) => x.f), // YOU as the strip counts it
    {
      work: toks.filter((x) => RUNNING.includes(x.i.state)).length,
      wip: wipMax(shown.map(([, r]) => r)),
      stopped,
      providers: shown.flatMap(([, r]) => r.providers),
      you: Math.max(0, needs - yous.length),
    },
  )
  // the projects whose settings do not read (hostd's settingsError), each its line under the tabs
  const broken = shown.flatMap(([host, r]) =>
    Object.keys(r.settingsError ?? {})
      .map(asProjectId)
      .map((id) => ({ host, id, name: findProject(host, id)?.name ?? id, error: r.settingsError?.[id] ?? '' })),
  )
  return { projects, toks, yous, cells, stopped, needs, broken }
}

// The question a YOU entry asks, in a line (the app's strip's).
export function questionOf({ i, f, r, id }: Tok) {
  const c = r.configured[id],
    so = r.signoff?.[id]
  return GATE.includes(i.state)
    ? t('factory.q.gate', { title: titleOf(i) })
    : i.state === 'pr' && acceptable(i, c)
      ? t('factory.q.merge', { sha: short(i.sha!), wait: whyLine(i.mergeWhy) })
      : f.phase === 'RELEASE' && so
        ? t('factory.q.signoff', { tag: r.releases?.[id]?.next ?? '', sha: short(so) })
        : i.asking?.to === 'human'
          ? i.asking.question
          : i.dispute
            ? `${i.dispute.criterion}: ${i.dispute.text}`
            : i.state === 'delivered'
              ? t('factory.q.accept', { title: titleOf(i) })
              : whyLine(i.why) || titleOf(i)
}

// COND (its object) and DETAIL in their colours: FAIL and STOP red, YOU the accent (the only one), WAIT warn.
const condFg = (f: Fmt) =>
  f.cond === 'FAIL' || f.cond === 'STOP' ? C.err : f.cond === 'YOU' ? C.accentText : f.cond === 'WAIT' ? C.warn : C.dim
export const condCells = (f: Fmt, gap = '  '): Cell[] => [
  ...(f.cond ? [[`${[f.cond, f.obj].filter(Boolean).join(' ')}${gap}`, condFg(f), 'b'] satisfies Cell] : []),
  [f.detail, f.cond ? C.text : C.dim],
]
const keyFg = (f: Fmt) => (f.cond === 'YOU' ? C.accentText : f.cond === 'FAIL' ? C.err : C.text)
export const boardCells = (cells: ReturnType<typeof board>): Cell[] =>
  cells.flatMap((c, n): Cell[] => [
    ...(n ? [[' · ', C.faint] satisfies Cell] : []),
    [
      c.text,
      !c.lit
        ? C.faint
        : c.id === 'you'
          ? C.accentText
          : c.id === 'fail' || c.id === 'line'
            ? C.err
            : c.id === 'out' || c.id === 'wait'
              ? C.warn
              : C.text,
      'b',
    ],
  ])

// A line of the screen: cells, and chips (a selectable ticket: its mark, its key, the rest; the selected one's mark is
// ›, its key reversed).
type Chip = { id: string; x: Tok; cells: Cell[] }
type Seg = Cell | Chip
const isChip = (s: Seg): s is Chip => typeof s === 'object' && !Array.isArray(s)
const segsW = (l: Seg[]) => l.reduce((n, s) => n + (isChip(s) ? segW(s.cells) : segW([s])), 0)
const chip = (id: string, x: Tok, rest: Cell[], keyW = KEY_W): Chip => ({
  id,
  x,
  cells: [[' ', C.dim], [x.i.key.padEnd(keyW), keyFg(x.f)], ...rest],
})
export function paint(l: Seg[], sel?: string): Cell[] {
  return l.flatMap((s): Cell[] => {
    if (!isChip(s)) return [s]
    if (s.id !== sel) return s.cells
    const [, k, ...rest] = s.cells
    return [['›', C.accentText, 'b'], k && k !== 'spin' ? [k[0], k[1], 'rev'] : ' ', ...rest].filter(
      (c): c is Cell => c !== ' ',
    )
  })
}
// cut to w columns, a chip's cells too
const cutSegs = (l: Seg[], w: number): Seg[] => {
  let room = w
  return l.flatMap((s): Seg[] => {
    if (room <= 0) return []
    const cs = isChip(s) ? s.cells : [s],
      cut = cutCells(cs, room)
    room -= segW(cut)
    return isChip(s) ? [{ ...s, cells: cut }] : cut
  })
}
const pad = (l: Seg[], w: number): Seg[] => {
  const c = cutSegs(l, w),
    n = segsW(c)
  return n < w ? [...c, [' '.repeat(w - n), C.dim]] : c
}

export type FactoryModel = { fac: Lists; fv?: FactoryView; cols: number; lines: number; now: number; sel?: string }
// The screen's rows inside its frame (cols − 4 wide, lines − 4 high, its keys under them) and its tickets in j/k's order.
export function factoryLayout(m: FactoryModel, hosts: Hosts) {
  const { cols, lines, fv = 'floor' } = m
  const w = cols - 4,
    h = lines - 4
  const o = factoryOf(m.fac, hosts, m.now)
  const order: Chip[] = []
  const rows: Seg[][] = [boardCells(o.cells)]
  const you = o.yous.slice(0, YOU_N)
  for (const x of you) {
    const c = chip(`you/${x.k}`, x, [], 0)
    c.cells.splice(1, 0, ['YOU ', C.accentText, 'b'])
    c.cells.push([` · ${x.f.detail}`.padEnd(Math.max(0, 26 - x.i.key.length)), C.accentText], [questionOf(x), C.dim])
    ;(order.push(c), rows.push([c]))
  }
  if (o.yous.length > YOU_N) rows.push([[`  ${t('factory.floor.more', { n: o.yous.length - YOU_N })}`, C.dim]])
  const tab = (v: FactoryView): Cell =>
    v === fv ? [`[${t(`factory.tab.${v}`)}]`, C.text, 'b'] : [` ${t(`factory.tab.${v}`)} `, C.dim]
  rows.push([], [tab('floor'), [' ', C.dim], tab('board')])
  for (const b of o.broken)
    rows.push([[`! ${b.name} · ${t('factory.settingsBroken', { error: b.error.replace(/\s+/g, ' ') })}`, C.err]])
  if (!o.projects.length) {
    if (!Object.keys(m.fac).length) rows.push([], [[t('common.loading'), C.dim]])
    else rows.push([], [[t('factory.empty'), C.text, 'b']], [[t('factory.emptyHow'), C.dim]])
    return { ...o, rows: rows.map((l) => cutSegs(l, w)), order }
  }
  const room = Math.max(4, h - rows.length - 1)
  const at = (phases: readonly string[]) => {
    const xs = o.toks.filter((x) => phases.includes(x.f.phase))
    // the queue in its order, each project's
    const proj = (x: Tok) => `${x.host}/${x.id}`
    return phases[0] === 'QUEUE'
      ? xs.sort(
          (a, b) =>
            proj(a).localeCompare(proj(b))
            || queueIn(a.r.items, a.id).indexOf(a.i) - queueIn(b.r.items, b.id).indexOf(b.i),
        )
      : xs
  }
  const ended = o.toks.filter((x) => x.f.phase === 'KEPT').length,
    failed = o.toks.filter((x) => x.f.phase === 'FAILED').length
  const foot: Seg[] = [
    [`KEPT ${ended}`, ended ? C.text : C.faint],
    [' · ', C.faint],
    [`FAILED ${failed}`, failed ? C.err : C.faint],
  ]
  // columns: a header, then two lines a ticket (its key; COND DETAIL), +N for those past the room (the queue past QUEUE_N)
  const columns = (cs: [string, readonly string[]][], tall: number) => {
    const cw = Math.max(8, Math.floor(w / cs.length))
    const cols_ = cs.map(([name, phases]) => {
      const xs = at(phases),
        cap = Math.max(1, Math.floor((tall - 1) / 2)),
        n = fv === 'floor' && name === 'QUEUE' ? Math.min(QUEUE_N, cap) : cap,
        fit = xs.length > n ? xs.slice(0, Math.max(0, n - (fv === 'floor' && name === 'QUEUE' ? 0 : 1))) : xs
      const ls: Seg[][] = [[[`${name} ${xs.length}`, xs.length ? C.text : C.faint, 'b']]]
      for (const x of fit) {
        const c = chip(x.k, x, [], 0)
        ;(order.push(c), ls.push([c], [['  ', C.dim], ...condCells(x.f, ' ')]))
      }
      if (fit.length < xs.length) ls.push([[` ${t('factory.floor.more', { n: xs.length - fit.length })}`, C.dim]])
      return ls
    })
    const deep = Math.max(...cols_.map((c) => c.length))
    for (let r = 0; r < deep; r++) rows.push(cols_.flatMap((c) => pad(c[r] ?? [], cw - 1).concat([[' ', C.dim]])))
  }
  if (fv === 'board') columns(Object.entries(COLUMNS), room)
  else if (cols >= FLOOR_WIDE)
    (columns(
      STATIONS.map((s) => [s, [s]]),
      room - 1,
    ),
      rows.push(foot))
  else {
    // a list by station, a ticket a line; the window keeps the selected one in view
    const list: Seg[][] = []
    for (const s of STATIONS) {
      const xs = at([s]),
        fit = s === 'QUEUE' ? xs.slice(0, QUEUE_N) : xs
      list.push(
        xs.length
          ? [[s, C.text, 'b']]
          : [
              [s.padEnd(KEY_W + 1), C.faint, 'b'],
              ['idle', C.faint],
            ],
      )
      for (const x of fit) {
        const c = chip(x.k, x, condCells(x.f))
        ;(order.push(c), list.push([['  ', C.dim], c]))
      }
      if (fit.length < xs.length) list.push([[`   ${t('factory.floor.more', { n: xs.length - fit.length })}`, C.dim]])
    }
    const tall = room - 1,
      on = list.findIndex((l) => l.some((s) => isChip(s) && s.id === m.sel)),
      from = list.length <= tall || on < 0 ? 0 : Math.max(0, Math.min(list.length - tall, on - Math.floor(tall / 2)))
    rows.push(...list.slice(from, from + tall), foot)
  }
  return { ...o, rows: rows.map((l) => cutSegs(l, w)), order }
}

// The legend (?): each code of the vocabulary and what it means.
export const legendLines = (): Cell[][] => [
  ...(
    [
      'BACKLOG',
      'GATE',
      'QUEUE',
      'BUILD',
      'CHECK',
      'INSPECT',
      'REVIEW',
      'MERGE',
      'HELD',
      'RELEASE',
      'KEPT',
      'DONE',
      'FAILED',
    ] as const
  ).map((p): Cell[] => [
    [p.padEnd(9), C.text, 'b'],
    [t(`factory.vocab.${p}`), C.dim],
  ]),
  [],
  [
    ['A'.padEnd(9), C.text, 'b'],
    [`LINE  ${t('factory.halt')} · ${t('factory.resume')}`, C.dim],
  ],
  [
    ['h'.padEnd(9), C.text, 'b'],
    [`${t('factory.card.open')} › ${t('factory.halt')} · ${t('factory.resume')}`, C.dim],
  ],
  [
    ['m'.padEnd(9), C.text, 'b'],
    [t('factory.met.open'), C.dim],
  ],
  [],
  ...(['FAIL', 'YOU', 'STOP', 'WAIT'] as const).map((c): Cell[] => [
    [c.padEnd(9), condFg({ phase: 'BUILD', cond: c, detail: '' }), 'b'],
    [t(`factory.vocab.${c}`), C.dim],
  ]),
]

export type FactoryActions = Hosts & {
  setPop: SetPop
  call: Client['call']
  run: Run
  tabTo: (k: Key | undefined) => unknown
  changesOf: (host: string, ws: WorkspaceId) => unknown // a workspace's changes (its branch against its base)
  showTicket: (
    k: string,
    origin?: string,
    start?: () => unknown,
    line?: { host: string; project: ProjectId },
  ) => Promise<unknown>
  viewsOf: (host: string, project: ProjectId) => string[]
  openView: (host: string, p: Params<'view.open'>) => unknown
  viewsPop: (
    title: string,
    rows: { name: string; state?: ViewState['state']; open: () => unknown; rebuild: () => unknown }[],
  ) => unknown
  rebuildView: (host: string, p: Params<'view.run'>, key: string) => unknown
}

// /factory's rows for the key router (pop-keys.ts): the screen's tickets in j/k's order, enter its card, → its ticket.
export function factoryItems(m: FactoryModel, a: FactoryActions): Item[] {
  return factoryLayout(m, a).order.map(({ id, x }) => ({
    id,
    left: x.i.key,
    right: '',
    run: () =>
      x.i.usageLimit ? (a.setPop(null), a.tabTo(key(x.host, x.i.usageLimit.session))) : a.setPop(cardOf(x, a, m.now)),
    view: () =>
      a.run(
        a.showTicket(x.i.key, a.findProject(x.host, x.id)?.approvedOrigin ?? undefined, undefined, {
          host: x.host,
          project: x.id,
        }),
      ),
    ...(x.i.state === 'queued'
      && !x.i.blocked && {
        shift: (d: -1 | 1) => {
          const before = rankBefore(x.r.items, x.i, d)
          if (before !== undefined)
            a.run(a.call(x.host, 'factory.rank', { project: x.id, key: x.i.key, before }).then(reload(a, x.host)))
        },
      }),
  }))
}
const reload = (a: Pick<FactoryActions, 'call'>, host: string) => () => readFactory(a.call, host)

// Who took a step: its agent, who decided it, else the line (the app's card's).
const whoOf = (s: Station, i: FactoryItem) =>
  s.agent ?? s.by ?? (s.kind === 'run' && s.run === i.run ? i.agent : null) ?? t('factory.card.line')
// Its history, a step a line: time, who, what (a rework ↺), its verdict; its reason or link under it.
export function historyLines({ i, r, id }: Tok): Cell[][] {
  return stepsOf(
    i,
    r.log.filter((l) => l.project === id),
  ).flatMap((s): Cell[][] => {
    const verdict = s.gate ?? (s.verdict ? (s.verdict.pass ? 'pass' : 'fail') : s.mark === 'x' ? 'fail' : null),
      bad = verdict === 'fail' || verdict === 'kill'
    const now = s.mark === 'c' || s.mark === 'w'
    return [
      [
        [(s.ts ? fmtTime(s.ts) : '').padEnd(7), C.dim],
        [`${whoOf(s, i)}`.padEnd(12), s.mark === 'f' ? C.faint : C.text],
        ...(s.back ? [[`${REWORK_GLYPH} `, C.warn] satisfies Cell] : []),
        [
          pathText(s),
          s.mark === 'x' ? C.err : s.mark === 'f' ? C.faint : now ? C.text : C.dim,
          ...(now ? (['b'] as const) : []),
        ] as Cell,
        ...(verdict ? [[` ${verdict}`, bad ? C.err : C.ok] satisfies Cell] : []),
      ],
      ...(s.reason
        ? [[[`${' '.repeat(19)}${linkOf(s.reason) ?? s.reason.replace(/\s+/g, ' ')}`, C.dim] satisfies Cell]]
        : []),
    ]
  })
}

// The ticket card (the app's factory-card.tsx), the same from the strip, the Floor and the Board: KEY · project ·
// kind, its title, PHASE COND DETAIL, the answer on top while it waits for the human (its question, dispute, document
// or verdict), its acts as letters, its history; i its details (the inspector's sections and its prompt).
export function cardOf(x: Tok, a: FactoryActions, now: number, more?: InspectSection[]): Extract<Pop, { k: 'choose' }> {
  const { host, r, id: project, i } = x,
    base = { project, key: i.key },
    c = r.configured[project]
  const { call, run, setPop } = a
  const title = `${i.key} · ${x.name} · ${kindName(i.kind)}`
  const acts: [string, string, () => unknown][] = []
  const act = (k: string, label: string, f: () => unknown) => acts.push([k, label, f])
  const send =
    <M extends 'factory.accept' | 'factory.dispute' | 'factory.gate' | 'factory.resolve'>(
      m: M,
      p: Omit<Params<M>, 'project' | 'key'>,
    ) =>
    () =>
      run(call(host, m, { ...base, ...p } as Params<M>))
  const chat = state.hosts.find((h) => h.name === host)?.sessions.find((s) => s.id === i.session)
  const open = chat ? () => a.tabTo(key(host, chat.id)) : undefined
  const need = needOf({ ...i, busy: undefined })
  const d = stagesOf(r.decisions ?? [], i).product, // fmt's: this run's
    ruling = d?.pending && d.outcome !== 'escalated' ? d : undefined
  const so = r.signoff?.[project]
  let doc: string | undefined, card: string | undefined
  if (need?.k === 'answer')
    act('a', t('factory.answer'), () =>
      setPop({
        k: 'rename',
        text: `${i.key}: ${need.question.replace(/\s+/g, ' ')}`,
        q: '',
        save: (text) =>
          text.trim()
            ? call(host, 'factory.answer', { ...base, text: askAnswer(text, need.options) }).then(reload(a, host))
            : Promise.reject(new Error(t('factory.answerField'))),
      }),
    )
  if (i.dispute && !i.dispute.product)
    (act('k', t('factory.keep'), send('factory.dispute', { verdict: 'keep' })),
      act('d', t('factory.dropCriterion'), send('factory.dispute', { verdict: 'drop' })))
  if (i.state === 'delivered' && i.acceptor === 'human') {
    ;((doc = i.result ?? ''), (card = titleOf(i)))
    act('a', t('factory.accept'), send('factory.accept', { verdict: 'accept' }))
    act('r', t('factory.reject'), send('factory.accept', { verdict: 'reject' }))
  } else if (i.report) {
    ;((doc = i.result ?? ''), (card = titleOf(i)))
    act('s', t('factory.seen'), send('factory.accept', { verdict: 'seen' }))
  }
  // the product's decision pending the human's confirm (fmt's YOU confirm), in whatever state it stands
  if (ruling) {
    ;((card = ruling.matter),
      (doc = [ruling.reason, ...(ruling.text ? ['', '```', ruling.text, '```'] : [])].join('\n')))
    act('y', t('factory.confirm'), () => run(call(host, 'factory.confirm', { project, decision: ruling.id, ok: true })))
    act('n', t('factory.rejectDecision'), () =>
      run(call(host, 'factory.confirm', { project, decision: ruling.id, ok: false })),
    )
  }
  if (GATE.includes(i.state)) {
    // a write batch: its rows as the agent wrote them (shown, never rendered); g applies those not changed since, G
    // re-confirms the changed ones too, on their tickets as they are now
    const rows = (i.writes ?? []).flatMap((w, n) => (w.changed ? [] : [n]))
    if (i.writes) doc = writesDoc(i.writes, [])
    if (!i.writes || rows.length)
      act('g', t('factory.go'), send('factory.gate', { verdict: 'go', ...(i.writes && { rows }) }))
    if (i.writes?.some((w) => w.changed))
      act('G', t('factory.writes.goAll'), send('factory.gate', { verdict: 'go', rows: i.writes.map((_, n) => n) }))
    // the app's verdict buttons, the same keys: k kill, d defer, c clarify (its note asked), r research
    const verdicts = gateVerdicts(i)
    for (const [k, v] of Object.entries(GATE_KEYS))
      if (verdicts.includes(v))
        act(
          k,
          t(`factory.${v}`),
          v === 'clarify'
            ? () =>
                setPop({
                  k: 'rename',
                  text: `${i.key}: ${t('factory.clarifyNote')}`,
                  q: '',
                  // an empty one goes too: hostd refuses it, its words shown
                  save: (note) =>
                    call(host, 'factory.gate', {
                      ...base,
                      verdict: 'clarify',
                      ...(note.trim() && { note: note.trim() }),
                    }).then(reload(a, host)),
                })
            : send('factory.gate', { verdict: v }),
        )
  }
  if (acceptable(i, c))
    act('a', t('factory.accept.sha', { sha: short(i.sha!) }), send('factory.accept', { verdict: 'accept' }))
  if (x.f.phase === 'RELEASE' && so)
    act('l', t('factory.signoff', { sha: short(so) }), () =>
      run(call(host, 'factory.release_signoff', { project, sha: so }).then(reload(a, host))),
    )
  if (refinable(i))
    act('f', t('factory.refine'), () => run(refine(call, host, i).then((s) => a.tabTo(key(host, s.id)))))
  // going to PR (busy): nothing to resolve till it lands
  if (i.state === 'waiting-human' && !i.busy) {
    // rework: the failed review's builder chat again at once, the human's note with it
    if (reworkOk(i))
      act('r', t('factory.rework'), () =>
        setPop({
          k: 'rename',
          text: `${i.key}: ${t('factory.reworkNote')}`,
          q: '',
          save: (note) =>
            call(host, 'factory.resolve', { ...base, to: 'rework', ...(note.trim() && { note: note.trim() }) }).then(
              reload(a, host),
            ),
        }),
      )
    if (alreadyOk(i)) act('a', t('factory.doneAlready'), send('factory.resolve', { to: 'already' }))
    act('q', t('factory.requeue'), send('factory.resolve', { to: 'queued' }))
    if (toPrOk(i, c) && !alreadyOk(i))
      act(
        'p',
        t(reworkOk(i) ? 'factory.toPrAnyway' : 'factory.toPr'),
        () => (notify(`${i.key}: ${t('lane.need.busy')}`), send('factory.resolve', { to: 'pr' })()),
      )
    if (!i.dispute) act('d', t('factory.drop'), send('factory.resolve', { to: 'dropped' }))
  }
  if (stoppable(i)) act('x', t('factory.stop'), () => run(call(host, 'factory.stop', base)))
  if (i.unsettled) act('u', t('factory.settle'), () => run(call(host, 'factory.settle', base).then(reload(a, host))))
  else if (escapable(i, now))
    act('e', t('factory.escape'), () =>
      setPop({
        k: 'rename',
        text: `${i.key}: ${t('factory.escapeWhy')}`,
        q: '',
        save: (why) =>
          why.trim()
            ? call(host, 'factory.escape', { ...base, reason: why.trim() }).then(reload(a, host))
            : Promise.reject(new Error(t('factory.escapeWhy'))),
      }),
    )
  // its class: a digit picks one (C at the gate, where c is clarify)
  const names = classNames(c)
  if (classable(i) && !i.writes)
    act(GATE.includes(i.state) ? 'C' : 'c', t('factory.classSet', { cls: i.class ?? '—' }), () =>
      setPop({
        k: 'choose',
        at: Date.now(),
        text: `${i.key}: ${i.class ? classTip(i) : t('factory.class')}`,
        hint: names.map((y, n) => `${n + 1} ${y}`).join(' · '),
        opts: Object.fromEntries(
          names.map((y, n) => [String(n + 1), () => run(call(host, 'factory.class', { ...base, class: y }))]),
        ),
      }),
    )
  // its views: v opens the one, or chooses among several
  const vns = a.viewsOf(host, project),
    vopen = (name: string) => a.openView(host, { ...base, name })
  if (vns.length)
    act('v', t('view.key'), () =>
      vns.length === 1
        ? vopen(vns[0]!)
        : a.viewsPop(
            t('view.chooser', { key: i.key }),
            vns.map((name) => ({
              name,
              state: i.views?.find((y) => y.name === name)?.state,
              open: () => vopen(name),
              rebuild: () => a.rebuildView(host, { ...base, name }, i.key),
            })),
          ),
    )
  if (open) act('o', t('tui.k.open'), open)
  // D: its branch's diff against its base, its workspace's changes (the app's Diff tab), while its host lists it
  const ws = itemWorkspace(host, i)
  if (ws) act('D', t('factory.card.diff'), () => a.changesOf(host, ws.id))
  // h: its project halted, or resumed (A: the whole line)
  const halt = !!r.halted[project]
  act('h', t(halt ? 'factory.resume' : 'factory.halt'), () =>
    run(call(host, 'factory.halt', { project, on: !halt }).then(reload(a, host))),
  )
  // i: its details, read (the line's facts, its reviews), then this card again with them
  const details = () =>
    (more
      ? Promise.resolve(undefined)
      : Promise.all([
          readReady(call, host, project, i.key).catch(() => undefined),
          readReviews(call, host, i).catch(() => undefined),
        ]).then(([ready, reviews]) => inspectReads(i, ready, reviews))
    ).then((v) =>
      setPop((p) =>
        p?.k === 'choose' && p.title === title
          ? {
              ...cardOf(
                x,
                a,
                now,
                more
                  ? undefined
                  : inspectOf(i, {
                      items: r.items,
                      log: r.log,
                      decisions: r.decisions ?? [],
                      config: c,
                      ...v,
                      now: Date.now(),
                    }),
              ),
              at: 0,
              up: p.up,
            }
          : p,
      ),
    )
  act('i', `${t('factory.card.details')} ${more ? '‹' : '›'}`, details)
  const deciding = decidingOf(stagesOf(r.decisions ?? [], i))
  const lines: Cell[][] = [
    [],
    ...(i.writes
      ? []
      : [
          [[t('factory.card.limits'), C.dim, 'b'] satisfies Cell],
          [[limitsOf(i, c).join(' · '), C.text] satisfies Cell],
          [],
        ]),
    [[t('factory.card.history'), C.dim, 'b']],
    ...historyLines(x),
    ...(more
      ? [
          [],
          [[t('factory.card.details'), C.dim, 'b'] satisfies Cell],
          ...inspectLines(more, 96, {
            ...(c?.product?.goal && { goal: c.product.goal }),
            where: t('factory.insp.where', { project: x.name, host }),
          }),
          [],
          [[t('factory.card.prompt'), C.dim, 'b'] satisfies Cell],
          ...i.prompt.split('\n').map((l): Cell[] => [[l, C.text]]),
        ]
      : []),
  ]
  return {
    k: 'choose',
    at: now,
    title,
    text: titleOf(i),
    fmt: [
      [x.f.phase.padEnd(9), C.text, 'b'],
      ...condCells(x.f),
      ...(deciding ? [[`  ${deciding}`, C.faint] satisfies Cell] : []),
    ],
    ...(i.asking && !i.dispute && { ask: i.asking }),
    ...(i.dispute && { dispute: i.dispute }),
    ...(i.verdict && { verdict: i.verdict }),
    ...(doc !== undefined && { doc }),
    ...(card && { card, note: '' }),
    story: lines,
    hint: `↑↓ ${t('factory.scroll')} · ${[...acts.filter(([k]) => k === 'i'), ...acts.filter(([k]) => k !== 'i')].map(([k, l]) => `${k} ${l}`).join(' · ')}`,
    opts: Object.fromEntries(acts.map(([k, , f]) => [k, f])),
  }
}
