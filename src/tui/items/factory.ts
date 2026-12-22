import { doAct } from '../../client/factory-act.ts'
import { unattended } from '../../client/factory-log.ts'
import { readFactory, readReady, readReviews } from '../../client/factory-reads.ts'
// /factory in the TUI (design-factory-floor §6): the app's Factory screen in monospace text, the same vocabulary
// (client/fmt.ts). On top the board's cells (LINE, WORK, YOU, WAIT, FAIL, a provider out; a zero dim), then the YOU
// strip (its first YOU_N entries, +N: enter unfolds); then the view: the foreman's feed (every YOU entry with its
// advice, so no strip, and what the line did without the human), the Floor (the stations as columns from FLOOR_WIDE, else a
// list by station, the queue QUEUE_N and +N) or the Board (the phase columns). Each ticket is its key, COND and DETAIL. j/k move over
// the strip's entries and the view's tickets (a column's down, then the next column), enter opens its card (cardOf).
import {
  factoryScreen,
  questionOf,
  type ScreenChat,
  type ScreenOther,
  type ScreenProject,
  type ScreenTok,
  signoffText,
} from '../../client/factory-screen.ts'
import { COLUMNS, type Fmt, QUEUE_N, STATIONS, YOU_N, type board } from '../../client/fmt.ts'
import { adviceLine, foremanOf } from '../../client/foreman.ts'
import { type InspectSection, inspectOf, inspectReads } from '../../client/inspect.ts'
import {
  actsFor,
  type CardAct,
  CLASS_NAMES,
  classTip,
  decidingOf,
  dropAsk,
  GATE_KEY,
  itemWorkspace,
  limitsOf,
  linkOf,
  pathText,
  rankBefore,
  short,
  stagesOf,
  trailOf,
  titleOf,
  whoOf,
  refine,
  failedReview,
  defectText,
} from '../../client/lane.ts'
import { fmtTime, REWORK_GLYPH } from '../../client/look.ts'
import { notify } from '../../client/notices.ts'
import { key, state, type Key } from '../../client/store.ts'
import type { Client } from '../../client/types.ts'
import { kindName, t } from '../../i18n/index.ts'
import {
  builderOf,
  type FactoryAct,
  rankable,
  type Params,
  type Project,
  type ProjectId,
  type Result,
  type ViewState,
  type WorkspaceId,
  toConfirm,
  waitOf,
  placeOf,
  atGate,
  needOf,
  foremanKind,
} from '../../protocol.ts'
import { askAnswer } from '../cards.tsx'
import { keyWords, rulingDoc, writesDoc, stepKeys } from '../lane.ts'
import { C } from '../views.tsx'
import { inspectLines } from './factory-inspect.ts'
import { cutCells, segW } from './factory-term.ts'
import { amendOpt, askKey, askOpt, draftOf, foremanDoc } from './lane-answer.ts'
import { closeBoth, sure, type Cell, type Item, type Pop, type Run, type SetPop } from './pop.ts'

type Lists = Record<string, Result<'factory.list'>>
const VIEWS = ['feed', 'floor', 'board'] as const
export type FactoryView = (typeof VIEWS)[number]
export const nextView = (v: FactoryView = 'feed') => VIEWS[(VIEWS.indexOf(v) + 1) % VIEWS.length]!
const FLOOR_WIDE = 140
const KEY_W = 10

// A ticket on the screen (client/factory-screen.ts).
export type Tok = ScreenTok
// sessionsOf: a host's chats, for the chats awaiting an approval that Needs you counts (lane.ts needsYou).
type Hosts = {
  connectedHosts: () => string[]
  findProject: (host: string, id: ProjectId) => Project | undefined
  sessionsOf: (host: string) => readonly ScreenChat[]
}
// The screen's model over every connected host's line (factory-screen.ts), the app's.
export const screenOf = (fac: Lists, { connectedHosts, sessionsOf }: Hosts, now: number) =>
  factoryScreen(
    fac,
    {
      connected: connectedHosts(),
      projectsOf: (host) => state.hosts.find((h) => h.name === host)?.projects ?? [],
      sessionsOf,
    },
    now,
  )

// COND (its object) and DETAIL in their colours: FAIL and STOP red, YOU the accent (the only one), WAIT warn.
const condFg = (f: Fmt) =>
  f.cond === 'FAIL' || f.cond === 'STOP' ? C.err : f.cond === 'YOU' ? C.accentText : f.cond === 'WAIT' ? C.warn : C.dim
const condCells = (f: Fmt, gap = '  '): Cell[] => [
  ...(f.cond ? [[`${[f.cond, f.obj].filter(Boolean).join(' ')}${gap}`, condFg(f), 'b'] satisfies Cell] : []),
  [f.detail, f.cond ? C.text : C.dim],
]
const keyFg = (f: Fmt) => (f.cond === 'YOU' ? C.accentText : f.cond === 'FAIL' ? C.err : C.text)
const boardCells = (cells: ReturnType<typeof board>): Cell[] =>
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
// release: the project whose release waits for the sign-off, in a ticket's place; other: what waits on no item; more: the strip's fold.
type Chip = { id: string; cells: Cell[] } & (
  | { x: Tok; release?: undefined; other?: undefined; more?: undefined }
  | { x?: undefined; release: ScreenProject; other?: undefined; more?: undefined }
  | { x?: undefined; release?: undefined; other: ScreenOther; more?: undefined }
  | { x?: undefined; release?: undefined; other?: undefined; more: true }
)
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

export type FactoryModel = {
  fac: Lists
  fv?: FactoryView
  all?: boolean
  cols: number
  lines: number
  now: number
  sel?: string
}
// The screen's rows inside its frame (cols − 4 wide, lines − 4 high, its keys under them) and its tickets in j/k's order.
export function factoryLayout(m: FactoryModel, hosts: Hosts) {
  const { cols, lines, fv = 'feed' } = m
  const w = cols - 4,
    h = lines - 4
  const o = screenOf(m.fac, hosts, m.now)
  const order: Chip[] = []
  const rows: Seg[][] = [boardCells(o.cells)]
  const youCells = (name: string, what: string, q: string): Cell[] => [
    [' ', C.dim],
    ['YOU ', C.accentText, 'b'],
    [name, C.accentText],
    [` · ${what}`.padEnd(Math.max(0, 26 - name.length)), C.accentText],
    [q, C.dim],
  ]
  const releases = o.signoffs.map((p): Chip => ({
    id: `you/${p.host}/${p.id}/signoff`,
    release: p,
    cells: youCells(p.releases?.next ?? p.name, 'sign off', signoffText(p)),
  }))
  const others = o.others.map((e): Chip => ({
    id: `you/${e.k}`,
    other: e,
    cells: youCells(e.key, e.what, e.q.replace(/\s+/g, ' ')),
  }))
  const on = o.yous.map((x): Chip => ({ id: `you/${x.k}`, x, cells: youCells(x.i.key, x.f.detail, questionOf(x)) }))
  // folded, YOU_N of them, releases before items: no other row of this screen says one. The +N under them unfolds the
  // rest; a window of them keeps the selected one in view where the screen has no room for all
  const total = on.length + releases.length + others.length
  const items = on.slice(0, m.all ? total : Math.max(0, YOU_N - releases.length))
  const you = [...items, ...releases, ...others].slice(0, m.all ? total : YOU_N)
  if (total > YOU_N)
    you.push({
      id: 'you/more',
      more: true,
      cells: [
        [' ', C.dim],
        [m.all ? t('factory.you.less') : t('factory.floor.more', { n: total - you.length }), C.dim],
      ],
    })
  const tallest = Math.max(YOU_N + 1, h - 14),
    sel = you.findIndex((c) => c.id === m.sel),
    top = Math.max(0, Math.min(you.length - tallest, sel - Math.floor(tallest / 2)))
  if (fv !== 'feed') {
    order.push(...you)
    rows.push(...you.slice(top, top + tallest).map((c) => [c]))
  }
  const tab = (v: FactoryView): Cell =>
    v === fv ? [`[${t(`factory.tab.${v}`)}]`, C.text, 'b'] : [` ${t(`factory.tab.${v}`)} `, C.dim]
  rows.push(
    [],
    VIEWS.flatMap((v, n): Seg[] => [...(n ? [[' ', C.dim] satisfies Cell] : []), tab(v)]),
  )
  // on the feed its entry says it
  const said = (b: { host: string; id: string }) =>
    fv === 'feed' && o.others.some((e) => e.what === 'settings' && e.host === b.host && e.project === b.id)
  for (const b of o.broken.filter((b) => !said(b)))
    rows.push([[`! ${b.name} · ${t('factory.settingsBroken', { error: b.error.replace(/\s+/g, ' ') })}`, C.err]])
  if (!o.projects.length && !(fv === 'feed' && total)) {
    if (!o.none) rows.push([], [[t('common.loading'), C.dim]])
    else rows.push([], [[t('factory.empty'), C.text, 'b']], [[t('factory.emptyHow'), C.dim]])
    return { ...o, rows: rows.map((l) => cutSegs(l, w)), order }
  }
  if (fv === 'feed') {
    const cards = [...on, ...releases, ...others]
    order.push(...cards)
    const waits = cards.flatMap((c): Seg[][] => {
      const f = c.x && foremanOf(c.x.i)
      return [[c], ...(f ? [[[`     ${adviceLine(f)}`, C.dim]] satisfies Seg[]] : [])]
    })
    const alone = unattended(o.projects).map((l): Seg[] => [
      [`${fmtTime(l.at, m.now)}  `, C.dim],
      ...(l.key ? [[`${l.key} `, C.text, 'b'] satisfies Cell] : []),
      ...l.segs.map(([text, role]): Cell => [text.replace(/\s+/g, ' '), C[role]]),
      ...(o.projects.length > 1 ? [[` · ${l.p.name}`, C.dim] satisfies Cell] : []),
    ])
    const body: Seg[][] = [
      [[cards.length ? t('factory.feed.waits', { n: cards.length }) : t('factory.feed.none'), C.text, 'b']],
      ...waits,
      ...(alone.length ? [[], [[t('factory.feed.alone'), C.text, 'b'] satisfies Cell], ...alone] : []),
    ]
    const tall = Math.max(4, h - rows.length - 1),
      at = body.findIndex((l) => l.some((s) => isChip(s) && s.id === m.sel)),
      // the last entry's window goes on to what is under it: no key moves there
      last = cards.length > 0 && cards.at(-1)!.id === m.sel,
      from = Math.max(0, Math.min(body.length - tall, last ? at : at - Math.floor(tall / 2)))
    rows.push([], ...body.slice(from, from + tall))
    return { ...o, rows: rows.map((l) => cutSegs(l, w)), order }
  }
  const room = Math.max(4, h - rows.length - 1)
  // the queue in its order, each project's (the model's)
  const at = (phases: readonly string[]) => o.toks.filter((x) => phases.includes(x.f.phase))
  const ended = o.kept,
    failed = o.failed.length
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
  rebuildView: (host: string, p: Params<'view.run'>) => unknown
}

// /factory's rows for the key router (pop-keys.ts): the screen's tickets in j/k's order, enter its card, → its ticket.
export function factoryItems(m: FactoryModel, a: FactoryActions): Item[] {
  return factoryLayout(m, a).order.map(({ id, x, release, other, more }): Item => {
    if (release) return { id, left: release.name, right: '', run: () => a.setPop(releaseOf(release, a, m.now)) }
    if (more)
      return {
        id,
        left: '',
        right: '',
        keep: true, // the screen stays under it
        run: () => a.setPop((p) => (p?.k === 'menu' && p.kind === 'factory' ? { ...p, unfold: !p.unfold } : p)),
      }
    if (other) return { id, left: other.key, right: '', run: () => openOther(other, a, m.now) }
    return {
      id,
      left: x.i.key,
      right: '',
      run: () => {
        const out = waitOf(x.i, 'outage')
        if (out?.limit && out.session) return (a.setPop(null), a.tabTo(key(x.p.host, out.session)))
        a.setPop(cardOf(x, a, m.now))
      },
      view: () =>
        a.run(
          a.showTicket(x.i.key, a.findProject(x.p.host, x.p.id)?.approvedOrigin ?? undefined, undefined, {
            host: x.p.host,
            project: x.p.id,
          }),
        ),
      ...(rankable(x.i) && {
        shift: (d: -1 | 1) => {
          const before = rankBefore(x.p.r.items, x.i, d)
          if (before !== undefined)
            a.run(doAct(a.call, x.p.host, x.i, { do: 'rank', before }).then(reload(a, x.p.host)))
        },
      }),
    }
  })
}
// A project's release that waits for the human: its question, l signs it off.
const releaseOf = (p: ScreenProject, a: FactoryActions, now: number): Pop => ({
  k: 'choose',
  at: now,
  title: p.name,
  text: signoffText(p),
  hint: `l ${t('factory.signoff', { sha: short(p.signoff!) })}`,
  opts: { l: () => signOff(p, a) },
})
const signOff = (p: Pick<ScreenProject, 'host' | 'id' | 'signoff'>, a: FactoryActions) =>
  a.run(a.call(p.host, 'factory.release_signoff', { project: p.id, sha: p.signoff! }).then(reload(a, p.host)))
// What waits for you on no item: a chat opens; a decision, a lesson and an admission are answered; broken settings say why.
function openOther(e: ScreenOther, a: FactoryActions, now: number) {
  if (e.what === 'approval') return (a.setPop(null), a.tabTo(key(e.host, e.chat.id)))
  const project = e.project
  const pop = (acts: [string, string, () => Promise<unknown>][], o: Partial<Extract<Pop, { k: 'choose' }>> = {}) =>
    a.setPop({
      k: 'choose',
      at: now,
      title: e.name,
      text: `${e.key}: ${e.q}`,
      hint: keyWords(acts),
      opts: Object.fromEntries(acts.map(([k, , f]) => [k, () => a.run(f().then(reload(a, e.host)))])),
      ...o,
    })
  if (e.what === 'decision') {
    const d = e.decision,
      rule = (ok: boolean) => () => a.call(e.host, 'factory.confirm', { project, decision: d.id, ok })
    return pop(
      toConfirm(d)
        ? [
            ['y', t('factory.confirm'), rule(true)],
            ['n', t('factory.rejectDecision'), rule(false)],
          ]
        : [],
      { card: d.matter, doc: rulingDoc(d) },
    )
  }
  if (e.what === 'lesson') {
    const l = e.lesson,
      rule = (verdict: 'approve' | 'reject', text?: string) =>
        a.call(e.host, 'factory.lesson', { project, id: l.id, verdict, ...(text && { text }) }).then(reload(a, e.host))
    // approved in its own words, the text edited first (as the app's field)
    const approve = () =>
      a.setPop({
        k: 'rename',
        text: `${e.key}: ${t('factory.lessonText')}`,
        q: l.text,
        save: (x) =>
          x.trim()
            ? rule('approve', x.trim() !== l.text ? x.trim() : undefined).then(() => a.setPop(closeBoth))
            : Promise.reject(new Error(t('factory.lessonText'))),
      })
    return pop([], {
      card: t('factory.lessonText'),
      doc: l.text,
      hint: `y ${t('factory.approve')} · n ${t('factory.reject')}`,
      opts: { y: approve, n: () => a.run(rule('reject')) },
    })
  }
  pop(
    e.what === 'admission'
      ? [['e', t('factory.evalAgain'), () => a.call(e.host, 'factory.watch_eval', { project })]]
      : [],
  )
}
const reload = (a: Pick<FactoryActions, 'call'>, host: string) => () => readFactory(a.call, host)

// Its history, a step a line: time, who, what (a rework ↺), its verdict; its reason or link under it.
function historyLines({ i, p }: Tok): Cell[][] {
  return trailOf(i, p.log).flatMap((s): Cell[][] => {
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
  const {
      p: { host, r, id: project, name, config: c, signoff: so, halted },
      i,
    } = x,
    base = { project, key: i.key }
  const { call, run, setPop } = a
  const title = `${i.key} · ${name} · ${kindName(i.kind)}`
  const acts: [string, string, () => unknown][] = []
  const act = (k: string, label: string, f: () => unknown) => acts.push([k, label, f])
  const send = (x: FactoryAct) => () => run(doAct(call, host, i, x))
  const chat = state.hosts.find((h) => h.name === host)?.sessions.find((s) => s.id === builderOf(i)?.session)
  const open = chat ? () => a.tabTo(key(host, chat.id)) : undefined
  const q = waitOf(i, 'question'),
    dispute = waitOf(i, 'dispute')
  const d = stagesOf(r.decisions ?? [], i).product, // fmt's: this run's
    ruling = d && toConfirm(d) ? d : undefined
  let doc: string | undefined, card: string | undefined
  // its document or matter on top: a delivered one's or a report's result, the decision pending, a write batch's rows
  // as the agent wrote them (shown, never rendered)
  if (waitOf(i, 'step')?.by === 'human' || waitOf(i, 'report'))
    ((doc = i.result ?? ''), (card = waitOf(i, 'step')?.question ?? titleOf(i)))
  const need = needOf(i)
  if (need?.kind === 'defect') card = defectText(need)
  const f = foremanOf(i) // the foreman's advice
  if (f?.reason || f?.talk.length) ((card = f.head), (doc = foremanDoc(f)))
  if (ruling) ((card = ruling.matter), (doc = rulingDoc(ruling)))
  if (atGate(placeOf(i)) && i.writes) doc = writesDoc(i.writes, [])
  // a note asked first, then sent with it (an empty one goes too where hostd refuses it, its words shown)
  const asked =
    (text: string, save: (s: string) => Promise<unknown>, draft = '') =>
    () =>
      setPop({ k: 'rename', text: `${i.key}: ${text}`, q: draft, save })
  const names = CLASS_NAMES
  // each act (lane.ts actsFor), its key, label and call
  const ACT: Record<Exclude<CardAct, 'choose'>, () => [string, string, () => unknown]> = {
    answer: () => [
      'a',
      t('factory.answer'),
      asked(
        q?.text.replace(/\s+/g, ' ') ?? '',
        (text) =>
          text.trim()
            ? doAct(call, host, i, { do: 'answer', text: askAnswer(text, q?.options) }).then(reload(a, host))
            : Promise.reject(new Error(t('factory.answerField'))),
        draftOf(i),
      ),
    ],
    keep: () => ['k', t('factory.keep'), send({ do: 'keep' })],
    dropCriterion: () => ['d', t('factory.dropCriterion'), send({ do: 'dropCriterion' })],
    seen: () => ['s', t('factory.seen'), send({ do: 'seen' })],
    defect: () => ['y', t('factory.defect'), send({ do: 'defect' })],
    notDefect: () => ['n', t('factory.notDefect'), send({ do: 'notDefect' })],
    confirm: () => [
      'y',
      t('factory.confirm'),
      () => run(call(host, 'factory.confirm', { project, decision: ruling!.id, ok: true })),
    ],
    rejectDecision: () => [
      'n',
      t('factory.rejectDecision'),
      () => run(call(host, 'factory.confirm', { project, decision: ruling!.id, ok: false })),
    ],
    // g applies the rows not changed since, G re-confirms the changed ones too, on their tickets as they are now
    go: () => [
      'g',
      t('factory.go'),
      send({
        do: 'go',
        ...(i.writes && { rows: i.writes.flatMap((w, n) => (w.changed ? [] : [n])) }),
      }),
    ],
    goAll: () => ['G', t('factory.writes.goAll'), send({ do: 'go', rows: (i.writes ?? []).map((_, n) => n) })],
    // the app's verdict buttons, the same keys: k kill, d defer, c clarify (its note asked), r research
    kill: () => [
      GATE_KEY.kill!,
      t('factory.kill'),
      () => sure(setPop, t('factory.killAsk', { key: i.key }), send({ do: 'kill' })),
    ],
    defer: () => [GATE_KEY.defer!, t('factory.defer'), send({ do: 'defer' })],
    research: () => [GATE_KEY.research!, t('factory.research'), send({ do: 'research' })],
    clarify: () => [
      GATE_KEY.clarify!,
      t('factory.clarify'),
      asked(
        t('factory.clarifyNote'),
        (note) => doAct(call, host, i, { do: 'clarify', note: note.trim() }).then(reload(a, host)),
        draftOf(i),
      ),
    ],
    sign: () => ['a', t('factory.accept.sha', { sha: short(i.sha!) }), send({ do: 'sign' })],
    signoff: () => ['l', t('factory.signoff', { sha: short(so!) }), () => signOff(x.p, a)],
    refine: () => ['f', t('factory.refine'), () => run(refine(call, host, i).then((s) => a.tabTo(key(host, s.id))))],
    // rework: the failed review's builder chat again at once, the human's note with it
    rework: () => [
      'r',
      t('factory.rework'),
      asked(
        t('factory.reworkNote'),
        (note) =>
          doAct(call, host, i, { do: 'rework', ...(note.trim() && { note: note.trim() }) }).then(reload(a, host)),
        draftOf(i),
      ),
    ],
    rerun: () => ['r', t('factory.rerun'), send({ do: 'rerun' })],
    skip: () => ['s', t('factory.skip'), send({ do: 'skip' })],
    already: () => ['a', t('factory.doneAlready'), send({ do: 'already' })],
    reviewAgain: () => ['R', t('factory.reviewAgain'), send({ do: 'reviewAgain' })],
    amend: () => ['E', t('factory.amend'), () => amendOpt(i, { host, setPop, call, after: reload(a, host) })],
    requeue: () => ['q', t('factory.requeue'), send({ do: 'requeue' })],
    toPr: () => [
      'p',
      t(failedReview(i) ? 'factory.toPrAnyway' : 'factory.toPr'),
      () => (notify(`${i.key}: ${t('lane.need.push')}`), send({ do: 'toPr' })()),
    ],
    drop: () => [
      'd',
      t('factory.drop'),
      () => {
        const d = dropAsk(i.key, send({ do: 'drop' }))
        sure(setPop, d.text, d.act)
      },
    ],
    stop: () => [
      'x',
      t('factory.stop'),
      () => sure(setPop, t('factory.stopAsk', { key: i.key }), send({ do: 'stop' })),
    ],
    settle: () => ['u', t('factory.settle'), () => run(doAct(call, host, i, { do: 'settle' }).then(reload(a, host)))],
    escape: () => [
      'e',
      t('factory.escape'),
      asked(t('factory.escapeWhy'), (why) =>
        why.trim()
          ? doAct(call, host, i, { do: 'escape', reason: why.trim() }).then(reload(a, host))
          : Promise.reject(new Error(t('factory.escapeWhy'))),
      ),
    ],
    // its class: a digit picks one (C at the gate, where c is clarify)
    class: () => [
      atGate(placeOf(i)) ? 'C' : 'c',
      t('factory.classSet', { cls: i.class ?? '—' }),
      () =>
        setPop({
          k: 'choose',
          at: Date.now(),
          text: `${i.key}: ${i.class ? classTip(i) : t('factory.class')}`,
          hint: names.map((y, n) => `${n + 1} ${y}`).join(' · '),
          opts: Object.fromEntries(names.map((y, n) => [String(n + 1), send({ do: 'class', class: y })])),
        }),
    ],
  }
  // the gate's advised act first: the TUI has no main button
  const own = actsFor(i, { ruling: !!ruling, signoff: x.f.phase === 'RELEASE' && !!so }, now),
    pick = need?.kind === 'go' ? f?.pick : undefined
  for (const k of pick ? own.toSorted((a, b) => Number(b === pick) - Number(a === pick)) : own)
    if (k !== 'choose') act(...ACT[k]())
    else for (const [n, w, outcome] of stepKeys(waitOf(i, 'step'))) act(n, w, send({ do: 'choose', outcome }))
  // the word to the foreman, second (a dispute's two answers go first): the hint is cut at its end
  if (askKey(i))
    acts.splice(need?.kind === 'dispute' ? 2 : 1, 0, [
      'w',
      t('foreman.ask'),
      () => askOpt(i, { host, setPop, call, after: reload(a, host) }),
    ])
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
              rebuild: () => a.rebuildView(host, { ...base, name }),
            })),
          ),
    )
  if (open) act('o', t('tui.k.open'), open)
  // D: its branch's diff against its base, its workspace's changes (the app's Diff tab), while its host lists it
  const ws = itemWorkspace(host, i)
  if (ws) act('D', t('factory.card.diff'), () => a.changesOf(host, ws.id))
  // h: its project halted, or resumed (A: the whole line)
  const halt = !!halted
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
          [[limitsOf(i).join(' · '), C.text] satisfies Cell],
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
            where: t('factory.insp.where', { project: name, host }),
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
    // a dispute's evidence may be long: what is advised on it stands over it
    text: [titleOf(i), dispute && f?.head].filter(Boolean).join('\n'),
    fmt: [
      [x.f.phase.padEnd(9), C.text, 'b'],
      ...condCells(x.f),
      ...(deciding ? [[`  ${deciding}`, C.faint] satisfies Cell] : []),
    ],
    ...(q && !dispute && { ask: q }),
    ...(dispute && { dispute }),
    ...(i.verdict && { verdict: i.verdict }),
    ...(doc !== undefined && { doc }),
    ...(card && { card, note: '' }),
    story: lines,
    // the foreman's advice or its answer comes while the card is open
    ...(foremanKind(need) && {
      relist: async (ls: { h: string; r: Result<'factory.list'> }[]) => {
        const all = screenOf(Object.fromEntries(ls.map((l) => [l.h, l.r])), a, Date.now())
        return cardOf(all.toks.find((y) => y.k === x.k) ?? x, a, now, more)
      },
    }),
    hint: `↑↓ ${t('factory.scroll')} · ${[...acts.filter(([k]) => k === 'i'), ...acts.filter(([k]) => k !== 'i')].map(([k, l]) => `${k} ${l}`).join(' · ')}`,
    opts: Object.fromEntries(acts.map(([k, , f]) => [k, f])),
  }
}
