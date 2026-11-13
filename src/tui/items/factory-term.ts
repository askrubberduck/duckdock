import { answerWord, decidingOf, fp, type stagesOf } from '../../client/lane.ts'
import { t } from '../../i18n/index.ts'
import { decidePass, watchPass, type FactorySettings } from '../../protocol.ts'
import { cut, width } from '../keys.ts'
import { C } from '../views.tsx'
import { type Cell, FILL_MS } from './pop.ts'

// The factory's cells (items/factory.ts, factory-inspect.ts): their width, a frame's title, a line cut, a decision's bar
// and a gate matter's rungs.
export const segW = (l: Cell[]) => l.reduce((n, s) => n + (s === 'spin' ? 1 : width(s[0])), 0)
// A box's top border text w wide: its title on the left, right at its right end, ─ between; right cut to what is left
// (dropped below 8 columns).
export const frameTitle = (left: string, right: string, w: number) => {
  const l = ` ${left} `,
    room = w - 4 - width(l) - 3,
    r = right && room >= 8 ? ` ${cut(right, room)} ` : ''
  return r ? `${l}${'─'.repeat(w - 4 - width(l) - width(r))}${r}` : cut(l, Math.max(1, w - 4))
}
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
// A fact's colour by its factRole (the inspector's scale).
export const FACT_FG = { ok: C.ok, accent: C.accentText, err: C.err, dim: C.faint } as const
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
  const who = decidingOf(s),
    deciding = who === 'product'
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
    // the watch on the product's decision: … till it answers
    who === 'watch' && !w && { kind: 'watch', cells: [[`${t('factory.stage.watch')} …`, C.faint]] },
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
