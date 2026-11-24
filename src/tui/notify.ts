import { type Notify } from '../client/prefs.ts'

// The TUI's call to the human: a desktop notification (OSC 9, or OSC 777 where the terminal takes that), else the bell.
// As codex's (tui/src/notifications): OSC 9 only in terminals known to show it, inside tmux wrapped for passthrough
// (tmux's allow-passthrough must be on), the body cut to 255 bytes (Ghostty's buffer).
const MAX = 255
type Env = Record<string, string | undefined>
// Each var survives tmux and ssh where TERM_PROGRAM does not (inside tmux it reads "tmux").
const osc9 = (e: Env) =>
  ['ghostty', 'iTerm.app', 'WezTerm', 'WarpTerminal'].includes(e.TERM_PROGRAM ?? '')
  || /kitty|ghostty/.test(e.TERM ?? '')
  || e.LC_TERMINAL === 'iTerm2'
  || !!(e.GHOSTTY_RESOURCES_DIR || e.KITTY_WINDOW_ID || e.WEZTERM_PANE)
const osc777 = (e: Env) => /^(foot|rxvt)/.test(e.TERM ?? '')
const cut = (s: string) => {
  if (Buffer.byteLength(s) <= MAX) return s
  let out = ''
  for (const c of s) {
    if (Buffer.byteLength(out + c) > MAX - 3) break // '…' is 3 bytes
    out += c
  }
  return out + '…'
}
// What to write for text: the bell where the terminal shows no notification, or how is 'bell'; '' for 'off'.
export function notifySeq(text: string, how: Notify, env: Env = process.env): string {
  if (how === 'off') return ''
  const p = how === 'bell' ? undefined : osc777(env) ? 777 : osc9(env) ? 9 : undefined
  if (!p) return '\x07'
  // eslint-disable-next-line no-control-regex
  let body = text.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')
  if (p === 777) body = body.replaceAll(';', '；') // ; delimits OSC 777's fields
  body = cut(body)
  const seq = p === 9 ? `\x1b]9;${body}\x07` : `\x1b]777;notify;duckdock;${body}\x1b\\`
  return env.TMUX ? `\x1bPtmux;${seq.replaceAll('\x1b', '\x1b\x1b')}\x1b\\` : seq
}
