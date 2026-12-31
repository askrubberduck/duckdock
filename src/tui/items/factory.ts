import { didLine, stepLabel } from '../../client/bots/talk.ts'
import { answerCause, answerOffer, doAct, enqueueAll, sendTold } from '../../client/factory/act.ts'
import { COLUMNS, type Fmt, QUEUE_N, STATIONS, YOU_N, type board } from '../../client/factory/codes.ts'
import { didsOf, didText, undoDid } from '../../client/factory/foreman-did.ts'
// /factory in the TUI (design-factory-floor §6): the app's Factory screen in monospace text, the same vocabulary
// (client/factory/codes.ts). On top the board's cells (LINE, WORK, YOU, WAIT, FAIL, a provider out; a zero dim), then the YOU
// strip (its first YOU_N entries, +N: enter unfolds); then the view: the Floor (the stations as columns from FLOOR_WIDE, else a
// list by station, the queue QUEUE_N and +N) or the Board (the phase columns). Each ticket is its key, COND and DETAIL. j/k move over
// the strip's entries and the view's tickets (a column's down, then the next column), enter opens its card (cardOf).
import {
  causeCount,
  causeSince,
  doneToday,
  feedQuestion,
  goingOn,
  offLine,
  offText,
  otherQuestion,
  signoffQuestion,
  type FeedRow,
  type OffLine,
} from '../../client/factory/foreman-feed.ts'
import { adviceLine, foremanOf, mainAct, type Told } from '../../client/factory/foreman.ts'
import { heldBy, shortTitle } from '../../client/factory/held-by.ts'
import { type InspectSection, inspectOf, inspectReads } from '../../client/factory/inspect.ts'
import {
  actsFor,
  type CardAct,
  CLASS_NAMES,
  classTip,
  GATE_KEY,
  itemWorkspace,
  limitsOf,
  linkOf,
  pathText,
  rankBefore,
  short,
  trailOf,
  titleOf,
  whoOf,
  refine,
  resolveLabel,
  type ResolveAct,
} from '../../client/factory/lane.ts'
import { askLine, type HostTalk, lineAct, type LineTalkView, readTalk } from '../../client/factory/line-talk.ts'
import { offerText } from '../../client/factory/offer.ts'
import { readFactory, readReady, readReviews } from '../../client/factory/reads.ts'
import {
  factoryScreen,
  questionOf,
  type ScreenChat,
  type ScreenOther,
  type ScreenProject,
  type ScreenTok,
  signoffText,
  projectName,
} from '../../client/factory/screen.ts'
import { REWORK_GLYPH, trimDollars } from '../../client/look.ts'
import { key, state, type Key } from '../../client/store.ts'
import { fmtTime } from '../../client/time.ts'
import type { Client } from '../../client/types.ts'
import { kindName, t } from '../../i18n/index.ts'
import {
  type ForemanDid,
  builderOf,
  rankable,
  type Project,
  type Params,
  type ProjectId,
  type Result,
  type WorkspaceId,
  waitOf,
  placeOf,
  atGate,
  needOf,
  foremanKind,
} from '../../protocol.ts'
import { askAnswer } from '../cards.tsx'
import { keyWords, RESOLVE_KEYS, writesDoc, stepKeys } from '../ticket-page.ts'
import { C } from '../views.tsx'
import { inspectLines } from './factory-inspect.ts'
import { cutCells, segW } from './factory-term.ts'
import {
  answerOpts,
  askKey,
  askOpt,
  draftOf,
  foremanDoc,
  headOf,
  needOpts,
  resolveOpts,
  viewsDoc,
} from './lane-answer.ts'
import { closeBoth, sure, type Cell, type Item, type Pop, type Run, type SetPop } from './pop.ts'

type Lists = Record<string, Result<'factory.list'>>
const VIEWS = ['floor', 'board'] as const
export type FactoryView = (typeof VIEWS)[number]
export const nextView = (v: FactoryView = 'floor') => VIEWS[(VIEWS.indexOf(v) + 1) % VIEWS.length]!
const FLOOR_WIDE = 140
const KEY_W = 10

// A ticket on the screen (client/factory/screen.ts).
type Tok = ScreenTok
// sessionsOf: a host's chats, for the chats awaiting an approval that Needs you counts (client/factory/lane.ts needsYou).
type Hosts = {
  connectedHosts: () => string[]
  findProject: (host: string, id: ProjectId) => Project | undefined
  sessionsOf: (host: string) => readonly ScreenChat[]
}
// The screen's model over every connected host's line (client/factory/screen.ts), the app's.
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
// release: the project whose release waits for the sign-off, in a ticket's place; other: what waits on no item; more: the strip's fold;
// talk: the hosts with a line, whose foreman the human talks to; did: what it did without the human.
type Entry = {
  x: Tok
  release: ScreenProject
  other: ScreenOther
  more: true
  off: OffLine
  talk: readonly string[]
  did: { host: string; d: ForemanDid }
}
type Chip = { id: string; cells: Cell[] } & {
  [K in keyof Entry]: { [P in K]: Entry[P] } & { [P in Exclude<keyof Entry, K>]?: undefined }
}[keyof Entry]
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
  boss?: boolean // the foreman's page in place of the views: every YOU entry with its advice, what it did
  all?: boolean
  cols: number
  lines: number
  now: number
  sel?: string
}
// The screen's rows inside its frame (cols − 4 wide, lines − 4 high, its keys under them) and its tickets in j/k's order.
export function factoryLayout(m: FactoryModel, hosts: Hosts) {
  const { cols, lines, fv = 'floor', boss } = m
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
    cells: youCells(
      p.releases?.next ?? p.name,
      'sign off',
      boss ? signoffQuestion(p.releases?.next ?? p.name) : signoffText(p),
    ),
  }))
  const others = o.others.map((e): Chip => ({
    id: `you/${e.k}`,
    other: e,
    cells: youCells(e.key, e.what, (boss ? otherQuestion(e) : e.q).replace(/\s+/g, ' ')),
  }))
  const on = o.yous.map((x): Chip => ({
    id: `you/${x.k}`,
    x,
    cells: youCells(x.i.key, x.f.detail, heldBy(x)?.question ?? (boss ? feedQuestion(x.i) : questionOf(x))),
  }))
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
  if (!boss) {
    order.push(...you)
    rows.push(...you.slice(top, top + tallest).map((c) => [c]))
  }
  const tab = (v: FactoryView): Cell =>
    v === fv ? [`[${t(`factory.tab.${v}`)}]`, C.text, 'b'] : [` ${t(`factory.tab.${v}`)} `, C.dim]
  if (!boss)
    rows.push(
      [],
      VIEWS.flatMap((v, n): Seg[] => [...(n ? [[' ', C.dim] satisfies Cell] : []), tab(v)]),
    )
  // on the foreman's page its entry says it
  const said = (b: { host: string; id: string }) =>
    !!boss && o.others.some((e) => e.what === 'settings' && e.host === b.host && e.project === b.id)
  for (const b of o.broken.filter((b) => !said(b)))
    rows.push([[`! ${b.name} · ${t('factory.settingsBroken', { error: b.error.replace(/\s+/g, ' ') })}`, C.err]])
  if (!o.projects.length && !(boss && total)) {
    if (!o.none) rows.push([], [[t('common.loading'), C.dim]])
    else rows.push([], [[t('factory.empty'), C.text, 'b']], [[t('factory.emptyHow'), C.dim]])
    return { ...o, rows: rows.map((l) => cutSegs(l, w)), order }
  }
  if (boss) {
    const cards = [...on, ...releases, ...others],
      offs = offLine(o.toks).map((x): Chip => ({
        id: x.k,
        off: x,
        cells: [
          [' ', C.dim],
          [offText(x), C.text],
        ],
      }))
    const talks: Chip[] = o.projects.some((p) => p.config)
      ? [
          {
            id: 'talk',
            talk: [...new Set(o.projects.flatMap((p) => (p.config ? [p.host] : [])))],
            cells: [
              ['› ', C.accentText],
              [t('foreman.write'), C.dim],
            ],
          },
        ]
      : []
    const named = (p: ScreenProject, text: string) =>
      o.projects.length > 1 ? `${projectName(o.projects, p)} · ${text}` : text
    // what the foreman did without the human: enter tells more and takes it back
    const dids = didsOf(o.projects).map(({ p, d }): Chip => ({
      id: `did/${p.host}/${d.id}`,
      did: { host: p.host, d },
      cells: [
        [' ', C.dim],
        [d.title.replace(/\s+/g, ' '), C.text],
        [` · ${named(p, didText(d).what).replace(/\s+/g, ' ')}`, C.dim],
      ],
    }))
    order.push(...cards, ...offs, ...dids, ...talks)
    const waits = cards.flatMap((c): Seg[][] => {
      const f = c.x && foremanOf(c.x.i),
        held = c.x && heldBy(c.x),
        best = (held ?? f?.plain)?.answers.find((a) => a.best),
        line = held || f?.plain ? best && `${t('factory.feed.best')}: ${best.label}` : f && adviceLine(f)
      return [[c], ...(line ? [[[`     ${line}`, C.dim]] satisfies Seg[]] : [])]
    })
    const under = (title: string, xs: FeedRow[]): Seg[][] =>
      xs.length
        ? [
            [],
            [[title, C.text, 'b']],
            ...xs.map((r): Seg[] => [
              [r.title.replace(/\s+/g, ' '), C.text],
              [` · ${named(r.x.p, r.text)}`, C.dim],
              [` · ${r.cost}`, C.dim],
            ]),
          ]
        : []
    const body: Seg[][] = [
      [
        [
          cards.length === 1
            ? t('factory.feed.one')
            : cards.length
              ? t('factory.feed.waits', { n: cards.length })
              : t('factory.feed.none'),
          C.text,
          'b',
        ],
      ],
      ...waits,
      ...offs.flatMap((c): Seg[][] => [[], [c]]),
      ...(dids.length
        ? [[], [[t('foreman.did.title', { n: dids.length }), C.text, 'b']] satisfies Seg[], ...dids.map((c) => [c])]
        : []),
      ...under(t('factory.feed.leads'), goingOn(o.toks)),
      ...under(t('factory.feed.done'), doneToday(o.toks, m.now)),
      ...(talks.length ? [[]] : []),
      ...talks.map((c) => [c]),
    ]
    const tall = Math.max(4, h - rows.length - 1),
      at = body.findIndex((l) => l.some((s) => isChip(s) && s.id === m.sel)),
      // the last entry's window goes on to what is under it: no key moves there
      last = order.length > 0 && order.at(-1)!.id === m.sel,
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
}

// /factory's rows for the key router (pop-keys.ts): the screen's tickets in j/k's order, enter its card, → its ticket.
export function factoryItems(m: FactoryModel, a: FactoryActions): Item[] {
  return factoryLayout(m, a).order.map(({ id, x, release, other, more, off, talk, did }): Item => {
    if (did) return { id, left: did.d.title, right: '', run: () => a.setPop(didPop(did, a, m.now)) }
    if (talk !== undefined) return { id, left: id, right: '', run: () => a.run(openTalk(talk, a)) }
    if (off) return { id, left: off.p.name, right: '', run: () => a.setPop(offOf(off, a, m.now)) }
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
        a.setPop((id.startsWith('you/') && heldCard(x, a, m.now)) || cardOf(x, a, m.now))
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
// The tickets that a project's queue waits for off the line: l puts them all on it.
const offOf = (x: OffLine, a: FactoryActions, now: number): Pop => ({
  k: 'choose',
  at: now,
  title: x.p.name,
  text: offText(x),
  hint: `l ${t('factory.feed.offAll')}`,
  opts: { l: () => a.run(enqueueAll(a.call, x.p.host, x.p.id, x.keys).finally(reload(a, x.p.host))) },
})
const signOff = (p: Pick<ScreenProject, 'host' | 'id' | 'signoff'>, a: FactoryActions) =>
  a.run(a.call(p.host, 'factory.release_signoff', { project: p.id, sha: p.signoff! }).then(reload(a, p.host)))
// What the foreman did without the human: by which setting, and the way back.
function didPop({ host, d }: { host: string; d: ForemanDid }, a: FactoryActions, now: number): Pop {
  const x = didText(d)
  const undo = (text?: string) =>
    undoDid(a.call, host, d, text)
      .then(reload(a, host))
      .then(() => a.setPop(null))
  const go = () =>
    d.undo === 'answer'
      ? a.setPop({ k: 'rename', text: t('foreman.did.right'), q: '', save: (y) => undo(y.trim()) })
      : a.run(undo())
  return {
    k: 'choose',
    at: now,
    title: d.title,
    text: x.what,
    note: '',
    doc: [x.quote && `${x.quote.by}:\n${x.quote.text.replace(/^/gm, '> ')}`, x.rule, x.note]
      .filter(Boolean)
      .join('\n\n'),
    hint: x.undo ? `u ${x.undo}` : '',
    opts: x.undo ? { u: go } : {},
  }
}
// The human's talk with the foreman over hosts, those with a line: its last answers, their steps by number, w asks. back: the popup that esc
// goes to; none on the first open, when the router sets it.
async function openTalk(hosts: readonly string[], a: FactoryActions, back?: Pop): Promise<void> {
  const at = Date.now(),
    mine = (now: Pop | null) => now?.k === 'choose' && now.at === at
  const base = { k: 'choose', at, title: t('foreman.name'), opts: {} } as const
  a.setPop({ ...base, text: t('common.loading'), hint: '', ...(back && { up: back }) }) // at once, so that it nests
  // over its own popup alone: one closed meanwhile stays closed
  const put = (next: Pop) =>
    a.setPop((now) => (mine(now) ? ((back = now!.up), { ...next, ...(back && { up: back }) }) : now))
  let home: string | undefined // whose foreman answers next
  const send = async (text: string, again?: HostTalk) => {
    const at = again?.host ?? home
    if (at) await askLine(a.call, at, text, again?.id)
    await openTalk(hosts, a, back)
  }
  const step = (x: HostTalk, y: Omit<Params<'factory.chat_do'>, 'id'>) => async () => {
    await lineAct(a.call, hosts, x, y)
    await Promise.all(hosts.map((h) => readFactory(a.call, h)))
    await openTalk(hosts, a, back)
  }
  // whose an order is, where there are several projects
  const projects = state.hosts.flatMap((h) => (hosts.includes(h.name) ? h.projects : []))
  const scope = (id?: ProjectId) =>
    projects.length > 1
    && (id ? `(${projects.find((p) => p.id === id)?.name ?? id})` : `(${t('factory.chat.keep.all')})`)
  const own: Pop = { k: 'rename', text: t('foreman.write'), q: '', save: (text) => send(text.trim()) }
  let seen: LineTalkView | undefined
  for (;;) {
    const r = await readTalk(a.call, hosts, seen).catch((e) => {
        a.setPop((now) => (mine(now) ? (now!.up ?? null) : now)) // the error shows aside
        throw e
      }),
      lines = r.lines.slice(-3),
      waits = lines.some((x) => x.state === 'asked'),
      shut = r.off ? t('factory.chat.off') : r.spent ? t('factory.chat.spent', { usd: trimDollars(r.maxUsd) }) : ''
    home = r.home
    seen = r
    if (!lines.length && !shut) return put(own)
    // a task that waits is answered on its own card, in the feed above: only the steps that act show here
    const acts: [string, () => Promise<unknown>][] = []
    for (const x of lines) {
      for (const { do: d, ...y } of x.acts)
        if (d !== 'open')
          acts.push([
            stepLabel({ do: d, title: y.title }),
            step(x, { do: d, project: y.project, key: y.key, seen: y.seen }),
          ])
      if (x.order?.state === 'open')
        acts.push(
          [`${t('factory.chat.keep.yes')}: ${x.order.text}`, step(x, { do: 'keep' })],
          [t('factory.chat.keep.no'), step(x, { do: 'leave' })],
        )
      if (x.state === 'failed' && !shut && !waits)
        acts.push([`${t('factory.chat.again')}: ${x.ask}`, () => send(x.ask, x)])
    }
    const ask = !shut && !waits
    put({
      ...base,
      text: shut,
      note: '',
      doc: [
        ...lines.flatMap((y) => [
          `${t('factory.chat.you')}: ${y.ask}`,
          `${t('foreman.name')}: ${y.state === 'asked' ? t('factory.chat.wait') : y.state === 'failed' ? t('factory.chat.failed') : y.say}`,
          y.did && didLine(y.did),
          y.order?.state === 'open'
            && [t('factory.chat.keep.q'), y.order.text, scope(y.order.project)].filter(Boolean).join(' '),
          y.order?.state === 'kept' && t('factory.chat.kept', { text: y.order.text }),
        ]),
        acts.map(([l], n) => `${n + 1} ${l}`).join('\n\n'),
      ]
        .filter(Boolean)
        .join('\n\n'),
      hint: [acts.length && `1–${acts.length} ${t('factory.chat.do')}`, ask && `w ${t('factory.chat.send')}`]
        .filter(Boolean)
        .join(' · '),
      opts: {
        ...Object.fromEntries(acts.map(([, f], n) => [`${n + 1}`, () => a.run(f())])),
        ...(ask && { w: () => a.setPop(own) }),
      },
    })
    if (!waits && !r.late) return
    await new Promise((done) => setTimeout(done, 1500))
    let open = false
    a.setPop((now) => ((open = mine(now)), now))
    if (!open) return
  }
}
// What waits for you on no item: a chat opens; a repeated cause is answered; broken settings say why.
function openOther(e: ScreenOther, a: FactoryActions, now: number) {
  if (e.what === 'approval') return (a.setPop(null), a.tabTo(key(e.host, e.chat.id)))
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
  if (e.what === 'offer') {
    const o = e.offer,
      x = offerText(o)
    const send = (y: Parameters<typeof answerOffer>[3]) =>
      answerOffer(a.call, e.host, o, y).then(async (r) => {
        await readFactory(a.call, e.host)
        // the rule it took may go at once
        a.setPop(
          r.did === 'take' && o.kind === 'rule'
            ? {
                k: 'choose',
                at: Date.now(),
                title: e.name,
                text: `${o.rule}\n${t('factory.offer.taken')}`,
                hint: `u ${t('factory.offer.undo')}`,
                opts: { u: () => a.run(answerOffer(a.call, e.host, o, { do: 'undo' })) },
              }
            : null,
        )
      })
    const own = () =>
      a.setPop({
        k: 'rename',
        text: t('factory.feed.own'),
        q: '',
        save: (y) => send({ do: 'ask', text: y.trim() }),
      })
    return pop([], {
      text: x.lead,
      card: x.question,
      note: '',
      doc: [
        `1 ${x.yes.label} · ${t('factory.feed.best')}\n${x.yes.does}`,
        `2 ${x.no.label}\n${x.no.does}`,
        ...x.quotes.map((q) => `${q.by}:\n${q.text.replace(/^/gm, '> ')}`),
        x.cost,
        x.task && `${t('factory.cause.task')}:\n\n${x.task}`,
      ]
        .filter(Boolean)
        .join('\n\n'),
      hint: `1 ${x.yes.label} · 2 ${x.no.label} · w ${t('factory.feed.own')}`,
      opts: { 1: () => a.run(send({ do: 'take' })), 2: () => a.run(send({ do: 'decline' })), w: own },
    })
  }
  if (e.what === 'cause') {
    const c = e.cause,
      send = (x: Parameters<typeof answerCause>[3]) => answerCause(a.call, e.host, c, x).then(reload(a, e.host))
    const own = () =>
      a.setPop({
        k: 'rename',
        text: t('factory.feed.own'),
        q: '',
        save: (x) => send({ do: 'ask', text: x.trim() }).then(() => a.setPop(closeBoth)),
      })
    return pop([], {
      text: c.question,
      card: t(`factory.cause.form.${c.form}`),
      doc: [
        c.change,
        [causeCount(c), causeSince(c)].filter(Boolean).join('. '),
        c.fails
          .map((f) => `- ${f.title}: ${f.what}${f.quote ? `\n  > ${f.quote.replace(/\s+/g, ' ')}` : ''}`)
          .join('\n'),
        `${t('factory.cause.task')}:`,
        c.task,
      ].join('\n\n'),
      hint: `y ${t('factory.cause.make')} · n ${t('factory.cause.decline')} · a ${t('factory.feed.own')}`,
      opts: { y: () => a.run(send({ do: 'make' })), n: () => a.run(send({ do: 'decline' })), a: own },
    })
  }
  pop([])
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

// One question for all the tasks that one task off the line holds up (client/factory/held-by.ts); null: a card of its own.
function heldCard(x: Tok, a: FactoryActions, now: number): Extract<Pop, { k: 'choose' }> | null {
  const h = heldBy(x)
  if (!h) return null
  const { host } = x.p,
    cx = { host, setPop: a.setPop, call: a.call, after: reload(a, host) }
  return {
    k: 'choose',
    at: now,
    text: h.reason,
    card: h.question,
    note: '',
    doc: [
      ...h.answers.map((o, n) => `${n + 1} ${o.label}${o.best ? ` · ${t('factory.feed.best')}` : ''}\n${o.does}`),
      `${t('factory.held.list', { n: h.held.length })}\n${h.held.map((i) => `${i.key}  ${shortTitle(i)}`).join('\n')}`,
      ...(h.f?.talk ?? []).map((y) => `${y.who}:\n${y.text}`),
      ...h.views.flatMap((v) => [viewsDoc(v), v.cost]),
      ...h.why.map((q) => `${q.by}:\n${q.text.replace(/^/gm, '> ')}`),
      h.cost,
    ]
      .filter(Boolean)
      .join('\n\n'),
    hint: [...h.answers.map((o, n) => `${n + 1} ${o.label}`), askKey(h.lead)].filter(Boolean).join(' · '),
    opts: {
      ...Object.fromEntries(
        h.answers.map((o, n) => {
          const go = () => a.run(o.send(a.call).finally(reload(a, host)))
          return [String(n + 1), o.confirm ? () => sure(a.setPop, o.confirm!, go) : go]
        }),
      ),
      ...(askKey(h.lead) && { w: () => askOpt(h.lead, cx) }),
    },
    // the foreman's answer comes, or a task goes, while the card is open
    relist: async (ls: { h: string; r: Result<'factory.list'> }[]) => {
      const y =
        screenOf(Object.fromEntries(ls.map((l) => [l.h, l.r])), a, Date.now()).toks.find((y) => y.k === x.k) ?? x
      return heldCard(y, a, now) ?? cardOf(y, a, now)
    },
  }
}

// The ticket card (the app's app/factory/card.tsx), the same from the strip, the Floor and the Board: KEY · project ·
// kind, its title, PHASE COND DETAIL, the answer on top while it waits for the human (its question, dispute, document
// or verdict), its acts as letters, its history; i its details (the inspector's sections and its prompt).
export function cardOf(x: Tok, a: FactoryActions, now: number, more?: InspectSection[]): Extract<Pop, { k: 'choose' }> {
  const {
    p: { host, r, id: project, name, config: c, signoff: so, halted },
    i,
  } = x
  const { call, run, setPop } = a
  const title = `${i.key} · ${name} · ${kindName(i.kind)}`
  const acts: [string, string, () => unknown][] = []
  const act = (k: string, label: string, f: () => unknown) => acts.push([k, label, f])
  const send = (x: Told) => () => run(sendTold(call, host, i, x))
  const chat = state.hosts.find((h) => h.name === host)?.sessions.find((s) => s.id === builderOf(i)?.session)
  const open = chat ? () => a.tabTo(key(host, chat.id)) : undefined
  const q = waitOf(i, 'question'),
    dispute = waitOf(i, 'dispute')
  let doc: string | undefined, card: string | undefined
  // its document or matter on top: a delivered one's result, a write batch's rows
  // as the agent wrote them (shown, never rendered)
  const step = waitOf(i, 'step')
  if (step) ((doc = i.result ?? ''), (card = step.question ?? titleOf(i)))
  const need = needOf(i)
  const f = foremanOf(i) // the foreman's advice
  if (f?.reason || f?.talk.length || f?.views) ((card = headOf(f)), (doc = foremanDoc(f)))
  if (atGate(placeOf(i)) && i.writes) doc = writesDoc(i.writes, [])
  // a note asked first, then sent with it (an empty one goes too where hostd refuses it, its words shown)
  const asked =
    (text: string, save: (s: string) => Promise<unknown>, draft = '') =>
    () =>
      setPop({ k: 'rename', text: `${i.key}: ${text}`, q: draft, save })
  const names = CLASS_NAMES
  // the acts that ^a gives too, as it gives them (lane-answer.ts)
  const cx = { host, setPop, call, did: run, after: reload(a, host) }
  const gate = (v: 'kill' | 'clarify'): [string, string, () => unknown] => {
    const k = GATE_KEY[v]!,
      label = t(`factory.${v}`)
    return [k, label, needOpts(i, [[k, label, { do: v }]], cx)[k]!]
  }
  const isResolve = (k: CardAct): k is ResolveAct => k in RESOLVE_KEYS
  // each other act (client/factory/lane.ts actsFor), its key, label and call
  const ACT: Record<Exclude<CardAct, 'choose' | ResolveAct>, () => [string, string, () => unknown]> = {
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
    kill: () => gate('kill'),
    clarify: () => gate('clarify'),
    defer: () => [GATE_KEY.defer!, t('factory.defer'), send({ do: 'defer' })],
    research: () => [GATE_KEY.research!, t('factory.research'), send({ do: 'research' })],
    sign: () => ['a', t('factory.accept.sha', { sha: short(i.sha!) }), send({ do: 'sign' })],
    signoff: () => ['l', t('factory.signoff', { sha: short(so!) }), () => signOff(x.p, a)],
    refine: () => ['f', t('factory.refine'), () => run(refine(call, host, i).then((s) => a.tabTo(key(host, s.id))))],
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
  // the gate's advised act or a parked item's main one first: the TUI has no main button
  const own = actsFor(i, { signoff: x.f.phase === 'RELEASE' && !!so }, now),
    pick = need?.kind === 'go' ? f?.pick : mainAct(i)
  for (const k of pick ? own.toSorted((a, b) => Number(b === pick) - Number(a === pick)) : own)
    if (isResolve(k)) act(RESOLVE_KEYS[k], resolveLabel(i, k), resolveOpts(i, [k], cx)[RESOLVE_KEYS[k]]!)
    else if (k !== 'choose') act(...ACT[k]())
    else for (const [n, w, outcome] of stepKeys(waitOf(i, 'step'))) act(n, w, send({ do: 'choose', outcome }))
  // the word to the foreman, second (a dispute's two answers go first): the hint is cut at its end
  if (askKey(i))
    acts.splice(need?.kind === 'dispute' ? 2 : 1, 0, [
      'w',
      t('foreman.ask'),
      () => askOpt(i, { host, setPop, call, after: reload(a, host) }),
    ])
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
            ...(c?.goal && { goal: c.goal }),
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
    fmt: [[x.f.phase.padEnd(9), C.text, 'b'], ...condCells(x.f)],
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
    opts: {
      ...Object.fromEntries(acts.map(([k, , f]) => [k, f])),
      // the foreman's answers: its text above numbers them, the line of keys has no room for them
      ...answerOpts(i.key, f, send, a.setPop),
    },
  }
}
