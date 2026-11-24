/** @jsxImportSource react */
import { BAR_GRID, gaugeCells, paceCells, type Cell } from '../../client/models.ts'

// The usage figures: a percent on the seven-segment face (DSEG7, its unlit "8"s under it), and the segmented gauge.

const known = (x: number | null) => (x !== null && Number.isFinite(x) ? x : null)

// A percent on the LCD; null: unknown ("--"). The ghost "888" holds the width, so the figure never moves.
export function Lcd({ pct, className }: { pct: number | null; className?: string }) {
  const p = known(pct)
  return (
    <LcdText
      text={p === null ? '--' : String(Math.round(p))}
      unit="%"
      ghost="888"
      className={className}
    />
  )
}

// Any figure on the LCD, its unit in the sans. ghost: the unlit segments; by default an "8" for each digit.
export function LcdText({
  text,
  unit,
  ghost = text.replace(/\d/g, '8'),
  className,
}: {
  text: string
  unit: string
  ghost?: string
  className?: string
}) {
  return (
    <span className={className ? `lcd ${className}` : 'lcd'}>
      <span
        className="lcd-d"
        data-ghost={ghost}
      >
        {text}
      </span>
      <span className="lcd-u">{unit}</span>
    </span>
  )
}

// A gauge of slanted segments, groups × per: lit up to pct, the segment pct falls inside lit at half. pace (0..1, the
// window's time passed) lights a time line under it, a group a unit (an hour, a day), its current one at half.
// mark (0..1): a tick, where the context compacts.
export function Gauge({
  pct,
  label,
  groups = BAR_GRID.groups,
  per = BAR_GRID.per,
  pace,
  mark,
  markTip,
  className,
}: {
  pct: number | null
  label: string
  groups?: number
  per?: number
  pace?: number | null
  mark?: number
  markTip?: string
  className?: string
}) {
  const p = known(pct)
  const on = (c: Cell) => (c === 'on' ? 'on' : c === 'half' ? 'on half' : undefined)
  return (
    <span
      className={className ? `gauge ${className}` : 'gauge'}
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={p ?? undefined}
    >
      <span className="gauge-segs">
        {gaugeCells(p, { groups, per }).map((g, i) => (
          <span key={i}>
            {g.map((c, j) => (
              <i
                key={j}
                className={on(c)}
              />
            ))}
          </span>
        ))}
        {mark !== undefined && mark < 1 && (
          <b
            className="gauge-mark"
            style={{ left: `${mark * 100}%` }}
            title={markTip}
          />
        )}
      </span>
      {pace != null && (
        <span className="gauge-time">
          {paceCells(pace, groups).map((c, g) => (
            <i
              key={g}
              className={on(c)}
            />
          ))}
        </span>
      )}
    </span>
  )
}
