// A map whose entries live ms from their insert, on the clock now, at most max settled ones (an insert past max drops
// the oldest). get: a live entry; peek: any, stale too; age: a live entry's ms since its insert. sweep: each insert drops
// the entries past ms, for a cache keyed by ids that never repeat; its peek sees no stale entry then. sweep needs a now
// that never goes back (performance.now, not Date.now), and it stamps each insert with now(), ignoring a caller's t: the
// map stays in time order.
export function ttlCache<V>(ms: number, max: number, now = Date.now, sweep = false) {
  const m = new Map<string, { at: number; v: V; pending?: true }>()
  const get = (k: string, t = now()) => {
    const e = m.get(k)
    return e && t - e.at < ms ? e.v : undefined
  }
  // A re-insert goes last, so the map runs oldest first: the sweep and max stop at the first entry they keep.
  const put = (k: string, v: V, t: number, pending?: true) => {
    if (sweep) t = now()
    m.delete(k)
    m.set(k, { at: t, v, ...(pending && { pending }) })
    // A pending run stays, so once() can still join it: it is dropped once settled.
    for (const [key, e] of m) {
      if (m.size <= max && !(sweep && t - e.at >= ms)) break
      if (!e.pending) m.delete(key)
    }
  }
  return {
    get,
    peek: (k: string) => m.get(k)?.v,
    age(k: string, t = now()) {
      const e = m.get(k)
      return e && t - e.at < ms ? t - e.at : undefined
    },
    set: (k: string, v: V, t = now()) => put(k, v, t),
    // One run per key at a time: a pending run is joined, refresh too; a live entry is returned, refresh skips it. A
    // settled run is stamped again then, and a rejected one dropped, only while it is still the entry: a key cleared or
    // replaced meanwhile is never refilled by it. t: the call's clock, for the check and both stamps; else now() at each.
    once(k: string, refresh: boolean | undefined, run: () => V, t?: number): V {
      const e = m.get(k)
      if (e?.pending) return e.v
      const hit = refresh ? undefined : get(k, t)
      if (hit !== undefined) return hit
      const v = run()
      if (!(v instanceof Promise)) {
        put(k, v, t ?? now())
        return v
      }
      const mine = () => m.get(k)?.v === v
      put(k, v, t ?? now(), true)
      void v.then(
        () => mine() && put(k, v, t ?? now()),
        () => mine() && m.delete(k),
      )
      return v
    },
    delete: (k: string) => m.delete(k),
    keys: () => m.keys(),
    clear(pred?: (k: string) => boolean) {
      if (!pred) return m.clear()
      for (const k of m.keys()) if (pred(k)) m.delete(k)
    },
  }
}

// One run per key at a time, for a result a cache keeps by its own rule (a fetchedAt, a generation) that once() cannot
// judge: run joins the pending start; drop forgets it (its settle then leaves a newer run alone).
export function flights<V>() {
  const m = new Map<string, Promise<V>>()
  return {
    run(k: string, start: () => Promise<V>): Promise<V> {
      let p = m.get(k)
      if (!p) {
        const q: Promise<V> = start().finally(() => m.get(k) === q && m.delete(k))
        m.set(k, (p = q))
      }
      return p
    },
    has: (k: string) => m.has(k),
    drop: (k: string) => m.delete(k),
  }
}
