// The command rules in an agent's terminals (hostd/server/term.ts). hostd reads there what the agent types, in every
// permission mode: a program in a terminal asks nothing.
// ponytail: it sees the typed characters, not what the shell makes of them (Up, Tab, C-r), as a rule sees no alias.
import { decide } from '../lib/rules.ts'
import { commands } from '../lib/shell-words.ts'
import type { PermissionRule } from '../schema/settings.ts'

type Typed = { terminal?: unknown; text?: unknown; keys?: unknown }
// CLEAR: the line is gone, with those it goes on from (END) or alone. MAYBE: it may be, by what reads the key.
const [BACK, END, CLEAR, MAYBE] = ['\x7f', '\x03', '\x15', '\x04']
const KEYS: Record<string, string> = {
  ...{ Enter: '\n', 'C-m': '\n', 'C-j': '\n', 'C-o': '\n' }, // each starts the line in a shell
  ...{ Space: ' ', BSpace: BACK, 'C-h': BACK, 'C-c': END, 'C-u': CLEAR, Tab: '\t', 'C-i': '\t' },
}
const charOf = (c: string) =>
  c === '\r' ? '\n' : c === '\b' ? BACK : c < ' ' && !['\n', '\t', END, CLEAR].includes(c) ? MAYBE : c
const PASTED = /\x1b\[20[01]~/g // the marks around a pasted text
// Any order of the marks. Shift or Alt beside Ctrl leaves C-S-m and S-C-j Enter; what else such a key does, a shell says.
const keyed = (k: string) => {
  const [, marks = '', key = k] = /^((?:[CMS]-)+)(.+)$/.exec(k) ?? []
  if (key === 'Enter') return '\n'
  if (marks.includes('C')) {
    const c = KEYS[`C-${key.toLowerCase()}`]
    return c === '\n' || marks === 'C-' ? (c ?? MAYBE) : MAYBE
  }
  if (marks.includes('M')) return MAYBE
  return KEYS[key] ?? (key.length === 1 ? key : MAYBE)
}

// By a terminal, the lines that may stand at its prompt, by what an agent typed since the last command: a program may
// have taken what came before a call (a pager its q) or before a new line (a text's), so each begins one more.
const open = new Map<string, string[]>()
const LINES_MAX = 10
const LINE_MAX = 8000

function read(x: unknown) {
  const { terminal, text, keys } = (x ?? {}) as Typed // an agent's own words for its call, till hostd parses the call
  const id = typeof terminal === 'string' ? terminal : ''
  const chars = [
    ...(typeof text === 'string' ? text.replaceAll('\r\n', '\n').replaceAll(PASTED, '') : ''),
    ...(Array.isArray(keys) ? keys.map((k) => keyed(String(k))) : []),
  ]
  let lines = [...(open.get(id) ?? []), '']
  const ran: string[] = []
  let all = lines[0]! // as the human reads it
  const kept = (l: string) => l.slice(0, l.lastIndexOf('\n') + 1)
  for (const c of chars.map(charOf)) {
    if (c === END) lines = ['']
    else if (c === CLEAR) lines = lines.map(kept)
    else if (c === MAYBE) lines = [...lines.filter(Boolean), '']
    else if (c === '\n') {
      // the shell goes on with a line that has an open quote or a \ at its end
      const whole = lines.filter((l) => commands(l)),
        on = lines.filter((l) => !whole.includes(l) || /(^|[^\\])(\\\\)*\\$/.test(l))
      ran.push(...whole)
      lines = [...on.map((l) => `${l}\n`.slice(0, LINE_MAX)), ''].slice(-LINES_MAX)
    } else lines = lines.map((l) => (c === BACK ? l.slice(0, -1) : l + c))
    all = c === BACK ? all.slice(0, -1) : c === CLEAR || c === END ? kept(all) : all + (c === MAYBE ? '\n' : c)
  }
  return { id, ran: [...new Set(ran)], lines: [...new Set(lines)].filter(Boolean), all: all.trim() }
}

// The strictest rule over the commands that this input starts, and all that it types then. A rule that allows a command
// does not count: hostd does not know what reads the line, an ssh to another host too.
export function termVerdict(rules: readonly PermissionRule[], x: unknown) {
  const strict = rules.filter((r) => r.tool !== undefined || r.decision !== 'allow'),
    { ran, all } = read(x)
  // zsh reads a # at its prompt as a word
  const found = ['', ...ran]
    .flatMap((l) => [l, l.replaceAll(/(^|[\s;&|])#/g, '$1\\#')])
    .flatMap((command) => decide(strict, 'mcp__duckdock__term_send', { command }) ?? [])
  const v = found.find((y) => y.decision === 'deny') ?? found.find((y) => y.decision === 'ask') ?? found[0]
  return v && { ...v, ...(ran.length && { command: all }) }
}
// Whether it ends a line: a command may begin.
export const termStarts = (x: unknown) => read(x).ran.length > 0
export function termTyped(x: unknown) {
  const { id, lines } = read(x)
  if (lines.length) open.set(id, lines)
  else open.delete(id)
}
export const termForget = (id: string) => void open.delete(id)
