import type { InspectRow, InspectSection } from '../../client/inspect.ts'
import { AGENT_NAME, CRITERION_LOOK, fmtTime } from '../../client/look.ts'
import { t } from '../../i18n/index.ts'
import { cut, width } from '../keys.ts'
import { C } from '../views.tsx'
import { cutCells, FACT_FG, segW, stageRungs } from './factory-term.ts'
import type { Cell } from './pop.ts'

// What the TUI's panel adds to the inspector's sections: the project's goal, where it runs (project · host), when it
// came in, where it stands (doing) and whether that waits for the human (the ` ! ` footer).
type InspectHead = { goal?: string; where?: string; came?: number; doing?: string; needs?: boolean }
// The inspector (client/inspect.ts) as coloured lines w wide: a section's label in its column, its rows beside it,
// one a line; a scale of facts and the criteria as many on a line as fit; its builder → its inspector (read-only); the
// path's matter under its steps: ◆ its subject · verdict «its text», then its rungs, numbered (1 decide, 2 product,
// 3 watch, 4 you); with head, the goal, project · host and when it came in, and ` ! doing` at its foot.
const LW = 11
export function inspectLines(x: InspectSection[], w: number, head: InspectHead = {}): Cell[][] {
  const fg = (r: InspectRow) => (r.tone ? C[r.tone] : C.text)
  const row = (r: InspectRow, room: number): Cell[] => {
    const lead = `${r.mark ? `${r.mark} ` : ''}${r.label ? `${r.label} ` : ''}`
    return [
      ...(r.mark ? [[`${r.mark} `, fg(r)] satisfies Cell] : []),
      ...(r.label ? [[`${r.label} `, C.dim] satisfies Cell] : []),
      [cut(r.text, Math.max(4, room - width(lead) - (r.agent ? width(AGENT_NAME[r.agent]) + 1 : 0))), fg(r)],
      ...(r.agent ? [[` ${AGENT_NAME[r.agent]}`, C[`agent-${r.agent}`]] satisfies Cell] : []),
    ]
  }
  const room = Math.max(8, w - LW)
  // cells two spaces apart, wrapped at room
  const flow = (cs: Cell[][]) =>
    cs.reduce<Cell[][]>((ls, c) => {
      const last = ls.at(-1)
      if (last && segW(last) + 2 + segW(c) <= room) last.push(['  ', C.dim], ...c)
      else ls.push(c)
      return ls
    }, [])
  // a scale's facts, each "✓ M1" in factCells' colours (its tone a factRole; the current one bold)
  const isFact = (x: InspectRow['tone']): x is keyof typeof FACT_FG => !!x && x in FACT_FG
  const fact = (r: InspectRow): Cell[] => {
    const f = isFact(r.tone) ? FACT_FG[r.tone] : fg(r)
    return [
      r.tone === 'accent' || r.tone === 'err' ? [`${r.mark} `, f, 'b'] : [`${r.mark} `, f],
      [r.label ?? '', C.dim],
    ]
  }
  // the criteria: each its mark and text, inline
  const crit = (r: InspectRow): Cell[] => [
    [`${r.mark === CRITERION_LOOK.none.glyph ? '·' : r.mark} `, r.mark === CRITERION_LOOK.none.glyph ? C.faint : fg(r)],
    [cut(r.text, room - 2), r.tone === 'muted' ? C.dim : C.text],
  ]
  // the matter: ◆ subject · verdict «text», then its rungs a line each, numbered by kind (settled in the human's place),
  // each in its own room
  const RUNG = { decide: 1, product: 2, watch: 3, human: 4, settled: 4 } as const
  const matter = (st: NonNullable<InspectSection['stages']>): Cell[][] => {
    const d = st.s.product
    const head: Cell[][] = d
      ? [
          [
            [
              `◆ ${d.subject} · ${d.verdict ?? t(`factory.outcome.${d.outcome}`)}`,
              d.pending ? C.accentText : C.ok,
              'b',
            ],
            ...(d.text || d.matter
              ? [[`  «${cut((d.text ?? d.matter).replace(/\s+/g, ' '), room - 20)}»`, C.dim] satisfies Cell]
              : []),
          ],
        ]
      : []
    return [
      ...head,
      ...stageRungs(st.s, st.config, undefined, true, st.s.fast.length, room - 20).map((r): Cell[] =>
        cutCells([[`${RUNG[r.kind]} `, C.faint], ...r.cells], room),
      ),
    ]
  }
  const label = (id: InspectSection['id']): Cell => [cut(t(`factory.insp.${id}`), LW - 1).padEnd(LW), C.dim]
  const pad: Cell = [' '.repeat(LW), C.dim]
  const body = x.flatMap((s) => {
    const rows =
      s.id === 'why' && head.goal
        ? [...s.rows.slice(0, 1), { text: t('factory.insp.goal', { goal: head.goal }) }, ...s.rows.slice(1)]
        : s.rows
    const lines: Cell[][] = [
      ...(s.note ? [[[cut(s.note, room), C.text] satisfies Cell]] : []),
      ...(s.id === 'criteria'
        ? flow(rows.map(crit))
        : s.inline
          ? flow(rows.map(fact))
          : s.id === 'reviewer'
            ? rows.map((r): Cell[] => [
                [`→ ${t('factory.insp.inspector')} `, C.dim],
                ...(r.agent ? [[AGENT_NAME[r.agent], C[`agent-${r.agent}`]] satisfies Cell] : []),
                [` ${t('factory.insp.readOnly')}`, C.faint],
                ...(r.text ? [[`  ${r.text}`, fg(r)] satisfies Cell] : []),
              ])
            : s.id === 'kind'
              ? [
                  ...(head.where ? [[[head.where, C.text]] satisfies Cell[]] : []),
                  // its source's row: when it came in
                  ...rows.map((r) =>
                    row(r.id === 'source' && head.came ? { ...r, text: `${r.text} · ${fmtTime(head.came)}` } : r, room),
                  ),
                ]
              : rows.map((r) => row(r, room))),
      ...(s.stages ? matter(s.stages) : []),
    ]
    return lines.map((l, n) => [n ? pad : label(s.id), ...l])
  })
  const foot: Cell[][] =
    head.needs && head.doing
      ? [
          [],
          [
            [' ! ', C.accent, 'rev'],
            [`  ${cut(head.doing, w - 5)}`, C.accentText],
          ],
        ]
      : []
  return [...body, ...foot]
}
