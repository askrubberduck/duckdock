import { useEffect, useState } from 'react'

import { timer } from './format.ts'

export const TICK_MS = 150

// The turn line's spinner (app chat.tsx, TUI working.tsx): a frame a tick, a 1.5 s cycle; a frame a second with
// reduced motion (useTick's wholeSeconds).
export const SPIN = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
export const spinFrame = (now = Date.now(), wholeSeconds = false) =>
  SPIN[Math.floor(now / (wholeSeconds ? 1000 : TICK_MS)) % SPIN.length]!

const ticking = new Set<() => void>()
let ticker: ReturnType<typeof setInterval> | undefined

export function onTick(f: () => void) {
  ticking.add(f)
  ticker ??= setInterval(() => ticking.forEach((g) => g()), TICK_MS)
  return () => {
    ticking.delete(f)
    if (!ticking.size) {
      clearInterval(ticker)
      ticker = undefined
    }
  }
}

export function useTick(on: boolean, wholeSeconds = false) {
  const [, tick] = useState(0)
  useEffect(() => {
    if (!on) return
    let second = Math.floor(Date.now() / 1000)
    return onTick(() => {
      if (wholeSeconds) {
        const next = Math.floor(Date.now() / 1000)
        if (next === second) return
        second = next
      }
      tick((n) => n + 1)
    })
  }, [on, wholeSeconds])
}

// A re-render each 30 s, for a "N ago" that moves on by itself. A new restart value restarts the 30 s.
export function useSlowTick(on = true, restart?: unknown) {
  const [, tick] = useState(0)
  useEffect(() => {
    if (!on) return
    const i = setInterval(() => tick((n) => n + 1), 30_000)
    return () => clearInterval(i)
  }, [on, restart])
}

export type ElapsedTime = { from: number; to?: number }

export function useElapsed(from?: number, to?: number, wholeSeconds = false) {
  useTick(from !== undefined && to === undefined, wholeSeconds)
  return from === undefined ? '' : timer((to ?? Date.now()) - from, to !== undefined || !wholeSeconds)
}
