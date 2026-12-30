// Prepare server's run (app/hosts/prep-host.tsx): its rows, and what its terminal session says. hosts/prep.sh prints a mark
// around each of its steps, `tailscale up` prints a login link, sudo and passwd ask on the open line. React- and
// zod-free: the app bundles it.
import { t } from '../../i18n/index.ts'
import type { HostKit } from '../../protocol.ts'

export type St = 'q' | 'run' | 'ok' | 'fail' | 'skip'
export type Row = { k: string; label: string; st: St; why?: string; at?: number; ms?: number } // at: its start; ms: its time

// The tailnet name hosts/prep.sh asks for: the alias in a hostname's letters.
export const tsName = (alias: string) =>
  alias
    .replace(/[^A-Za-z0-9-]/g, '-')
    .replace(/^-+/, '')
    .slice(0, 63) || 'duckdock'

// The run's steps in their order. group: the host's group's name, null without the group part; mine: the library's
// kits to add to it.
export const plan = (o: {
  sys: boolean
  ts: boolean
  add: boolean
  rootStays: boolean
  group: string | null
  mine: Iterable<string>
}): Row[] =>
  [
    ...(o.sys ? [{ k: 'sys', label: t('prep.run.sys') }] : []),
    ...(o.ts ? [{ k: 'ts', label: t('prep.mark.tailscale') }] : []),
    ...(o.add ? [{ k: 'add', label: t('prep.run.add') }] : []),
    ...(!o.add && o.rootStays ? [{ k: 'root', label: t('prep.run.root') }] : []),
    ...(o.group !== null ? [{ k: 'group', label: t('prep.run.group', { name: o.group }) }] : []),
    ...(o.group !== null ? [...o.mine] : []).map((m) => ({ k: `mine:${m}`, label: t('prep.run.mine', { name: m }) })),
    ...(o.ts
      ? [
          { k: 'route', label: t('prep.run.route') },
          { k: 'hn', label: t('prep.run.hostname') },
        ]
      : []),
  ].map((r) => ({ ...r, st: 'q' as St }))

// The run's kit step ends once the host has the kit's version and each of its tools, and install.sh (script: the kit
// has one) ran ok for it.
export const kitDone = (have: HostKit | undefined, version: string, script: boolean) =>
  !!have
  && have.version === version
  && have.tools.every((x) => x.state === 'ok')
  && (!script || have.script?.state === 'ok')

// Row k's new state at now: run starts its time, an end stops it (a skip has none); why: a failure's text
export const markRow = (rs: Row[] | null, k: string, st: St, now: number, why?: string) =>
  rs
  && rs.map((r) =>
    r.k !== k
      ? r
      : st === 'run'
        ? { ...r, st, at: now, ms: undefined, why: undefined }
        : { ...r, st, ...(why && { why }), ...(r.at && st !== 'skip' && { ms: now - r.at }) },
  )
// A retry: the rows not done wait again
export const retryRows = (rs: Row[] | null, done: ReadonlySet<string>) =>
  rs && rs.map((r) => (done.has(r.k) ? r : { ...r, st: 'q' as St, why: undefined }))
// A run that ends on an error: a step cut mid-way (a ^C in the script) sends no end mark
export const cutRows = (rs: Row[] | null) => rs && rs.map((r) => (r.st === 'run' ? { ...r, st: 'fail' as St } : r))
// Step k's state; no row: nothing to do
export const stOf = (rs: Row[] | null, k: string): St => (!rs ? 'q' : (rs.find((r) => r.k === k)?.st ?? 'ok'))

const MARK = /^@@duckdock (begin|end) (\w+)(?: (\d+))?\r?$/gm
const URL_RE = /https:\/\/login\.tailscale\.com\/\S+|https:\/\/\S+\/register\/\S+/
// A password prompt that waits on the terminal's last line: sudo's, passwd's (an external tool's text)
const PASS_RE = /(\[sudo\] password(?: for [^:\n]+)?|(?:New|Retype new|Current) password|Password):\s*$/i

// A terminal session's own state. marks: hosts/prep.sh's steps but Tailscale (a run row of its own); ask: the password
// prompt it waits on; link: a Tailscale login link, linkAt: when the first one came; open: an incomplete last line.
export type Session = { marks: Record<string, St>; ask: string; link: string; linkAt: number | null; open: string }
export const session = (): Session => ({ marks: {}, ask: '', link: '', linkAt: null, open: '' })
export const noLink = (s: Session): Session => ({ ...s, link: '', linkAt: null })
export const cutMarks = (s: Session): Session => ({
  ...s,
  marks: Object.fromEntries(Object.entries(s.marks).map(([k, v]) => [k, v === 'run' ? 'fail' : v])),
})

// A chunk of the terminal's output at now. Marks and links come from whole lines only: a chunk may end mid-line, the
// open line waits for the next. ts: the Tailscale step's marks, in their order.
export function feed(s: Session, chunk: string, now: number): { s: Session; ts: St[] } {
  const text = s.open + chunk,
    cut = text.lastIndexOf('\n') + 1
  // only the open line is cut: a long progress line without a newline stays bounded, a whole line is never lost
  const lines = text.slice(0, cut),
    open = text.slice(cut).slice(-4096)
  let marks = s.marks
  const ts: St[] = []
  for (const m of lines.matchAll(MARK)) {
    const st: St = m[1] === 'begin' ? 'run' : m[3] === '0' ? 'ok' : 'fail'
    if (m[2] === 'tailscale') ts.push(st)
    else if (marks[m[2]!] !== st) marks = { ...marks, [m[2]!]: st }
  }
  // the link in the last 4 KB of whole lines: URL_RE backtracks over a long run of text without spaces
  const u = URL_RE.exec(lines.slice(-4096))?.[0]
  // a prompt waits on the open line; any line after it answered it
  const pw = PASS_RE.exec(open)?.[1]
  return {
    s: {
      marks,
      open,
      link: u ?? s.link,
      linkAt: u && !s.link ? now : s.linkAt,
      ask: pw || cut ? (pw ?? '') : s.ask,
    },
    ts,
  }
}
