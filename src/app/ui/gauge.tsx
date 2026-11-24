/** @jsxImportSource react */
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
  groups = 1,
  per = 20,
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
  const n = groups * per,
    p = known(pct)
  const lit = (Math.min(100, Math.max(0, p ?? 0)) / 100) * n,
    full = Math.floor(lit)
  const seg = (k: number) => (k < full ? 'on' : k === full && lit > full ? 'on half' : undefined)
  const at = pace == null ? null : pace * groups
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
        {Array.from({ length: groups }, (_, g) => (
          <span key={g}>
            {Array.from({ length: per }, (_, j) => (
              <i
                key={j}
                className={seg(g * per + j)}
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
      {at !== null && (
        <span className="gauge-time">
          {Array.from({ length: groups }, (_, g) => (
            <i
              key={g}
              className={at >= g + 1 ? 'on' : at > g ? 'on half' : undefined}
            />
          ))}
        </span>
      )}
    </span>
  )
}
