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
// A program asks first whether the terminal knows the protocol; the reply is all that a terminal ever writes back. A
// reply that a tty echoes is no query: it goes on after its '?'.
const ASKS = /\x1b\]7501;\s*\?\s*(?:\x07|\x1b+\\)/
export const PROGRAM_REPLY = `${OSC}?:states=${PROGRAM_STATES.join()}:kinds=${KINDS.join()}\x1b\\`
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

// What a terminal's program last said. call: when it last asked for the human (hostd's clock, ms), by its status (calls)
// or, note, by a notification of its own (OSC 9, 777).
export type ProgramSaid = { status?: ProgramStatus; call?: { at: number; note?: true } }
const calls = (s: ProgramStatus) => s.state !== 'working' && s.state !== 'idle'
export const saidAt = (status: ProgramStatus, at: number): ProgramSaid => ({
  status,
  ...(calls(status) && { call: { at } }),
})

// It as one word (`blocked:auth@<at>`, a notification's `@<at>!`), as hostd keeps a terminal's on its tmux pane
// (terms.ts), and back: what is no status or no call reads as none.
export const saidText = ({ status: s, call }: ProgramSaid) =>
  [s?.state, s?.kind].filter(Boolean).join(':') + (call ? `@${call.at}${call.note ? '!' : ''}` : '')
export function readSaid(v: string): ProgramSaid {
  const [, word = '', at, note] = /^([^@]*)(?:@(\d+)(!?))?$/.exec(v) ?? []
  const status = word ? report(`state=${word.replace(':', ':kind=')}`) : undefined
  return { ...(status && { status }), ...(at && { call: { at: Number(at), ...(note && { note: true as const }) } }) }
}

const GAP = 3000 // what a program says within it is one call: a ring in a loop, or one with a status
// A terminal's output, chunk by chunk, to what its program says from then on; undefined: nothing new.
export function programSaid(was: ProgramSaid) {
  const osc = programStatus(),
    noted = heard(NOTE)
  let told = 0 // its last report
  return (chunk: string, now: number): ProgramSaid | undefined => {
    let next = was
    for (const part of chunk.split(/(?=\x1b\]7501;)/)) {
      const { status } = osc(part)
      if (status === undefined) continue
      const same = status?.state === next.status?.state && status?.kind === next.status?.kind,
        // one more command that ended the same way
        again = status && outlives(status) && calls(status) && now - told >= GAP
      told = now
      if (same && !again) continue
      const { call: last } = next,
        ringing = last?.note && last
      const call = status && calls(status) ? { at: ringing && now - ringing.at < GAP ? ringing.at : now } : ringing
      next = { ...(status && { status }), ...(call && { call }) }
    }
    if (noted(chunk) && next.status?.state !== 'blocked' && now - (next.call?.at ?? 0) >= GAP)
      next = { ...next, call: { at: now, note: true } }
    return next === was ? undefined : (was = next)
  }
}
// OSC 9 (iTerm2's) and 777 notify, in tmux's passthrough too. An OSC 9 with a number first is ConEmu's: progress and such.
const NOTE = /\x1b\](?:9;(?!\d+;)|777;notify;)[^\x07\x1b]*(?:\x07|\x1b+\\)/
export const programAsks = () => heard(ASKS)
// Whether a chunk of a stream ends such an escape; one split across chunks counts at its end.
function heard(re: RegExp) {
  let held = ''
  return (chunk: string) => {
    const s = held + chunk
    const at = s.lastIndexOf('\x1b]'),
      open = at >= 0 && s.length - at <= MAX && !/\x07|\x1b\\/.test(s.slice(at))
    held = open ? s.slice(at) : s.endsWith('\x1b') ? '\x1b' : ''
    return re.test(s)
  }
}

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
        st = /\x07|\x1b+\\/.exec(body), // in tmux's passthrough its ESC is doubled
        stop = st?.index ?? -1
      if (!st || stop > MAX) {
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
      s = body.slice(stop + st[0].length)
    }
    return status === undefined ? { text } : { text, status }
  }
}
