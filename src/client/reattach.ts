// A duckdock terminal cut off from serve or its host attaches again: tmux kept it. One that never opened does not.
// Its tries back off from RETRY_MS to RETRY_MAX_MS; note says it reconnects, once for each gap.
const RETRY_MS = 1000
const RETRY_MAX_MS = 15_000

export function reattach(note: () => void) {
  let opened = false,
    waiting = false,
    tries = 0,
    timer: ReturnType<typeof setTimeout> | undefined
  return {
    get waiting() {
      return waiting
    },
    // its output came: open, and the backoff starts over
    data: () => ((opened = true), (waiting = false), (tries = 0)),
    // false: it never opened, nothing is tried
    again(go: () => void) {
      if (!opened) return false
      if (!waiting) ((waiting = true), note())
      timer = setTimeout(go, Math.min(RETRY_MS * 2 ** tries++, RETRY_MAX_MS))
      return true
    },
    stop: () => clearTimeout(timer),
  }
}
