// A map whose entries live ms from their insert, on the clock now. get: a live entry; peek: any, stale too; age: a
// live entry's ms since its insert. sweep: each insert drops the entries past ms, for a cache keyed by ids that never
// repeat; its peek sees no stale entry then. sweep needs a now that never goes back (performance.now, not Date.now),
// and it stamps each insert with now(), ignoring a caller's t: the map stays in time order.
export function ttlCache<V>(ms: number, now = Date.now, sweep = false) {
  const m = new Map<string, { at: number; v: V }>()
  const get = (k: string, t = now()) => {
    const e = m.get(k)
    return e && t - e.at < ms ? e.v : undefined
  }
  // A re-insert goes last, so the map runs oldest first: the sweep stops at the first live entry.
  const put = (k: string, v: V, t: number) => {
    if (!sweep) return void m.set(k, { at: t, v })
    t = now()
    m.delete(k)
    m.set(k, { at: t, v })
    for (const [key, e] of m) {
      if (t - e.at < ms) break
      m.delete(key)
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
    // One run per key at a time: a live entry is returned, refresh skips it. A rejected promise is dropped (unless
    // another run replaced it). t: the call's clock, both for the check and the insert; else now() at each.
    once(k: string, refresh: boolean | undefined, run: () => V, t?: number): V {
      const hit = refresh ? undefined : get(k, t)
      if (hit !== undefined) return hit
      const v = run()
      put(k, v, t ?? now())
      void Promise.resolve(v).catch(() => m.get(k)?.v === v && m.delete(k))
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
