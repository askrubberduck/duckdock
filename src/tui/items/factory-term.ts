import { journal } from '../../client/factory-log.ts'
import {
  andon,
  critsOf,
  factGlyph,
  factsOf,
  answerWord,
  fp,
  factRole,
  isCurrent,
  type LineStats,
  MERGE_FACTS,
  nowOf,
  pathOf,
  pathText,
  RELEASE_FACTS,
  type Station,
  spark,
  type stagesOf,
} from '../../client/lane.ts'
import { factoryLegend } from '../../client/legend.ts'
import { CRITERION_LOOK, fmtTime, REWORK_GLYPH, REWORK_ROLE, WAIT_GLYPH } from '../../client/look.ts'
import {
  heldOf,
  hot,
  hotLine,
  loadOf,
  type Loads,
  pulsing,
  seriesOf,
  systemRows,
  trendOf,
} from '../../client/system.ts'
import { t } from '../../i18n/index.ts'
import { asProjectId } from '../../ids.ts'
import {
  type AgentKind,
  decidePass,
  RUNNING,
  watchPass,
  type FactorySettings,
  type FactoryItem,
  type FactoryLog,
  type Project,
  type ProjectId,
  type Result,
} from '../../protocol.ts'
import { cut, width } from '../keys.ts'
import { C } from '../views.tsx'
import type { Cell } from './pop.ts'

// The Terminal view: from 100 columns a ticket takes two lines (its path in cells, then where it stands), from 172 the
// host panel sits beside the list, termPanel wide (popups.tsx lays it out).
export const termPanel = (cols: number) => (cols >= 172 ? Math.min(64, Math.floor((cols - 4) * 0.36)) : 0)
export const segW = (l: Cell[]) => l.reduce((n, s) => n + (s === 'spin' ? 1 : width(s[0])), 0)
// A passed step short (100–171 columns): gate·go·d.96.
const abbr = (x: string) => cut(x.replace(/ · /g, '·').replace(/([^\s·])[^\s·]* (\.\d\d|1\.0)$/, '$1$2'), 12)
// A scale of facts, as the app's (factGlyph): met ✓, the current ✋ (the human's, accent) or ✗, ahead ·; FACT_FG: a
// fact's colour by its factRole (the inspector's scale too).
export const FACT_FG = { ok: C.ok, accent: C.accentText, err: C.err, dim: C.faint } as const
// ids: each with its id before it (R1 ✓ R2 ✗ …).
export const factCells = (facts: ReturnType<typeof factsOf>, ids = false): Cell[] =>
  facts.flatMap((f, n): Cell[] => [
    ...(ids ? [[`${n ? ' ' : ''}${f.id} `, C.faint] satisfies Cell] : []),
    f.mark === 'c' ? [factGlyph(f), FACT_FG[factRole(f)], 'b'] : [factGlyph(f), FACT_FG[factRole(f)]],
  ])
const agentCell = (a: AgentKind): Cell => [` ${a}`, C[`agent-${a}`]]
// A ticket's path in cells (the app's Path): the steps it passed, a failed one red, each its agent in its colour, the
// oldest dropped behind … while it is wider than max; then, with cur, where it stands (nowOf at at): its build, its
// agent and ⏸ or ? you; the review's criteria, its reviewer and the fallback; or its merge's or release's facts.
// typeAt: when its step changed (motion.ts ageOf step), the newest station's text types in from then.
export function pathSegs(
  i: FactoryItem,
  log: FactoryLog[],
  short: boolean,
  max: number,
  cur: boolean,
  at: number,
  typeAt?: number,
): Cell[] {
  const sep: Cell = [short ? '─' : ' ─ ', C.faint]
  const wait = i.state === 'pr' ? i.mergeWait : i.state === 'merged' ? i.releaseWait : null
  const w = nowOf(i, at),
    crits = critsOf(i.prompt, i.verdict)
  const who: Cell[] = !w
    ? []
    : [
        ...(w.agent ? [agentCell(w.agent)] : []),
        ...(w.mark === 'wait'
          ? [[` ${WAIT_GLYPH}`, C.warn] satisfies Cell]
          : w.mark === 'ask'
            ? [[` ? ${t('factory.path.you')}`, C.accentText, 'b'] satisfies Cell]
            : []),
        ...(w.fallback ? [[` ${t('factory.fallback', { agent: w.fallback })}`, C.warn] satisfies Cell] : []),
      ]
  const now: Cell[] = !cur
    ? []
    : i.state === 'working' && who.length
      ? [[t('page.st.run', { n: i.run }), C.text], ...who]
      : i.state === 'reviewing'
        ? [
            [`${t('page.st.review')}${crits.length ? ' ' : ''}`, C.text],
            ...crits.map((c): Cell => [CRITERION_LOOK[c.mark].glyph, C[CRITERION_LOOK[c.mark].role]]),
            ...who,
          ]
        : wait
          ? [
              [`${t(i.state === 'pr' ? 'page.st.merge' : 'factory.rel.release')} `, C.text],
              ...factCells(factsOf(wait, i.state === 'pr' ? MERGE_FACTS : RELEASE_FACTS)),
            ]
          : []
  // each step with the link before it: ↺ in its rework's colour (REWORK_ROLE), else ─
  const path = pathOf(i, log)
  const link = (s?: Station): Cell =>
    s?.back ? [short ? REWORK_GLYPH : ` ${REWORK_GLYPH} `, C[REWORK_ROLE[s.back.kind]]] : sep
  const steps = path
    .filter((s) => !isCurrent(s))
    .map((s): { link: Cell; cells: Cell[] } => ({
      link: link(s),
      cells: [
        [short ? abbr(pathText({ ...s, cls: undefined })) : pathText(s), s.mark === 'x' ? C.err : C.dim], // short: no class
        ...(s.agent ? [agentCell(s.agent)] : []),
      ],
    }))
  if (now.length) steps.push({ link: link(path.find(isCurrent)), cells: now })
  const last = steps.at(-1)?.cells,
    head = last?.[0]
  if (typeAt !== undefined && last && head && head !== 'spin') last[0] = [head[0], head[1], 'type', typeAt]
  const from = (skip: number): Cell[] => [
    ...(skip ? [['…', C.faint] satisfies Cell] : []),
    ...steps.slice(skip).flatMap((p, n) => (n || skip ? [p.link, ...p.cells] : p.cells)),
  ]
  let skip = 0
  while (skip < steps.length - 1 && segW(from(skip)) > max) skip++
  return from(skip)
}

// A gate row's line 2 (the app's Stages): decide's answers, each its question, a 5-cell bar of p with the pass cell
// marked (┊), p and the answer when not yes/no/none, in effect ok, unsure warn, shadow dim; then → product «verdict»
// and its reason, cut to fit; then → watch, its answer, bar and p. Too wide: the answers lose their bars, then the
// last answers go behind …
// typeAt: when a decision came (motion.ts decide), the bars type in one after another, 150 ms apart.
export function stageSegs(
  s: ReturnType<typeof stagesOf>,
  c: FactorySettings | undefined,
  max: number,
  typeAt?: number,
): Cell[] {
  const timed = (x: [string, string], k: number): Cell =>
    typeAt === undefined ? x : [x[0], x[1], 'type', typeAt + k * 150]
  const pbar = (p: number, pass: number, fg: string): [string, string] => {
    const on = Math.round(p * 5),
      at = Math.min(4, Math.floor(pass * 5))
    return [Array.from({ length: 5 }, (_, k) => (k < on ? '█' : k === at ? '┊' : '·')).join(''), fg]
  }
  const d = s.product,
    w = d?.watch
  let watch: Cell[] = w
    ? [
        [` → ${t('factory.stage.watch')} `, C.faint],
        [`${w.answer} `, w.answer === 'ok' ? C.ok : C.warn],
        timed(pbar(w.p, watchPass(c), w.answer === 'ok' ? C.ok : C.warn), s.fast.length),
        [` ${fp(w.p)}`, C.dim],
      ]
    : []
  const verdict: Cell[] = d
    ? [
        [`${s.fast.length ? ' → ' : ''}${t('factory.stage.product')} `, C.faint],
        [d.verdict ? `«${d.verdict}»` : t(`factory.outcome.${d.outcome}`), C.text],
      ]
    : []
  const fastOf = (bars: boolean, n: number): Cell[] => [
    ...s.fast.slice(0, n).flatMap((x, k): Cell[] => {
      const fg = x.outcome === 'applied' ? C.ok : x.outcome === 'shadow' ? C.dim : C.warn,
        p = x.p ?? 0
      return [
        [`${k ? '  ' : `${t('factory.by.decide')} `}${x.question}${bars ? ' ' : ''}`, fg],
        ...(bars ? [timed(pbar(p, decidePass(c, x.question), fg), k)] : []),
        [` ${fp(p)}${answerWord(x.verdict) && ` ${x.verdict}`}`, fg],
        ...(x.outcome === 'shadow' ? [[` ${t('factory.outcome.shadow')}`, C.faint] satisfies Cell] : []),
      ]
    }),
    ...(n < s.fast.length ? [['  …', C.faint] satisfies Cell] : []),
  ]
  let rest = segW(verdict) + segW(watch)
  let fast = fastOf(true, s.fast.length)
  if (segW(fast) + rest > max) fast = fastOf(false, s.fast.length)
  for (let n = s.fast.length - 1; n > 0 && segW(fast) + rest > max; n--) fast = fastOf(false, n)
  if (segW(fast) + rest > max) ((watch = []), (rest = segW(verdict)))
  const room = max - segW(fast) - rest - 1
  return [
    ...fast,
    ...verdict,
    ...(d?.reason && room > 3 ? [[` ${cut(d.reason.replace(/\s+/g, ' '), room)}`, C.dim] satisfies Cell] : []),
    ...watch,
  ]
}

// A block bar w cells wide between ▕ ▏, 1 full; over 1, ▸ at its end.
const BLK = '▏▎▍▌▋▊▉█'
const bar = (v: number, w: number, fg: string): Cell[] => {
  const f = Math.max(0, Math.min(1, v)) * w
  const cells = Array.from({ length: w }, (_, k) =>
    f - k >= 1 ? '█' : f - k > 0.06 ? BLK[Math.max(0, Math.round((f - k) * 8) - 1)] : ' ',
  ).join('')
  return [
    ['▕', C.faint],
    [cells, fg],
    [v > 1 ? '▸' : '▏', v > 1 ? C.warn : C.faint],
  ]
}
// A series' way (trendOf) as a cell: rising warn, falling ok, flat faint.
const trendCell = (xs: number[]): Cell => {
  const w = trendOf(xs)
  return [w, w === '↑' ? C.warn : w === '↓' ? C.ok : C.faint]
}
// The host panel (from 100 columns), the app's host board: each connected host on two lines, its slots (the host's
// held/wip, each project's of its ceiling, bold when full), what runs there, hot in warn; then its cpu and memory,
// each with its way and, roomy, its last sparks; the cpu bar lit while a check just started there (pulsing).
export function factoryHosts(
  { fac, loads = {}, cols }: { fac: Record<string, Result<'factory.list'>>; loads?: Loads; cols: number },
  {
    connectedHosts,
    findProject,
  }: { connectedHosts: () => string[]; findProject: (host: string, id: ProjectId) => Project | undefined },
): Cell[][] {
  const roomy = (termPanel(cols) || cols - 4) - 2 >= 90
  const count = (n: number, of: number | null | undefined): Cell =>
    of != null && n >= of ? [`${n}/${of}`, C.text, 'b'] : [`${n}/${of ?? '–'}`, C.text]
  return Object.entries(fac)
    .filter(([h]) => connectedHosts().includes(h))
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
          ...bar(cpu.v, roomy ? 8 : 5, pulsing(h) ? C.accentText : cpu.hot ? C.warn : C.ok),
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

// The log box (172+, under the hosts): the connected hosts' journals, every project's, by time, the last n rows, newest
// at the bottom, each its words (factory-log.ts journal) cut to w.
export function factoryLog(
  fac: Record<string, Result<'factory.list'>>,
  hosts: string[],
  w: number,
  n: number,
): Cell[][] {
  if (n < 1) return []
  return journal(
    hosts.flatMap((h) => fac[h]?.log ?? []),
    hosts.flatMap((h) => fac[h]?.events ?? []),
  )
    .slice(-n)
    .map(({ at, key, segs }) => {
      let room = w
      return [
        [`${fmtTime(at)} `, C.faint] as const,
        [`${key} `, C.text] as const,
        ...segs.map(([s, r]) => [s, C[r]] as const),
      ].flatMap(([s, fg]): Cell[] => {
        const x = cut(s, room)
        room -= width(x)
        return x ? [[x, fg]] : []
      })
    })
}

// /factory's H: a host's panel, label · value lines: its slots, its machine (systemRows), its cpu and memory over the
// history (sparks 0–1), hot or within its means, what runs there.
export function hostPanel(
  h: string,
  { r, loads = {} }: { r: Result<'factory.list'> | undefined; loads?: Loads },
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
                  `${t('factory.board.host')} ${heldOf(r.slots)}/${r.slots.wip ?? '–'}`,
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
          ...systemRows(s).map(([k, v]): [string, Cell[]] => [k, [[v, C.text]]]),
          [
            t('factory.board.cpu'),
            [[spark(xs.cpu, [0, 1]), loadOf(s).cpu.hot ? C.warn : C.ok], [' ', C.dim], trendCell(xs.cpu)],
          ] satisfies [string, Cell[]],
          [
            t('factory.board.mem'),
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

// The status line (the app's Line header): the line's numbers over every project, $/result, fpy and the human's time
// with their days' sparks, the andon at the end. While wider than max, the sparks, then the decisions, the human's
// time and merged · kept drop.
export function factoryStats(s: LineStats, max: number): Cell[] {
  const val = (label: string, v: string, fg = C.text, b = false): Cell[] => [
    [`${label} `, C.dim],
    b ? [v, fg, 'b'] : [v, fg],
  ]
  let sparks = true
  const sp = (v: (number | null)[], fg: string): Cell[] => (sparks && v.length > 1 ? [[` ${spark(v)}`, fg]] : [])
  const groups = (): [string, Cell[]][] => [
    [
      'usd',
      [
        ...val(t('factory.stats.usd'), s.usdPerKept === null ? '—' : `$${s.usdPerKept.toFixed(2)}`),
        ...sp(s.trend.usd, C.dim),
      ],
    ],
    [
      'fpy',
      [...val(t('factory.stats.fpy'), s.fpy === null ? '—' : `${Math.round(s.fpy * 100)}%`), ...sp(s.trend.fpy, C.ok)],
    ],
    [
      'human',
      [
        ...val(t('factory.stats.human'), t('factory.stats.min', { n: Math.round(s.humanMin) })),
        ...sp(s.trend.human, C.dim),
      ],
    ],
    ['by', val(t('factory.stats.by'), t('factory.stats.byValue', { d: s.by.decide, p: s.by.product, h: s.by.human }))],
    ['mk', val(t('factory.stats.mk'), `${s.merged} · ${s.kept}${s.escaped ? ` · ✕${s.escaped}` : ''}`)],
    ['blocked', val(t('factory.stats.blocked'), String(s.blocked), s.blocked ? C.warn : C.text)],
    ['needs', val(t('factory.view.needs'), String(s.needs), s.needs ? C.accentText : C.text, s.needs > 0)],
  ]
  const a = andon(s),
    end: Cell = [a.stopped ? `■ ${a.text}` : `● ${a.text}`, a.stopped ? C.err : C.ok]
  const gap: Cell = ['  ', C.dim]
  const dropped = new Set<string>()
  const line = (): Cell[] => [
    ...groups()
      .filter(([k]) => !dropped.has(k))
      .flatMap(([, c], n) => (n ? [gap, ...c] : c)),
    gap,
    end,
  ]
  for (const drop of ['sparks', 'by', 'human', 'mk']) {
    if (segW(line()) <= max) break
    if (drop === 'sparks') sparks = false
    else dropped.add(drop)
  }
  return line()
}

// /factory's L: the legend, a row a mark set (legend.ts): its marks in their roles' colours, what they mean (cut to w);
// then the list's keys (tui.factoryKeys), as many a line as fit.
export function factoryLegendLines(w: number): Cell[][] {
  const rows = factoryLegend(),
    marksW = (r: (typeof rows)[number]) => width(r.marks.map((m) => `${m.glyph} `).join(''))
  const mw = Math.max(...rows.map(marksW)) + 1
  const keys: string[] = []
  for (const k of t('tui.factoryKeys').split(/ {2,}/))
    keys.length && width(`${keys.at(-1)}  ${k}`) <= w ? (keys[keys.length - 1] += `  ${k}`) : keys.push(k)
  return [
    ...rows.map((r): Cell[] => [
      ...r.marks.map((m): Cell => [`${m.glyph} `, C[m.role]]),
      [' '.repeat(mw - marksW(r)), C.dim],
      [cut(r.text, Math.max(1, w - mw)), C.text],
    ]),
    [],
    ...keys.map((k): Cell[] => [[k, C.dim]]),
  ]
}
