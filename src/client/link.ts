// The one socket of a page to serve: opened, lost, tried again with backoff, and replaced when it is dead but does not
// know it yet (a phone that slept). ws.ts speaks over it. Browser-safe.
import { ALIVE } from '../protocol.ts'
import type { SocketLike } from './rtc-socket.ts'

// connecting: tried now; away: the last try failed, the next ones go on by themselves till one opens or a retry().
export type LinkState = 'up' | 'connecting' | 'away'
export const linkLimits = { retryMs: 250, maxMs: 5000, openMs: 10_000 } // the backoff's start and cap; a try's longest

export function createLink(o: {
  open: () => SocketLike
  // sleeps: a phone's page, frozen with its socket. The desktop's is not: a new socket would end its terminals.
  sleeps: boolean
  openMs?: number // a try's longest, else linkLimits'
  up: () => void
  frame: (e: MessageEvent) => void
  down: (code?: number) => void // the open socket is gone
  failed: () => void // a try that never opened
}) {
  let state: LinkState = 'connecting',
    sock: SocketLike | null = null, // open, or the try under way
    stopped = false,
    auto = false, // tries again by itself: from the first open, or a retry()
    delay = linkLimits.retryMs,
    upAt = 0,
    heard = 0, // the last frame's
    next: ReturnType<typeof setTimeout> | undefined, // the next try, or the end of this one
    watch: ReturnType<typeof setInterval> | undefined
  const listeners = new Set<() => void>()
  const waiting: (() => void)[] = []
  const first = Promise.withResolvers<void>()
  const set = (s: LinkState) => {
    if (s === state) return
    state = s
    listeners.forEach((f) => f())
  }
  const settle = () => waiting.splice(0).forEach((f) => f())
  // Let go of at once: a dead socket's own close may come much later, or never.
  const drop = () => {
    clearTimeout(next)
    clearInterval(watch)
    const s = sock
    sock = null
    if (!s) return
    s.onopen = s.onmessage = s.onclose = null
    s.close()
  }
  const connect = () => {
    drop()
    const s = (sock = o.open())
    s.binaryType = 'arraybuffer'
    next = setTimeout(() => lost(), o.openMs ?? linkLimits.openMs)
    s.onopen = () => {
      clearTimeout(next)
      upAt = heard = Date.now()
      auto = true
      // serve pings each ALIVE.pingMs. Its own limit, not a shorter one: a large frame over a slow network holds them back.
      if (o.sleeps)
        watch = setInterval(() => !hidden() && Date.now() - heard > ALIVE.deadMs && lost(), ALIVE.deadMs / 3)
      set('up')
      first.resolve()
      settle()
      o.up()
    }
    s.onmessage = (e) => {
      heard = Date.now()
      o.frame(e)
    }
    s.onclose = (e) => lost(e.code)
  }
  const later = () => {
    next = setTimeout(connect, delay)
    delay = Math.min(delay * 2, linkLimits.maxMs)
  }
  function lost(code?: number) {
    const was = state === 'up'
    drop()
    if (!was) {
      set('away')
      first.reject(new Error('cannot connect to serve'))
      o.failed()
      if (auto && !stopped) later()
      return
    }
    // Closed as soon as it opened: a failed try, so the backoff goes on.
    const flapped = Date.now() - upAt < 1000
    if (!flapped) delay = linkLimits.retryMs
    set('connecting')
    o.down(code)
    if (!stopped) flapped ? later() : connect()
  }
  // Now, in place of a try under way or the backoff's wait. Resolves once it is up, or stopped.
  const retry = () => {
    stopped = false
    if (state === 'up') return Promise.resolve()
    auto = true
    delay = linkLimits.retryMs
    set('connecting')
    connect()
    return new Promise<void>((r) => waiting.push(r))
  }

  const hidden = () => typeof document !== 'undefined' && document.hidden
  // The page is back, or the network is. A try from before is on a path that may be gone. An open socket that missed a
  // ping slept with its page; one still heard (a tab in the background) stays, with the calls under way.
  const wake = () => {
    if (stopped || hidden()) return
    if (state !== 'up') void retry()
    else if (Date.now() - heard >= ALIVE.pingMs + 5000) lost()
  }
  if (o.sleeps && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', wake)
    addEventListener('online', wake)
  }

  connect()
  return {
    ready: first.promise, // the first try; rejects, with no other one, if it fails
    state: () => state,
    on: (f: () => void) => (listeners.add(f), () => void listeners.delete(f)),
    send: (data: string) => state === 'up' && sock?.send(data),
    lost: () => lost(),
    retry,
    stopped: () => stopped,
    stop() {
      stopped = true
      if (state === 'up') lost()
      else drop()
      first.reject(new Error('stopped'))
      settle()
    },
  }
}
