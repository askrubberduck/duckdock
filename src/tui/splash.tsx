import { useKeyboard, useTerminalDimensions } from '@opentui/react'
import { useEffect, useState } from 'react'

import { C } from './views.tsx'

const WORD = 'duckdock'

// The launch: the word letter by letter, ~0.6 s, then the app. Any key skips it.
export function Splash({ done }: { done: () => void }) {
  const [n, setN] = useState(0)
  const { width, height } = useTerminalDimensions()
  useKeyboard(() => done())
  useEffect(() => {
    const t = setTimeout(() => (n < WORD.length ? setN(n + 1) : done()), n < WORD.length ? 50 : 250)
    return () => clearTimeout(t)
  }, [n])
  return (
    <box
      width={width}
      height={height}
      justifyContent="center"
      alignItems="center"
    >
      <text fg={C.text}>{WORD.slice(0, n).padEnd(WORD.length)}</text>
    </box>
  )
}
