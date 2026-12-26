// One thing at a time for each key, in the order they came. One that fails holds up none.
export function turns<K>() {
  const tails = new Map<K, Promise<unknown>>()
  return <T>(k: K, f: () => Promise<T>): Promise<T> => {
    const next = (tails.get(k) ?? Promise.resolve()).then(f)
    const tail: Promise<unknown> = next.catch(() => {}).finally(() => void (tails.get(k) === tail && tails.delete(k)))
    tails.set(k, tail)
    return next
  }
}
