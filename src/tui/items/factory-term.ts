import { journal } from '../../client/factory-log.ts'
import {
  acceptorText,
  andon,
  backlogOf,
  byText,
  candidateOf,
  critsOf,
  factGlyph,
  factsOf,
  answerWord,
  fp,
  HUMAN_FACTS,
  factRole,
  isCurrent,
  lineProjects,
  type LineStats,
  MERGE_FACTS,
  mergeLine,
  needsHuman,
  nowOf,
  pathOf,
  pathText,
  type Station,
  spark,
  type stagesOf,
  usdOf,
  waysIn,
} from '../../client/lane.ts'
import { factoryLegend } from '../../client/legend.ts'
import {
  ANDON_GLYPH,
  CRITERION_LOOK,
  fmtTime,
  PROBE,
  providerOut,
  REWORK_GLYPH,
  REWORK_ROLE,
  WAIT_GLYPH,
} from '../../client/look.ts'
import { ageOf } from '../../client/motion.ts'
import { state } from '../../client/store.ts'
import {
  heldOf,
  hot,
  hotLine,
  loadOf,
  type Loads,
  PULSE_MS,
  pulsing,
  seriesOf,
  systemFacts,
  trendOf,
} from '../../client/system.ts'
import { t } from '../../i18n/index.ts'
import { asProjectId } from '../../ids.ts'
import {
  type AgentKind,
  decidePass,
  watchPass,
  type FactorySettings,
  RUNNING,
  type FactoryItem,
  type FactoryLog,
  type Project,
  type ProjectId,
  type Result,
} from '../../protocol.ts'
import { cut, cutStart, width } from '../keys.ts'
import { C } from '../views.tsx'
import { type Cell, FILL_MS, LOG_CPS } from './pop.ts'

// The Terminal view (screen/factory.tsx lays it out): from 100 columns a ticket takes two lines (its path in cells, then
// where it stands); from 172 (wide) the line box, the log and the legend sit in a column beside the runs, termPanel wide.
export const termPanel = (cols: number) => (cols >= 172 ? Math.min(64, Math.floor((cols - 4) * 0.36)) : 0)
export const segW = (l: Cell[]) => l.reduce((n, s) => n + (s === 'spin' ? 1 : width(s[0])), 0)
// A box's top border text w wide: its title on the left, right at its right end, ─ between; right cut to what is left
// (dropped below 8 columns).
export const frameTitle = (left: string, right: string, w: number) => {
  const l = ` ${left} `,
    room = w - 4 - width(l) - 3,
    r = right && room >= 8 ? ` ${cut(right, room)} ` : ''
  return r ? `${l}${'─'.repeat(w - 4 - width(l) - width(r))}${r}` : cut(l, Math.max(1, w - 4))
}
type Lists = Record<string, Result<'factory.list'>>
const SPIN_STILL = '⠿' // a stopped line's spinner: one frame, no tick
// A line of cells cut to w columns: the cell that does not fit ends in … and the rest go.
export const cutCells = (l: Cell[], w: number): Cell[] => {
  let room = w
  return l.flatMap((c): Cell[] => {
    if (room <= 0) return []
    if (c === 'spin') return (room--, [c])
    const x = cut(c[0], room)
    room = x === c[0] ? room - width(x) : 0
    return !x ? [] : c.length === 2 ? [[x, c[1]]] : c.length === 3 ? [[x, c[1], c[2]]] : [[x, c[1], c[2], c[3]]]
  })
}
// A passed step short (100–171 columns): gate·go·d.96.
const abbr = (x: string) => cut(x.replace(/ · /g, '·').replace(/([^\s·])[^\s·]* (\.\d\d|1\.0)$/, '$1$2'), 12)
// A scale of facts, as the app's (factGlyph): met ✓, the current ✋ (the human's, accent) or ✗, ahead ·; FACT_FG: a
// fact's colour by its factRole (the inspector's scale too).
export const FACT_FG = { ok: C.ok, accent: C.accentText, err: C.err, dim: C.faint } as const
// ids: each with its id before it (R1 ✓ R2 ✗ …); fg: the row's colour, a current fact not the human's takes it.
export const factCells = (facts: ReturnType<typeof factsOf>, ids = false, fg: string = C.text): Cell[] =>
  facts.flatMap((f, n): Cell[] => [
    ...(ids ? [[`${n ? ' ' : ''}${f.id} `, C.faint] satisfies Cell] : []),
    f.mark !== 'c'
      ? [factGlyph(f), FACT_FG[factRole(f)]]
      : HUMAN_FACTS.includes(f.id)
        ? [factGlyph(f), FACT_FG.accent, 'b']
        : [factGlyph(f), fg, 'b'],
  ])
// Where a path stands, past its steps (the row's builder knows them): live, the gate's rung deciding now (product,
// watch); queue, the queue step's place (#1 in the project, or ⛔ its open blockers); host, a check's; mergeAt, its
// place in the merge queue (0: none); held, a merged one's window (held 3d/7d); fg, the row's colour.
// stopped: its line is (its spinner dims); last: only its last steps (a release run's rail row).
export type PathAt = {
  live?: string
  queue?: Cell
  host?: string
  mergeAt?: number
  held?: string
  fg?: string
  stopped?: boolean
  last?: number
}
// A criterion's glyph on the path: ahead · (the app's ○ is its own).
const critCell = (m: keyof typeof CRITERION_LOOK): Cell =>
  m === 'none' ? ['·', C.faint] : [CRITERION_LOOK[m].glyph, C[CRITERION_LOOK[m].role]]
const SOURCES = ['agent', 'chat', 'human'] as const
const NOW_KIND: Partial<Record<FactoryItem['state'], Station['kind']>> = {
  working: 'run',
  claimed: 'check',
  reviewing: 'reviewers',
  delivered: 'review',
  pr: 'pr',
  merged: 'merge',
  'waiting-human': 'human',
}
// A ticket's path in cells, in the line's words: its origin (○ agent, ○ you queued), the steps it passed, each linked by
// ─ (↺ in its rework's colour), a failed one red, its builder and reviewer by name in their colours; then, with cur,
// where it stands: the gate deciding (⠋ product), its place in the queue or its blockers, its builder at work (⠋ at
// the end, ⏸ waiting at its provider, ? you), the check on its host, its reviewer and the criteria (✓ ✗ ·), the PR with
// its review and merge facts (! you accept, #2 in queue), merged and held, kept, a document to accept (◇ doc ⧗ who).
// short (100–171 columns): a passed step short (gate·go·d.96). While wider than max, the oldest steps after the origin
// go behind ─ …. typeAt: when its step changed (motion.ts ageOf step), the newest step's text types in from then.
export function pathSegs(
  i: FactoryItem,
  log: FactoryLog[],
  short: boolean,
  max: number,
  cur: boolean,
  at: number,
  typeAt?: number,
  o: PathAt = {},
): Cell[] {
  const sep: Cell = [short ? '─' : ' ─ ', C.faint]
  const word = (
    k:
      | 'gate'
      | 'queue'
      | 'run'
      | 'check'
      | 'review'
      | 'pr'
      | 'merge'
      | 'merged'
      | 'kept'
      | 'escaped'
      | 'release'
      | 'you'
      | 'youAccept'
      | 'inQueue'
      | 'ws',
    v?: Record<string, string | number>,
  ) => t(`factory.term.st.${k}`, v)
  const needs = needsHuman(i),
    w = nowOf(i, at),
    spin: Cell = o.stopped ? [SPIN_STILL, C.dim] : 'spin' // the line stopped: it finishes, its spinner dim and still
  const who: Cell[] = !w
    ? []
    : w.mark === 'wait'
      ? [[` ${WAIT_GLYPH}`, C.warn, 'b']]
      : w.mark === 'ask'
        ? [[` ? ${word('you')}`, C.accentText, 'b']]
        : [
            ...(w.fallback ? [[` ${t('factory.fallback', { agent: w.fallback })}`, C.warn] satisfies Cell] : []),
            [' ', C.dim],
            spin,
          ]
  const badge = (x: string): Cell[] => [
    [' ! ', C.accent, 'rev'],
    [` ${x}`, C.accentText, 'b'],
  ]
  const agent = (a: AgentKind | null | undefined, fallback: string, fg: string): Cell =>
    a ? [a, C[`agent-${a}`]] : [fallback, fg]
  const src = SOURCES.find((x) => x === i.source) ?? 'tracker'
  const stepOf = (s: Station, now: boolean): Cell[] => {
    const fg = s.mark === 'x' ? C.err : now ? C.text : C.dim
    switch (s.kind) {
      case 'in':
        return [[`○ ${t(`factory.ways.${src}`)}`, C.dim]]
      case 'gate':
        return now
          ? [[word('gate'), C.text], ...(o.live ? ([[' ', C.dim], spin, [` ${o.live}`, C.dim]] satisfies Cell[]) : [])]
          : [
              [pathText({ ...s, cls: undefined }, () => word('gate')), fg], // its class after, in its colour
              ...(s.cls
                ? [
                    [
                      ` [${[s.cls, i.classBy].filter(Boolean).join(' · ')}]`,
                      i.classBy === 'protected' ? C.warn : C.faint,
                    ] satisfies Cell,
                  ]
                : []),
            ]
      case 'queue':
        return [[word('queue'), fg], ...(now && o.queue ? ([[' ', C.dim], o.queue] satisfies Cell[]) : [])]
      case 'run':
        return [agent(s.agent, word('run', { n: s.run ?? 1 }), fg), ...(now ? who : [])]
      case 'check':
        return [
          [word('check'), fg],
          ...(now ? ([[' ', C.dim], spin, [` → ${o.host ?? ''}`, C.faint]] satisfies Cell[]) : []),
        ]
      case 'reviewers': {
        const crits = critsOf(i.prompt, i.verdict).map((c) => critCell(c.mark))
        return now
          ? [
              agent(s.agent, word('review'), C.text),
              ...(crits.length ? [[' ', C.dim] satisfies Cell] : []),
              ...crits,
              ...who,
            ]
          : [agent(s.agent, word('review'), fg), s.mark === 'x' ? [' ✗', C.err, 'b'] : [' ✓', C.ok]]
      }
      case 'review':
        if (s.review || s.pr)
          return [
            [`${word('review')} `, C.dim],
            s.mark === 'x' ? ['✗', C.warn, 'b'] : s.mark === 'd' ? ['✓', C.ok] : ['·', C.dim],
          ]
        // a delivered document: its acceptor's to take, or the human's (! you accept)
        return now && needs
          ? badge(`${i.kind} · ${word('youAccept')}`)
          : [[`◇ ${i.kind}${now ? ` ⧗ ${acceptorText(i.acceptor)}` : ''}`, now ? C.text : C.dim]]
      case 'pr': {
        const n = /\/pull\/(\d+)/.exec(s.reason ?? i.url ?? '')?.[1]
        return [
          [`◆ ${word('pr')}${n ? ` #${n}` : ''}`, fg],
          ...(now && i.mergeWait
            ? ([
                sep,
                [`${word('merge')} `, C.dim],
                ...factCells(factsOf(i.mergeWait, MERGE_FACTS), false, o.fg),
                ...(needs
                  ? [[' ', C.dim] satisfies Cell, ...badge(word('youAccept'))]
                  : o.mergeAt
                    ? [[` ${word('inQueue', { n: o.mergeAt })}`, C.dim] satisfies Cell]
                    : []),
              ] satisfies Cell[])
            : []),
        ]
      }
      case 'merge':
        return [[`◐ ${word('merged')}`, fg], ...(now && o.held ? ([[` · ${o.held}`, C.dim]] satisfies Cell[]) : [])]
      case 'release':
        return i.state === 'kept'
          ? [[`● ${word('kept')}`, C['gh-done']]]
          : i.state === 'escaped'
            ? [[`✕ ${word('escaped')}`, C.err, 'b']]
            : i.state === 'accepted' || i.state === 'applied'
              ? [[`✓ ${i.kind}${i.acceptedBy ? ` · ${acceptorText(i.acceptedBy)}` : ''}`, C['gh-done']]]
              : [[word('release'), fg]]
      case 'human':
        return now && needs ? badge(word('you')) : [[word('you'), C.dim]]
      case 'ws':
        return [[pathText(s, () => word('ws')), fg]]
    }
  }
  // short: a passed step its first cell short (gate·go·d.96, no class), its trailing ✓ ✗ kept
  const shortOf = (cells: Cell[]): Cell[] => {
    const head = cells[0],
      tail = cells.at(-1),
      mark = tail !== 'spin' && tail && cells.length > 1 && /^ ?[✓✗]$/.test(tail[0]) ? tail : undefined
    return head && head !== 'spin' ? [[abbr(head[0]), head[1]], ...(mark ? [mark] : [])] : cells
  }
  const link = (s?: Station): Cell =>
    s?.back ? [short ? REWORK_GLYPH : ` ${REWORK_GLYPH} `, C[REWORK_ROLE[s.back.kind]]] : sep
  // where it stands, when its journal has not said it yet (a run not started in it, say)
  const path = pathOf(i, log),
    kind = NOW_KIND[i.state]
  if (path[0]?.kind !== 'in') path.unshift({ kind: 'in', mark: 'd' }) // its origin always leads
  // its end: kept, escaped, accepted or applied
  if (['kept', 'escaped', 'accepted', 'applied'].includes(i.state) && !path.some((s) => s.kind === 'release'))
    path.push({ kind: 'release', mark: i.state === 'escaped' ? 'x' : 'd' })
  if (cur && kind && !path.some(isCurrent))
    path.push({
      kind,
      mark: needs ? 'w' : 'c',
      run: i.run,
      agent: (i.state === 'working' ? i.agent : i.state === 'reviewing' ? i.reviewerAgent : null) ?? undefined,
    })
  const steps = path
    .filter((s) => cur || !isCurrent(s))
    .map((s, n, all): { link: Cell; cells: Cell[] } => {
      // the current step: a blocked one's queue (marked failed) too
      const now = cur && (isCurrent(s) || (s.kind === 'queue' && n === all.length - 1)),
        cells = stepOf(s, now)
      return { link: link(s), cells: short && !now && s.kind !== 'in' ? shortOf(cells) : cells }
    })
  const last = steps.at(-1)?.cells,
    head = last?.[0]
  if (typeAt !== undefined && last && head && head !== 'spin' && head[2] === undefined)
    last[0] = [head[0], head[1], 'type', typeAt]
  // the origin stays; the oldest steps after it go behind ─ …
  const keep = 1
  const from = (skip: number): Cell[] => [
    ...steps.slice(0, keep).flatMap((p) => p.cells),
    ...(skip ? ([...(keep ? [sep] : []), ['…', C.faint]] satisfies Cell[]) : []),
    ...steps.slice(keep + skip).flatMap((p, n) => (n || skip || keep ? [p.link, ...p.cells] : p.cells)),
  ]
  if (o.last) return steps.slice(-o.last).flatMap((p, n) => (n ? [p.link, ...p.cells] : p.cells))
  let skip = 0
  while (skip < steps.length - keep - 1 && segW(from(skip)) > max) skip++
  return from(skip)
}

// A decision's bar: p on 0.5…1 in five cells of eighth blocks, ┃ the pass mark (the configured pass, decidePass or
// watchPass) between the cells it falls between; a shadow answer (not admitted) a ghost, ▓ ░ and ┆. Its colour: ok at
// its pass and up, else warn; a shadow faint. at: it fills from then (FILL_MS), the cells past the mark after it.
const EIGHTH = '▏▎▍▌▋▊▉█'
export function decisionBar(p: number, admitted: boolean, pass: number, at?: number): Cell[] {
  const v = Math.max(0, (p - 0.5) / 0.1),
    fg = !admitted ? C.faint : p >= pass ? C.ok : C.warn,
    mark = Math.max(0, Math.min(5, Math.round((pass - 0.5) / 0.1)))
  const cells = Array.from({ length: 5 }, (_, k) => {
    const f = v - k
    return f >= 1
      ? admitted
        ? '█'
        : '▓'
      : f > 0.05
        ? admitted
          ? EIGHTH[Math.max(0, Math.min(7, Math.ceil(f * 8) - 1))]!
          : '░'
        : '·'
  })
  // a run of cells: its filled part filling in from at (plus its offset), the rest faint
  const run = (xs: string[], off: number): Cell[] => {
    const x = xs.join(''),
      n = x.replace(/·+$/, '').length
    return [
      ...(n ? ([at === undefined ? [x.slice(0, n), fg] : [x.slice(0, n), fg, 'fill', at + off]] satisfies Cell[]) : []),
      ...(n < x.length ? [[x.slice(n), C.faint] satisfies Cell] : []),
    ]
  }
  return [
    ...run(cells.slice(0, mark), 0),
    [admitted ? '┃' : '┆', C.dim],
    ...run(cells.slice(mark), (FILL_MS * mark) / 5),
  ]
}
// a decide answer's mark: ✓ (yes, no, none as they should be), ✗ when it is the odd one (injected yes, a duplicate,
// any other no), a choice its word
const answerMark = (q: string, v: string | null): Cell => {
  const odd = q === 'injected' ? v === 'yes' : q === 'duplicate' ? !!v && v !== 'none' : v === 'no'
  return odd
    ? [`✗${q === 'duplicate' ? v : ''}`, C.warn]
    : v && answerWord(v) && q !== 'injected'
      ? [` ${v}`, C.ok]
      : ['✓', C.ok]
}
// The matter's rungs, each its kind: decide's answers, each its question, its bar (decisionBar at its configured pass),
// p and its mark, a shadow one «shadow · not admitted» (bars: with their bars; n: the first n answers, the rest …); the
// product's «verdict» and reason, or … while it decides; the watch, its answer, bar and p → its outcome; the human's,
// … while it waits for them, or their answer. typeAt: when a decision came (motion.ts decide), the bars fill one
// after another, 150 ms apart.
export type Rung = { kind: 'decide' | 'product' | 'watch' | 'human'; cells: Cell[] }
export function stageRungs(
  s: ReturnType<typeof stagesOf>,
  c: FactorySettings | undefined,
  typeAt?: number,
  bars = true,
  n = s.fast.length,
  reason = Infinity,
): Rung[] {
  const at = (k: number) => (typeAt === undefined ? undefined : typeAt + k * 150)
  const d = s.product,
    w = d?.watch
  const deciding = d?.outcome === 'asked' || (!d && s.fast.some((x) => x.outcome === 'unsure'))
  const rungs: (Rung | false)[] = [
    s.fast.length > 0 && {
      kind: 'decide',
      cells: [
        [`${t('factory.by.decide')} `, C.dim],
        ...s.fast.slice(0, n).flatMap((x, k): Cell[] => {
          const admitted = x.outcome !== 'shadow',
            p = x.p ?? 0
          return [
            [`${k ? '  ' : ''}${x.question}${bars ? ' ' : ''}`, admitted ? C.dim : C.faint],
            ...(bars ? decisionBar(p, admitted, decidePass(c, x.question), at(k)) : []),
            [`${bars ? '' : ' '}${fp(p)}`, admitted ? C.text : C.faint],
            admitted ? answerMark(x.question, x.verdict) : [` ${t('factory.stage.notAdmitted')}`, C.faint],
          ]
        }),
        ...(n < s.fast.length ? [['  …', C.faint] satisfies Cell] : []),
      ],
    },
    (deciding || !!d) && {
      kind: 'product',
      cells: deciding
        ? [[`${t('factory.stage.product')} …`, C.faint]]
        : [
            [`${t('factory.stage.product')} `, C.dim],
            [d!.verdict ? `«${d!.verdict}»` : t(`factory.outcome.${d!.outcome}`), C.text, 'b'],
            ...(d!.reason && reason > 3
              ? [[` ${cut(d!.reason.replace(/\s+/g, ' '), reason)}`, C.dim] satisfies Cell]
              : []),
          ],
    },
    !!w && {
      kind: 'watch',
      cells: [
        [`${t('factory.stage.watch')} `, C.dim],
        [`${w!.answer} `, w!.answer === 'ok' ? C.ok : C.warn, 'b'],
        ...decisionBar(w!.p, true, watchPass(c), at(s.fast.length)),
        [` ${fp(w!.p)} → ${t(`factory.outcome.${d!.outcome}`)}`, C.text],
      ],
    },
    // the human's rung: … while it waits for them; their answer once given
    (!!d?.pending || d?.outcome === 'confirmed' || d?.outcome === 'rejected') && {
      kind: 'human',
      cells: d!.pending
        ? [[`${t('factory.term.st.you')} …`, C.accentText, 'b']]
        : [[`${t('factory.term.st.you')} «${t(`factory.outcome.${d!.outcome}`)}»`, C.text, 'b']],
    },
  ]
  return rungs.filter((r): r is Rung => !!r)
}
// A gate row's line 2 (the app's Stages): the matter's rungs (stageRungs), each after ▸, in max. Too wide: the answers
// lose their bars, then the last answers go behind …, then the watch goes; the product's reason is cut to what is left.
export function stageSegs(
  s: ReturnType<typeof stagesOf>,
  c: FactorySettings | undefined,
  max: number,
  typeAt?: number,
): Cell[] {
  const join = (rs: Rung[]): Cell[] =>
    rs.flatMap((r, k) => (k ? [['  ▸ ', C.faint] satisfies Cell, ...r.cells] : r.cells))
  const of = (bars: boolean, n: number, watch: boolean, reason = 0) =>
    stageRungs(s, c, typeAt, bars, n, reason).filter((r) => watch || r.kind !== 'watch')
  let bars = true,
    n = s.fast.length,
    watch = true
  const fits = () => segW(join(of(bars, n, watch))) <= max
  if (!fits()) bars = false
  while (!fits() && n > 1) n--
  if (!fits()) watch = false
  return join(of(bars, n, watch, max - segW(join(of(bars, n, watch))) - 1))
}

// A block bar w cells wide between ▕ ▏, 1 full; over 1, ▸ at its end. litTill: flashed till then (a check just started
// there).
const BLK = '▏▎▍▌▋▊▉█'
const bar = (v: number, w: number, fg: string, litTill?: number): Cell[] => {
  const f = Math.max(0, Math.min(1, v)) * w
  const cells = Array.from({ length: w }, (_, k) =>
    f - k >= 1 ? '█' : f - k > 0.06 ? BLK[Math.max(0, Math.round((f - k) * 8) - 1)] : ' ',
  ).join('')
  return [
    ['▕', C.faint],
    litTill === undefined ? [cells, fg] : [cells, fg, 'lit', litTill],
    [v > 1 ? '▸' : '▏', v > 1 ? C.warn : C.faint],
  ]
}
// A series' way (trendOf) as a cell: rising warn, falling ok, flat faint.
const trendCell = (xs: number[]): Cell => {
  const w = trendOf(xs)
  return [w, w === '↑' ? C.warn : w === '↓' ? C.ok : C.faint]
}
// The hosts the line box shows, in its order: the connected ones /factory read (its rows' clicks map by it).
export const hostOrder = (fac: Lists, connectedHosts: () => string[]) =>
  Object.keys(fac).filter((h) => connectedHosts().includes(h))
// The host panel (from 100 columns), the app's host board: each connected host on two lines, its slots (the host's
// held/wip, each project's of its ceiling, bold when full), what runs there, hot in warn; then its cpu and memory,
// each with its way and, roomy, its last sparks; the cpu bar lit while a check just started there (pulsing at now).
export function factoryHosts(
  {
    fac,
    loads = {},
    cols,
    now,
  }: { fac: Record<string, Result<'factory.list'>>; loads?: Loads; cols: number; now: number },
  {
    connectedHosts,
    findProject,
  }: { connectedHosts: () => string[]; findProject: (host: string, id: ProjectId) => Project | undefined },
): Cell[][] {
  const roomy = (termPanel(cols) || cols - 4) - 2 >= 90
  const count = (n: number, of: number | null | undefined): Cell =>
    of != null && n >= of ? [`${n}/${of}`, C.text, 'b'] : [`${n}/${of ?? '–'}`, C.text]
  return hostOrder(fac, connectedHosts)
    .map((h) => [h, fac[h]!] as const)
    .flatMap(([h, r]) => {
      const s = loads[h]?.at(-1),
        held = heldOf(r.slots),
        keys = r.items.filter((i) => RUNNING.includes(i.state)).map((i) => i.key)
      const top: Cell[] = [
        [`${h} `.padEnd(9), s && hot(s) ? C.warn : C.text, 'b'],
        [`${t('factory.board.host')} `, C.dim],
        count(held, r.slots.wip),
        ...Object.keys(r.configured)
          .map(asProjectId)
          .flatMap((id): Cell[] => [
            [` · ${findProject(h, id)?.name ?? id} `, C.dim],
            count(r.slots.held[id] ?? 0, r.configured[id]?.wip),
          ]),
        [`  ${keys.join(' ') || t('factory.board.idle')}`, C.dim],
        ...r.providers.map((p): Cell => [`  ⚠ ${p.agent} ${t('factory.term.out')}`, C.warn, 'b']),
        ...(s && hot(s) ? [[`  ${hotLine(h, s)}`, C.warn] satisfies Cell] : []),
      ]
      if (!s) return [top, [[`${' '.repeat(9)}…`, C.dim]]]
      const { cpu, mem } = loadOf(s),
        xs = seriesOf(loads[h])
      const sp = (v: number[], fg: string): Cell[] => (roomy ? [[` ${spark(v.slice(-6), [0, 1])}`, fg]] : [])
      return [
        top,
        [
          [`${' '.repeat(9)}${t('factory.board.cpu')} `, C.dim],
          ...bar(cpu.v, roomy ? 8 : 5, cpu.hot ? C.warn : C.ok, pulsing(h, now) ? now + PULSE_MS : undefined),
          [` ${cpu.text} `, cpu.hot ? C.warn : C.text],
          trendCell(xs.cpu),
          ...sp(xs.cpu, cpu.hot ? C.warn : C.dim),
          [`  ${t('factory.board.mem')} `, C.dim],
          ...bar(mem.v, roomy ? 5 : 3, mem.hot ? C.warn : C.ok),
          [` ${mem.text} `, mem.hot ? C.warn : C.text],
          trendCell(xs.mem),
          ...sp(xs.mem, mem.hot ? C.warn : C.dim),
        ],
      ]
    })
}

// The log box: the connected hosts' journals, every project's, by time, the last n rows, newest at the bottom, each its
// words (factory-log.ts journal) cut to w. A line new to the last read (motion.ts log; none on the first read or a
// poll that changed nothing) types in at LOG_CPS, a ▌ at its end till it is done.
export function factoryLog(
  fac: Record<string, Result<'factory.list'>>,
  hosts: string[],
  w: number,
  n: number,
  now = Date.now(),
): Cell[][] {
  if (n < 1) return []
  return hosts
    .flatMap((h) => journal(fac[h]?.log ?? [], fac[h]?.events ?? []).map((x) => ({ ...x, host: h })))
    .sort((a, b) => a.at - b.at)
    .slice(-n)
    .map(({ at, key, segs, id, host }) => {
      const cells = (room: number) =>
        cutCells([[`${fmtTime(at)} `, C.faint], [`${key} `, C.text], ...segs.map(([s, r]): Cell => [s, C[r]])], room)
      // typing in while its own columns take at LOG_CPS (none past motion.ts's window); its ▌ takes the last column
      const age = ageOf('log', `${host}/${id}`, now),
        line = cells(w - 1)
      if (age >= (segW(line) * 1000) / LOG_CPS) return cells(w)
      let done = now - age
      return [
        ...line.map((c): Cell => {
          if (c === 'spin') return c
          const from = done
          done += (width(c[0]) * 1000) / LOG_CPS
          return [c[0], c[1], 'log', from]
        }),
        ['▌', C.accent, 'till', done],
      ]
    })
}

// /factory's H: a host's panel, label · value lines: its slots (the host's shared, each project's), its machine, its
// load (1 / 5 / 15 min), its memory available, its cpu and memory over the history (sparks 0–1, a poll each), hot or
// within its means, what runs there.
export function hostPanel(
  h: string,
  { r, loads = {}, now }: { r: Result<'factory.list'> | undefined; loads?: Loads; now: number },
  findProject: (host: string, id: ProjectId) => Project | undefined,
): Cell[][] {
  const s = loads[h]?.at(-1),
    xs = seriesOf(loads[h])
  const rows: [string, Cell[]][] = [
    ...(r
      ? [
          [
            t('factory.host.slots'),
            [
              [
                [
                  t('factory.host.shared', { n: heldOf(r.slots), of: r.slots.wip ?? '–' }),
                  ...Object.keys(r.configured).map(
                    (id) =>
                      `${findProject(h, asProjectId(id))?.name ?? id} ${r.slots.held[asProjectId(id)] ?? 0}/${r.configured[id]?.wip ?? '–'}`,
                  ),
                ].join(' · '),
                C.text,
              ],
            ],
          ] satisfies [string, Cell[]],
        ]
      : []),
    ...(s
      ? [
          // its machine as the host popup's (systemFacts), its load warn past its cores, memory as available
          ...systemFacts(s, now, true).map((f): [string, Cell[]] => [f.label, [[f.value, f.warn ? C.warn : C.text]]]),
          [
            t('factory.host.cpuSeries', { n: xs.cpu.length }),
            [[spark(xs.cpu, [0, 1]), loadOf(s).cpu.hot ? C.warn : C.ok], [' ', C.dim], trendCell(xs.cpu)],
          ] satisfies [string, Cell[]],
          [
            t('factory.host.memSeries', { n: xs.mem.length }),
            [[spark(xs.mem, [0, 1]), loadOf(s).mem.hot ? C.warn : C.dim], [' ', C.dim], trendCell(xs.mem)],
          ] satisfies [string, Cell[]],
          [t('factory.host.state'), [hot(s) ? [hotLine(h, s), C.warn, 'b'] : [t('factory.host.ok'), C.ok]]] satisfies [
            string,
            Cell[],
          ],
        ]
      : [[t('factory.host.state'), [[t('common.loading'), C.dim]]] satisfies [string, Cell[]]]),
    [
      t('factory.host.runs'),
      [
        [
          r?.items
            .filter((i) => RUNNING.includes(i.state))
            .map((i) => `${i.key} ${i.state}`)
            .join(' · ') || t('factory.host.nothing'),
          C.text,
        ],
      ],
    ],
  ]
  const pad = Math.max(...rows.map(([k]) => width(k))) + 2
  return rows.map(([k, v]) => [[k.padEnd(pad), C.dim], ...v])
}

// The prompt and status row, w wide, around the duck's blinking cursor (one column between pre and post): > and the
// cursor, then the factory and its merge and release switches (only whole); or > the filter typed (cut from its start)
// and the cursor. At the right the line's numbers over the connected hosts' projects: each host's wip (bold full),
// $/result, fpy and autonomy with their days' sparks, who decided, needs you (a badge), running or halted. While wider
// than w: the sparks, then who decided drop, then the labels shorten and the hosts' wip sums.
export function factoryHead(
  { fac, s, q }: { fac: Lists; s: LineStats; q: string },
  { connectedHosts }: { connectedHosts: () => string[] },
  w: number,
): { pre: Cell[]; post: Cell[] } {
  const rs = connectedHosts().flatMap((h) => (fac[h] ? [[h, fac[h]] as const] : []))
  const wips = rs.map(([h, r]) => [h, heldOf(r.slots), r.slots.wip ?? null] as const),
    conf = rs.flatMap(([, r]) => Object.values(r.configured)),
    on = { merge: conf.some((c) => !!c.merge), release: conf.some((c) => !!c.release) }
  const pct = (v: number | null) => (v === null ? '—' : `${Math.round(v * 100)}%`)
  const count = (n: number, of: number | null): Cell =>
    of !== null && n >= of ? [`${n}/${of}`, C.text, 'b'] : [`${n}/${of ?? '–'}`, C.text]
  let sparks = true,
    by = true,
    short = false
  const sp = (v: (number | null)[], fg: string): Cell[] => (sparks && v.length > 1 ? [[` ${spark(v)}`, fg]] : [])
  const gap: Cell = ['  ', C.dim]
  const right = (): Cell[] => [
    [`${t('factory.stats.wip')} `, C.dim],
    ...(short
      ? [
          count(
            wips.reduce((n, [, x]) => n + x, 0),
            wips.every(([, , c]) => c !== null) ? wips.reduce((n, [, , c]) => n + (c ?? 0), 0) : null,
          ),
        ]
      : wips.flatMap(([h, x, c], n): Cell[] => [[`${n ? '·' : ''}${h} `, C.dim], count(x, c)])),
    gap,
    [`${t(short ? 'factory.stats.usdShort' : 'factory.stats.usd')} `, C.dim],
    [s.usdPerKept === null ? '—' : `$${s.usdPerKept.toFixed(2)}`, C.text],
    ...sp(s.trend.usd, C.dim),
    gap,
    [`${t('factory.stats.fpy')} `, C.dim],
    [pct(s.fpy), C.text],
    ...sp(s.trend.fpy, C.ok),
    gap,
    [`${t(short ? 'factory.stats.autoShort' : 'factory.stats.autonomy')} `, C.dim],
    [pct(s.autonomy), C.text, 'b'],
    ...sp(s.trend.auto, C.ok),
    ...(by
      ? ([
          gap,
          [t('factory.stats.byShort', { d: s.by.decide, p: s.by.product, h: s.by.human }), C.dim],
        ] satisfies Cell[])
      : []),
    gap,
    ...(s.needs
      ? ([
          [' ! ', C.accent, 'rev'],
          [` ${t('factory.stats.needsN', { n: s.needs })}`, C.accentText, 'b'],
        ] satisfies Cell[])
      : ([[t('factory.stats.needsN', { n: 0 }), C.faint]] satisfies Cell[])),
    gap,
    andon(s).stopped
      ? [`${ANDON_GLYPH} ${t('factory.stats.halted')}`, C.err, 'b']
      : [`● ${t('factory.stats.on')}${s.stopped ? ` · ${t('factory.stats.nStopped', { n: s.stopped })}` : ''}`, C.ok],
  ]
  const name: Cell[] = [
    [' duckdock', C.text, 'b'],
    [` ${t('factory.term.frame')}`, C.dim],
  ]
  // the numbers make room for the prompt with the factory's name (a filter: as wide, the rest of it cut away)
  const base = 2 + segW(name)
  for (const drop of ['sparks', 'by', 'short']) {
    if (base + 1 + segW(right()) <= w) break
    if (drop === 'sparks') sparks = false
    else if (drop === 'by') by = false
    else short = true
  }
  const r = right()
  const sw = t(
    on.merge && on.release
      ? 'factory.term.both'
      : on.merge
        ? 'factory.term.mergeOn'
        : on.release
          ? 'factory.term.releaseOn'
          : 'factory.term.none',
  )
  const pre: Cell[] = q
    ? [
        ['> ', C.accent, 'b'],
        [cutStart(q, Math.max(1, w - 4 - segW(r))), C.text],
      ]
    : [['>', C.accent, 'b']]
  const mt: Cell[] = [[` · ${sw}`, C.faint]]
  const text = q ? [] : segW(pre) + 1 + segW(name) + segW(mt) + 1 + segW(r) <= w ? [...name, ...mt] : name
  const room = w - segW(pre) - 1
  return {
    pre,
    post: cutCells([...text, [' '.repeat(Math.max(1, room - segW(text) - segW(r))), C.dim], ...r], room),
  }
}

// The row under it, w wide: the stopped line's red band (who stopped it and when, what the halt holds), else an out
// provider's warn band (the connected hosts' first: until when, what waits), else a faint rule.
export function factoryBand(
  { fac, s }: { fac: Lists; s: LineStats },
  { connectedHosts }: { connectedHosts: () => string[] },
  w: number,
): Cell[] {
  const outs = connectedHosts().flatMap((host) => (fac[host]?.providers ?? []).map((p) => ({ host, p })))
  const band = (x: string, fg: string): Cell[] => {
    const c = cut(x, w)
    return [[c + ' '.repeat(Math.max(0, w - width(c))), fg, 'rev']]
  }
  const o = outs[0]
  return andon(s).stopped
    ? band(
        ` ${ANDON_GLYPH} ${t('factory.band.stopped')}${s.halt ? ` ${t('factory.band.by', { by: byText(s.halt.by, null), at: fmtTime(s.halt.at) })}` : ''} — ${t('factory.stopRules')}`,
        C.err,
      )
    : o
      ? band(
          ` ⚠ ${t('factory.band.out', { who: `${o.p.agent} ${o.p.label ?? o.p.account}`, host: o.host, at: fmtTime(o.p.until) })}`,
          C.warn,
        )
      : [['─'.repeat(Math.max(0, w)), C.faint]]
}

// The line box under the hosts: the line's ways in and stations over every project of the connected hosts, a line
// each (narrow: two lines, provider · merge · release, then reviewers · backlog · auto rule): what came in by which way
// and the human's time; the auto rules' week (its meter); the backlog and the blocked; the merge queue; the release
// candidate and what merged and was kept; the reviewers' pool; the providers (out: its probes).
export function factoryLine(
  { fac, s, narrow }: { fac: Lists; s: LineStats; narrow: boolean },
  {
    connectedHosts,
    findProject,
  }: { connectedHosts: () => string[]; findProject: (host: string, id: ProjectId) => Project | undefined },
): Cell[][] {
  const hs = connectedHosts().filter((h) => fac[h])
  const per = hs.flatMap((h) => {
    const r = fac[h]!
    return lineProjects(r).map((id) => ({
      h,
      r,
      id,
      c: r.configured[id],
      items: r.items.filter((i) => i.project === id),
    }))
  })
  const conf = per.flatMap((x) => (x.c ? [{ ...x, c: x.c }] : []))
  const ways = conf.map((x) => waysIn(x.items, x.c, x.r.week[x.id]))
  const src = (k: 'agent' | 'chat' | 'tracker' | 'human') => ways.reduce((n, w) => n + w.src[k], 0)
  const capped = ways.flatMap((w) => (w.cap === false ? [] : [w.cap])),
    spent = ways.reduce((n, w) => n + w.spent, 0),
    cap = capped.reduce((n, c) => n + c, 0),
    used = !capped.length ? 0 : Math.round((cap > 0 ? Math.min(1, spent / cap) : 1) * 10)
  const waysCells: Cell[] = [
    [`${t('factory.ways.human')} ${src('human')}`, C.text],
    [` ${t('factory.term.skips')} · `, C.faint],
    [(['agent', 'chat', 'tracker'] as const).map((k) => `${t(`factory.ways.${k}`)} ${src(k)}`).join(' · '), C.text],
    [` · ${t('factory.stats.human')} ${t('factory.stats.min', { n: Math.round(s.humanMin) })}`, C.dim],
  ]
  const week = capped.length
    ? t('factory.lane.week', { usd: usdOf(spent), cap: usdOf(cap) })
    : t('factory.lane.weekNoCap', { usd: usdOf(spent) })
  const autoCells: Cell[] = conf.some((x) => x.c.auto?.length)
    ? [
        [`${t('factory.ways.auto')} `, C.dim],
        ...(capped.length
          ? ([
              ['[', C.dim],
              ['■'.repeat(used), C.ok],
              ['□'.repeat(10 - used), C.faint],
              ['] ', C.dim],
            ] satisfies Cell[])
          : []),
        [week, C.dim],
      ]
    : [[`${t('factory.ways.noRule')} · ${week}`, C.dim]]
  const backlog = per.reduce((n, x) => {
    const origin = findProject(x.h, x.id)?.origin
    return n + backlogOf((origin && state.tickets.get(origin)?.tickets) || [], x.items).of
  }, 0)
  const backlogCells: Cell[] = [
    [`${t('factory.term.backlog')} `, C.dim],
    [String(backlog), C.text],
    [` · ${t('factory.term.blocked')} `, C.dim],
    [String(s.blocked), s.blocked ? C.err : C.faint],
    ...(narrow ? [] : ([[` · ${t('factory.term.inTracker')}`, C.faint]] satisfies Cell[])),
  ]
  const merging = conf.filter((x) => x.c.merge),
    queue = merging.flatMap((x) => x.r.mergeQueue[x.id] ?? [])
  const mergeCells: Cell[] = merging.length
    ? [
        [`${t('factory.term.mergeQueue')} `, C.dim],
        [queue.length ? mergeLine(queue) : t('factory.term.empty'), queue.length ? C.text : C.faint],
        ...(narrow ? [] : ([[` · ${t('factory.term.inOrder')}`, C.faint]] satisfies Cell[])),
      ]
    : [[t('factory.term.mergeOff'), C.faint]]
  const cands = conf
    .filter((x) => x.c.release)
    .map((x) => ({ runs: candidateOf(x.items), next: x.r.releases?.[x.id]?.next, so: x.r.signoff?.[x.id] }))
  const open = cands.filter((x) => x.runs.length || x.so)
  const releaseCells: Cell[] = [
    [`${t('factory.term.release')} `, C.dim],
    !cands.length
      ? [t('factory.term.off'), C.faint]
      : open.length
        ? [
            open
              .map((x) => `${x.next ? `${x.next} ` : ''}${t('factory.term.joined', { n: x.runs.length })}`)
              .join(' · '),
            C.text,
          ]
        : [t('factory.term.noCandidate'), C.faint],
    ...(narrow
      ? []
      : ([
          [
            ` · ${t('factory.term.mergedKept', { m: s.merged, k: s.kept })}${s.escaped ? ` · ✕${s.escaped}` : ''}`,
            C.dim,
          ],
        ] satisfies Cell[])),
  ]
  const pool = [
    ...new Map(
      conf.flatMap((x) =>
        (x.c.reviewers?.pool ?? [])
          .filter((e) => !e.off)
          .map((e) => [`${e.agent}${e.model ? ` ${e.model}` : ''}`, e.agent] as const),
      ),
    ),
  ]
  const reviewCells: Cell[] = [
    [`${t('factory.term.reviewers')} `, C.dim],
    ...(pool.length
      ? pool.flatMap(([name, a], n): Cell[] => [
          ...(n ? ([[' → ', C.faint]] satisfies Cell[]) : []),
          [name, C[`agent-${a}`]],
        ])
      : ([['—', C.faint]] satisfies Cell[])),
    ...(pool.length > 1 ? ([[` · ${t('factory.term.fallback')}`, C.faint]] satisfies Cell[]) : []),
  ]
  const outs = hs.flatMap((h) => fac[h]!.providers.map((p) => ({ h, p })))
  const providerCells: Cell[] = [
    [`${t('factory.term.provider')} `, C.dim],
    ...(outs.length
      ? outs.map(({ h, p }, n): Cell => {
          const o = providerOut(p)
          return [`${n ? ' · ' : ''}${o.text}${o.probes ? ` ${PROBE.repeat(o.probes)}` : ''} · ${h}`, C.warn]
        })
      : ([[t('factory.term.allUp'), C.faint]] satisfies Cell[])),
    ...(outs.length || narrow ? [] : ([[` · ${t('factory.term.carriesOn')}`, C.faint]] satisfies Cell[])),
  ]
  const sep: Cell = ['   ', C.dim]
  return narrow
    ? [
        [...providerCells, sep, ...mergeCells, sep, ...releaseCells],
        [...reviewCells, sep, ...backlogCells, sep, ...autoCells],
      ]
    : [waysCells, autoCells, backlogCells, mergeCells, releaseCells, reviewCells, providerCells]
}
// The list's keys (tui.factoryKeys), as many a line w wide as fit.
export function legendKeys(w: number): Cell[][] {
  const keys: string[] = []
  for (const k of t('tui.factoryKeys').split(/ {2,}/))
    keys.length && width(`${keys.at(-1)}  ${k}`) <= w ? (keys[keys.length - 1] += `  ${k}`) : keys.push(k)
  return keys.map((k): Cell[] => [[k, C.dim]])
}
// /factory's legend, a row a mark set (legend.ts): its marks in their roles' colours, what they mean wrapped at w under
// the marks' column; then, with keys, the list's keys (legendKeys).
export function factoryLegendLines(w: number, keys = true): Cell[][] {
  const rows = factoryLegend(),
    marksW = (r: (typeof rows)[number]) => width(r.marks.map((m) => `${m.glyph} `).join(''))
  const mw = Math.max(...rows.map(marksW)) + 1,
    room = Math.max(8, w - mw)
  const wrap = (x: string) =>
    x.split(' ').reduce<string[]>((ls, word) => {
      const last = ls.at(-1)
      if (last !== undefined && width(`${last} ${word}`) <= room) ls[ls.length - 1] = `${last} ${word}`
      else ls.push(cut(word, room))
      return ls
    }, [])
  return [
    ...rows.flatMap((r): Cell[][] =>
      wrap(r.text).map((x, n): Cell[] => [
        ...(n ? [] : r.marks.map((m): Cell => [`${m.glyph} `, C[m.role]])),
        [' '.repeat(n ? mw : mw - marksW(r)), C.dim],
        [x, C.text],
      ]),
    ),
    ...(keys ? [[], ...legendKeys(w)] : []),
  ]
}
