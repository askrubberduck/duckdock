// One owner for a composition root's timers, subscriptions and disposers. stop() undoes them newest first, once; one
// that throws does not skip the older ones (the first error is rethrown after). Registering after it is a no-op (every,
// after) or disposes at once (add). Node- and zod-free: hostd, serve and the clients import it.

// The timer functions it runs on: globalThis, or a test's fake.
export type Clock = {
  setInterval(f: () => void, ms: number): unknown
  clearInterval(h: unknown): void
  setTimeout(f: () => void, ms: number): unknown
  clearTimeout(h: unknown): void
}

export type Lifetime = {
  // Each returns its cancel: the timer cleared and dropped from the lifetime. name: onRun hears it before each run.
  every(ms: number, f: () => unknown, opts?: { unref?: boolean; name?: string }): () => void
  after(ms: number, f: () => unknown): () => void
  add(dispose: () => unknown): void
  stop(): void
}

const noop = () => {}
// unref: Bun's and node's timers; a browser's are numbers.
const unref = (h: unknown) => (h as { unref?: () => void } | null)?.unref?.()

export function lifetime(clock: Clock = globalThis, onRun?: (name: string) => void): Lifetime {
  const live = new Set<() => unknown>()
  let stopped = false
  const own = (d: () => unknown) => {
    if (stopped) return void d()
    live.add(d)
  }
  const cancel = (d: () => unknown) => () => void (live.delete(d) && d())
  const self: Lifetime = {
    every(ms, f, opts) {
      if (stopped) return noop
      const name = opts?.name
      const h = clock.setInterval(name && onRun ? () => (onRun(name), f()) : f, ms)
      if (opts?.unref) unref(h)
      const d = () => clock.clearInterval(h)
      own(d)
      return cancel(d)
    },
    after(ms, f) {
      if (stopped) return noop
      const d = () => clock.clearTimeout(h)
      const h = clock.setTimeout(() => (live.delete(d), f()), ms)
      own(d)
      return cancel(d)
    },
    add: own,
    stop() {
      if (stopped) return
      stopped = true
      const ds = [...live].reverse()
      live.clear()
      let err: { e: unknown } | undefined
      for (const d of ds)
        try {
          d()
        } catch (e) {
          err ??= { e }
        }
      if (err) throw err.e
    },
  }
  return self
}
