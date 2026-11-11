import { journal } from '../../client/factory-log.ts'
import {
  andon,
  backlogOf,
  byText,
  candidateOf,
  critsOf,
  factGlyph,
  factsOf,
  answerWord,
  fp,
  factRole,
  isCurrent,
  lineProjects,
  type LineStats,
  MERGE_FACTS,
  mergeLine,
  nowOf,
  pathOf,
  pathText,
  RELEASE_FACTS,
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
import { cut, cutStart, width } from '../keys.ts'
import { C } from '../views.tsx'
import type { Cell } from './pop.ts'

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
    .map(({ at, key, segs }) =>
      cutCells([[`${fmtTime(at)} `, C.faint], [`${key} `, C.text], ...segs.map(([s, r]): Cell => [s, C[r]])], w),
    )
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
