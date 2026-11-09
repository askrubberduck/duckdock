import { critsOf, factsOf, HUMAN_FACTS, MERGE_FACTS, pathOf, pathText, RELEASE_FACTS } from '../../client/lane.ts'
import { heldOf, hot, hotLine, loadOf, type Loads } from '../../client/system.ts'
import { t } from '../../i18n/index.ts'
import { asProjectId } from '../../ids.ts'
import {
  RUNNING,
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
// A scale of facts, as the app's: met ✓, the current its id (a human's accent), ahead ·.
export const factCells = (facts: ReturnType<typeof factsOf>): Cell[] =>
  facts.map((f) =>
    f.mark === 'd'
      ? ['✓', C.ok]
      : f.mark === 'c'
        ? [f.id, HUMAN_FACTS.includes(f.id) ? C.accentText : C.text, 'b']
        : ['·', C.faint],
  )
// A ticket's path in cells (the app's Path): the steps it passed, a failed one red, the oldest dropped behind … while
// it is wider than max; then, with cur, where it stands: the review's criteria, or its merge's or release's facts.
export function pathSegs(i: FactoryItem, log: FactoryLog[], short: boolean, max: number, cur = true): Cell[] {
  const sep: Cell = [short ? '─' : ' ─ ', C.faint]
  const wait = i.state === 'pr' ? i.mergeWait : i.state === 'merged' ? i.releaseWait : null
  const now: Cell[] = !cur
    ? []
    : i.state === 'reviewing'
      ? [
          [`${t('page.st.review')} `, C.text],
          ...critsOf(i.prompt, i.verdict).map((c): Cell =>
            c.mark === 'pass' ? ['✓', C.ok] : c.mark === 'fail' ? ['✗', C.err] : ['·', C.faint],
          ),
        ]
      : wait
        ? [
            [`${t(i.state === 'pr' ? 'page.st.merge' : 'factory.rel.release')} `, C.text],
            ...factCells(factsOf(wait, i.state === 'pr' ? MERGE_FACTS : RELEASE_FACTS)),
          ]
        : []
  const cells = [
    ...pathOf(i, log)
      .filter((s) => s.mark !== 'c')
      .map((s): Cell[] => [[short ? abbr(pathText(s)) : pathText(s), s.mark === 'x' ? C.err : C.dim]]),
    ...(now.length ? [now] : []),
  ]
  const from = (skip: number): Cell[] => [
    ...(skip ? [['…', C.faint] satisfies Cell, sep] : []),
    ...cells.slice(skip).flatMap((c, n) => (n ? [sep, ...c] : c)),
  ]
  let skip = 0
  while (skip < cells.length - 1 && segW(from(skip)) > max) skip++
  return from(skip)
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
// The host panel (from 100 columns), the app's host board: each connected host on two lines, its slots (the host's
// held/wip, each project's of its ceiling, bold when full), what runs there, hot in warn; then its cpu and memory.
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
      const { cpu, mem } = loadOf(s)
      return [
        top,
        [
          [`${' '.repeat(9)}${t('factory.board.cpu')} `, C.dim],
          ...bar(cpu.v, roomy ? 8 : 5, cpu.hot ? C.warn : C.ok),
          [` ${cpu.text}  `, cpu.hot ? C.warn : C.text],
          [`${t('factory.board.mem')} `, C.dim],
          ...bar(mem.v, roomy ? 5 : 3, mem.hot ? C.warn : C.ok),
          [` ${mem.text}`, mem.hot ? C.warn : C.text],
        ],
      ]
    })
}
