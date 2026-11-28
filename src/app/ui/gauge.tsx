/** @jsxImportSource react */
import type { CSSProperties } from 'react'

import { BAR_TICKS, gaugeTicks } from '../../client/models.ts'
import { WINDOW_AT } from '../../client/store.ts'

// The usage figures: a percent on the seven-segment face (DSEG7, its unlit "8"s under it), and the tick gauge.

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
function LcdText({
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

// A tick's colour by its heat (client gaugeTicks): fg, blending to warn at 1, to err at 2; undefined: fg.
export const heatStyle = (h: number) =>
  h <= 0
    ? undefined
    : ({
        '--h':
          h >= 2
            ? 'var(--err)'
            : h < 1
              ? `color-mix(in srgb, var(--warn) ${Math.round(h * 100)}%, var(--fg))`
              : `color-mix(in srgb, var(--err) ${Math.round((h - 1) * 100)}%, var(--warn))`,
      } as CSSProperties)

// A gauge of n thin ticks: lit up to pct, the tick pct falls inside at half, each coloured by its position (at: the
// warn and err thresholds). mark (0..1): the accent tick, where the context compacts or the window's time is now.
export function Gauge({
  pct,
  label,
  n = BAR_TICKS,
  at = WINDOW_AT,
  mark,
  markTip,
  className,
}: {
  pct: number | null
  label: string
  n?: number
  at?: readonly [number, number]
  mark?: number | null
  markTip?: string
  className?: string
}) {
  const p = known(pct)
  return (
    <span
      className={className ? `gauge ${className}` : 'gauge'}
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={p ?? undefined}
    >
      {gaugeTicks(p, n, at, mark).map((k, i) => (
        <i
          key={i}
          className={[k.on && 'on', k.half && 'half', k.mark && 'mark'].filter(Boolean).join(' ') || undefined}
          style={heatStyle(k.heat)}
          title={k.mark ? markTip : undefined}
        />
      ))}
    </span>
  )
}
