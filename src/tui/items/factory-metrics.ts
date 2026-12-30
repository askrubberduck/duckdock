// /factory's m: the numbers (client/factory/metrics.ts) over every project of every connected host, in monospace: a section's
// title, a row a project (its label LABEL_W wide, all's last) and its facts, each padded to its width; a week's meter a
// bar of METER_W, a host's sparks its last host.system answers. Zero faint, an escape or a closed PR err, hot warn.
import { lineProjects } from '../../client/factory/lane.ts'
import { metricsSections, type MetFact, type MetricsData, type MetSection } from '../../client/factory/metrics.ts'
import { t } from '../../i18n/index.ts'
import { type ProjectId, type Result, placeOf } from '../../protocol.ts'
import { C } from '../views.tsx'
import { segW } from './factory-term.ts'
import { hostLoadLines } from './host-load.ts'
import type { Cell } from './pop.ts'

const LABEL_W = 11,
  METER_W = 6

const factCells = (f: MetFact): Cell[] => {
  const zero = f.tone === 'zero',
    fg = zero ? C.faint : f.tone === 'warn' ? C.warn : C.dim
  const cells: Cell[] = [
    ...(f.name ? [[`${f.name} `, fg] as Cell] : []),
    [f.value, zero ? C.faint : f.tone === 'bad' ? C.err : f.tone === 'warn' ? C.warn : C.text, 'b'],
    ...(f.x ? [[` ${f.x}`, C.dim] as Cell] : []),
    ...(f.meter !== undefined
      ? [
          [
            ` ${'█'.repeat(Math.round(f.meter * METER_W))}${'░'.repeat(METER_W - Math.round(f.meter * METER_W))}`,
            fg,
          ] as Cell,
        ]
      : []),
  ]
  const w = segW(cells)
  return f.w && w < f.w ? [...cells, [' '.repeat(f.w - w), C.dim]] : cells
}
const factsCells = (fs: MetFact[]): Cell[] =>
  fs.flatMap((f, n) => [...(n ? [['  ', C.dim] as Cell] : []), ...factCells(f)])

export function metricsLines(ss: MetSection[]): Cell[][] {
  const out: Cell[][] = []
  for (const s of ss) {
    if (!s.rows.length && !s.notes.length) continue
    if (out.length) out.push([])
    out.push([[t(`factory.met.${s.id}`), C.faint, 'b']])
    for (const r of s.rows) {
      if (s.id === 'host' && r.hist?.length) {
        out.push([
          [r.label, r.hot ? C.err : C.text, 'b'],
          ...(r.hot ? [['  HOT', C.err, 'b'] as Cell, [` ${r.hot}`, C.err] as Cell] : []),
        ])
        for (const l of hostLoadLines(r.hist)) out.push(l.cells)
        continue
      }
      out.push([[r.label.slice(0, LABEL_W - 1).padEnd(LABEL_W), r.all ? C.dim : C.text, 'b'], ...factsCells(r.facts)])
    }
    for (const n of s.notes) out.push(factsCells(n))
  }
  return out.length ? out : [[[t('factory.met.none'), C.dim]]]
}

// Every connected host's projects (their names as findProject has them) and hosts, as metricsSections takes them.
export function metricsOf(
  fac: Record<string, Result<'factory.list'>>,
  met: MetricsData,
  name: (host: string, id: ProjectId) => string,
): MetSection[] {
  const hosts = Object.keys(fac)
  return metricsSections(
    hosts.flatMap((h) =>
      lineProjects(fac[h]!).flatMap((id) => {
        const m = met.metrics[h]?.find((x) => x.project === id)
        return m
          ? [
              {
                key: `${h}/${id}`,
                label: name(h, id),
                m,
                route: met.routes[h]?.find((x) => x.project === id),
                week: fac[h]!.projects[id]?.week ?? 0,
                cap: fac[h]!.projects[id]?.config?.weekUsd,
              },
            ]
          : []
      }),
    ),
    hosts.map((h) => ({
      name: h,
      hist: met.loads[h] ?? [],
      check: fac[h]!.items.find((i) => placeOf(i) === 'check')?.key,
    })),
  )
}
