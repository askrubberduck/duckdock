// OSC 7501, the program status protocol (superlogical.com/rex/docs/build/program-status, rev 0.4): a program reports
// its own state as `ESC ] 7501 ; key=value:… (BEL | ESC \)`. Only the root record counts here: a report with an id is
// a child task's. Its state and, while blocked, its kind; `clear` ends the status. Zod- and node-free: the app bundles it.
const PROGRAM_STATES = ['idle', 'working', 'done', 'blocked', 'error'] as const
const KINDS = ['permission', 'question', 'auth'] as const
export type ProgramStatus = {
  state: (typeof PROGRAM_STATES)[number]
  kind?: (typeof KINDS)[number]
}

const OSC = '\x1b]7501;'
const MAX = 4096 // a longer body is no report: its bytes pass as text

// One report's body: its status, null for clear, undefined when it is none of the root's (a child's, a query, broken).
function report(body: string): ProgramStatus | null | undefined {
  const kv = new Map<string, string>()
  for (const p of body.split(':')) {
    const m = /^\s*([a-z]+)\s*=\s*([\w.,+/=-]*)\s*$/.exec(p)
    if (m) kv.set(m[1]!, m[2]!)
  }
  if (kv.has('id')) return undefined
  const state = kv.get('state')
  if (state === 'clear') return null
  const s = PROGRAM_STATES.find((x) => x === state)
  if (!s) return undefined
  const kind = s === 'blocked' ? KINDS.find((k) => k === kv.get('kind')) : undefined
  return kind ? { state: s, kind } : { state: s }
}

// The spec's lifetimes: working and blocked end with their program (its exit, the shell's prompt); done, error and
// idle stay till the next report.
export const outlives = (s: ProgramStatus) => s.state !== 'working' && s.state !== 'blocked'

// A status as one word (`blocked:auth`), as hostd keeps a terminal's on its tmux pane (terms.ts), and back: '' and any
// word that is no status read as none.
export const statusText = (s: ProgramStatus | null) => (s ? [s.state, s.kind].filter(Boolean).join(':') : '')
export const statusOf = (v: string) => (v ? (report(`state=${v.replace(':', ':kind=')}`) ?? undefined) : undefined)

// A stream's reader: each chunk's text without its 7501 reports, and the last report's status in it (undefined: none;
// null: cleared). A report split across chunks waits for its end. end: the stream is over, what waits goes out as text.
export function programStatus() {
  let held = ''
  return (chunk: string, end = false): { text: string; status?: ProgramStatus | null } => {
    let s = held + chunk,
      text = '',
      status: ProgramStatus | null | undefined
    held = ''
    for (;;) {
      const at = s.indexOf(OSC)
      if (at < 0) {
        let k = end ? 0 : Math.min(OSC.length - 1, s.length) // a tail that may start a report waits
        while (k > 0 && !OSC.startsWith(s.slice(-k))) k--
        held = s.slice(s.length - k)
        text += s.slice(0, s.length - k)
        break
      }
      text += s.slice(0, at)
      const body = s.slice(at + OSC.length),
        stop = body.search(/\x07|\x1b\\/)
      if (stop < 0 || stop > MAX) {
        if (!end && body.length <= MAX) {
          held = s.slice(at)
          break
        }
        text += OSC // no report after all: its bytes pass as text
        s = body
        continue
      }
      const r = report(body.slice(0, stop))
      if (r !== undefined) status = r
      s = body.slice(stop + (body[stop] === '\x07' ? 1 : 2))
    }
    return status === undefined ? { text } : { text, status }
  }
}
