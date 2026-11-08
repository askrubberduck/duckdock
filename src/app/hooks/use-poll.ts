import { useEffect } from 'react'

// Loads each item now and every 60 s while the window has focus, and again when the items change.
export function usePoll<T>(items: readonly T[], load: (x: T) => void) {
  useEffect(() => {
    const go = (all: boolean) => (all || document.hasFocus()) && items.forEach(load)
    go(true)
    const timer = setInterval(() => go(false), 60_000)
    return () => clearInterval(timer)
  }, [items.join()])
}
