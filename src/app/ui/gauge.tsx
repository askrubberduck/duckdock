/** @jsxImportSource react */
import type { CSSProperties } from 'react'

// The usage percent in tabular monospace, and a load tick's colour.

const known = (x: number | null) => (x !== null && Number.isFinite(x) ? x : null)

// A percent figure in tabular monospace; null: unknown ("--").
export function Lcd({ pct, className }: { pct: number | null; className?: string }) {
  const p = known(pct)
  return (
    <span className={className ? `lcd ${className}` : 'lcd'}>
      <span className="lcd-d">{p === null ? '--' : String(Math.round(p))}</span>
      <span className="lcd-u">%</span>
    </span>
  )
}

// A tick's colour by its heat (client system.ts): fg, blending to warn at 1, to err at 2; undefined: fg.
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
