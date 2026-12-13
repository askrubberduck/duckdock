import { useEffect, useState } from 'react'

// A confirm that tracks its item: st is the state of the item when asked (state reads it). The item gone or moved on
// since, the question goes. live is a function: state may read values that the caller computes after this hook.
export function useAsk<A>(state: (a: A) => unknown) {
  const [asking, setAsking] = useState<{ a: A; st: unknown } | null>(null)
  const live = () => (asking && state(asking.a) === asking.st ? asking.a : null)
  useEffect(() => void (asking && !live() && setAsking(null)))
  return { live, ask: (a: A) => setAsking({ a, st: state(a) }), close: () => setAsking(null) }
}
