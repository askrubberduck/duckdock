import { secretRef, type Question } from '../protocol.ts'

// Secret values become ${secret:NAME} in everything hostd stores or sends. One pass over the raw text: every
// occurrence of every secret line found first, overlapping or adjacent ones merged into one run, each run replaced
// once. Replacing one secret before finding the next would break the match of one overlapping it.
// What is matched, by design: a secret whole once it has 8+ characters, and each line of a multi-line one once it
// has 4+ characters and a letter or digit. Shorter values, and lines such as "{", "}," or "====", would mangle
// ordinary text wherever it holds them.

// What redaction matches, by name: each secret whole and, as output often comes line by line, each line of a
// multi-line one (NAME:1, NAME:2…) without its indentation or CR, by the rule above.
// sets: several may hold the same name (a chat's value, rotated since, and the store's): every value counts. A set of
// pairs may hold one name many times (a broken secrets.json's strings, hostd/settings/secrets.ts).
// ponytail: a 4-character line that is also an ordinary word ("true") is hidden there too; raise the floor if it bites.
type SecretSet = Record<string, string> | readonly (readonly [string, string])[]
const pairsOf = (s: SecretSet): readonly (readonly [string, string])[] => (Array.isArray(s) ? s : Object.entries(s))
export function secretLines(...sets: SecretSet[]): [string, string][] {
  return sets.flatMap((secrets) =>
    pairsOf(secrets).flatMap(([n, x]): [string, string][] => [
      ...(x.length >= 8 ? [[n, x] as [string, string]] : []),
      ...(x.includes('\n')
        ? x
            .split('\n')
            .map((l, i): [string, string] => [`${n}:${i + 1}`, l.trim()])
            .filter(([, l]) => l.length >= 4 && /[\p{L}\p{N}]/u.test(l))
        : []),
    ]),
  )
}

const PLACEHOLDER = /\$\{secret:([A-Z_][A-Z0-9_]*)(?::\d+)?\}/g

// v's smallest period (KMP's failure function).
function period(v: string) {
  const f = new Int32Array(v.length + 1).fill(-1, 0, 1)
  for (let i = 0; i < v.length; i++) {
    let k = f[i]!
    while (k >= 0 && v[k] !== v[i]) k = f[k]!
    f[i + 1] = k + 1
  }
  return v.length - f[v.length]!
}

// Every occurrence of every secret line in t, [start, end, name], by start (the longer first); a repeat overlapping
// itself is one.
function hitsOf(t: string, lines: [string, string][]) {
  const hits: [number, number, string][] = []
  for (const [n, v] of lines) {
    let last: [number, number, string] | undefined,
      p = 0,
      tail = ''
    for (let i = t.indexOf(v); i >= 0;) {
      if (last && i < last[1]) last[1] = i + v.length // a repeat overlapping itself ("aaaa…")
      else hits.push((last = [i, i + v.length, n]))
      // The next occurrence starts a period of v later at the earliest, and there only the period's new characters
      // need comparing: a self-overlapping secret stays linear.
      if (!p) ((p = period(v)), (tail = v.slice(v.length - p)))
      i = t.startsWith(tail, i + v.length) ? i + p : t.indexOf(v, i + p + 1)
    }
  }
  return hits.sort((a, b) => a[0] - b[0] || b[1] - a[1])
}

// The runs of text redaction replaces, in order: [start, end, hits], a hit ([start, name]) only one reaching past the
// run so far; adjacent hits join a run too. skip: hits left out.
function runs(t: string, lines: [string, string][], skip = (_s: number, _e: number, _n: string) => false) {
  const out: [number, number, [number, string][]][] = []
  for (const [s, e, n] of hitsOf(t, lines)) {
    if (skip(s, e, n)) continue
    const r = out.at(-1)
    if (!r || s > r[1]) out.push([s, e, [[s, n]]])
    else if (e > r[1]) ((r[1] = e), r[2].push([s, n]))
  }
  return out
}

// text[from, to) redacted by rs (runs over all of text), each secret's placeholder where its hit starts in it: one
// starting before from went out already.
function emit(text: string, rs: ReturnType<typeof runs>, from: number, to: number) {
  let out = '',
    at = from
  for (const [s, e, hs] of rs) {
    if (e <= at || s >= to) continue
    out +=
      text.slice(at, Math.max(s, at)) + hs.flatMap(([h, n]) => (h >= from && h < to ? [secretRef(n)] : [])).join('')
    at = Math.min(e, to)
  }
  return out + text.slice(at, to)
}

// A hit lying wholly inside a placeholder of a known secret's name (asked in start order).
function inPlaceholder(t: string, lines: [string, string][]) {
  const names = new Set(lines.map(([n]) => n.replace(/:\d+$/, '')))
  const ps = Array.from(t.matchAll(PLACEHOLDER))
    .filter((m) => names.has(m[1]!))
    .map((m): [number, number] => [m.index, m.index + m[0].length])
  let k = 0
  return (s: number, e: number) => {
    while (k < ps.length && ps[k]![1] <= s) k++
    return k < ps.length && ps[k]![0] <= s && e <= ps[k]![1]
  }
}

const text = (s: string, lines: [string, string][], stored = false) => {
  const rs = runs(s, lines, stored && s.includes('${secret:') ? inPlaceholder(s, lines) : undefined)
  return rs.length ? emit(s, rs, 0, s.length) : s
}

// Every string in v, however deeply nested, redacted: text entering hostd's storage or leaving it for the first time.
// Matched on the raw text, nothing exempt: placeholder-shaped text holding a secret is no placeholder of hostd's.
// Object keys are not, but for an agent's tool or approval input (redactWith).
export function redact<T>(v: T, ...sets: SecretSet[]): T {
  return redactWith(v, secretLines(...sets), false)
}

// Text hostd stored redacted, redacted again on its way out with today's secrets (session.events, workspace.export):
// a value stored raw before it became a secret is hidden too. Its placeholders of known secrets are hostd's own,
// written by redact, so a hit lying wholly inside one is left: matching into it would only mangle it.
// ponytail: text stored before a value became a secret, shaped as a known secret's placeholder around that value,
// keeps it; delete this pass (and the exemption) if that case matters more than later-added secrets.
export function redactStored<T>(v: T, ...sets: SecretSet[]): T {
  return redactWith(v, secretLines(...sets), true)
}

// An agent's tool or approval input (an event's input, wherever the event sits) is arbitrary JSON, its keys too:
// those are redacted as well, matched as values are (a multi-line secret's lines too). The event's own keys, and
// every other object's, never: they are the protocol's. Of two keys made equal, the first is kept.
// One traversal: inInput, below an event's input, where keys are redacted too (each once, however the input nests).
export function redactWith<T>(v: T, lines: [string, string][], stored: boolean): T {
  if (!lines.length) return v
  const walk = (x: unknown, inInput: boolean): unknown => {
    if (typeof x === 'string') return text(x, lines, stored)
    if (Array.isArray(x)) return x.map((y) => walk(y, inInput))
    if (typeof x !== 'object' || x === null) return x
    const event = !inInput && 'input' in x && 'type' in x && (x.type === 'tool_call' || x.type === 'approval_request')
    const m = new Map<string, unknown>()
    for (const [k, y] of Object.entries(x)) {
      const r = inInput ? text(k, lines, stored) : k
      if (!m.has(r)) m.set(r, walk(y, inInput || (event && k === 'input')))
    }
    return Object.fromEntries(m)
  }
  return walk(v, false) as T
}

// Redacts a stream into out piece by piece, in bounded memory. The longest secret's length less one stays back, raw,
// so a secret it begins is matched once complete, and as much before what went out is kept to match against, so a
// secret running across that point is matched whole (its placeholder went out with its start). Goes out at a
// newline (whole lines), once min characters wait, and at the end. A multi-line secret's first lines may go out
// before it is complete: it then counts line by line, as it went out. lines: read again each time, so a secret set
// mid-stream counts.
export function redactStream(lines: () => [string, string][], out: (s: string) => void, min = 4096) {
  let raw = '',
    from = 0,
    seen = 0,
    base = 0 // raw[0, from) is out already, raw[0, seen) was there when it went
  const partial = new Set<string>() // hits (at base + start, name) whose start went out before they were complete
  const skip = (s: number, e: number, n: string) =>
    s < from && (partial.has(`${base + s} ${n}`) || (e > seen && !!partial.add(`${base + s} ${n}`)))
  return (d: string, end = false) => {
    raw += d
    const ls = lines(),
      hold = Math.max(0, ...ls.map(([, v]) => v.length - 1)),
      nl = raw.lastIndexOf('\n') + 1
    let to = end ? raw.length : nl > from ? nl : raw.length - from >= min + hold ? raw.length - hold : from
    if (inPair(raw, to)) to--
    if (to <= from) return
    out(emit(raw, runs(raw, ls, skip), from, to))
    const keep = Math.max(0, to - hold)
    seen = raw.length - keep
    raw = raw.slice(keep)
    from = to - keep
    base += keep
    for (const x of partial) if (+x.split(' ')[0]! < base) partial.delete(x)
  }
}

// Shortening text that may hold a secret. A secret cut in half no longer matches and would be shown, so either the
// whole text is redacted and the redacted string cut (capRedacted), or raw text is cut only where no secret runs
// (safeAt) and redacted afterwards. Never a raw offset applied to redacted text: a replacement changes the length
// before it. Neither cuts a surrogate pair.
const inPair = (s: string, p: number) =>
  p > 0 && p < s.length && /[\uD800-\uDBFF]/.test(s[p - 1]!) && /[\uDC00-\uDFFF]/.test(s[p]!)

// The whole text redacted, then its head or tail kept, cap characters, with mark where it was cut.
export function capRedacted(
  text: string,
  redact: (s: string) => string,
  cap: number,
  from: 'head' | 'tail',
  mark = '…',
): string {
  const r = redact(text)
  if (r.length <= cap) return r
  const at = from === 'head' ? cap - +inPair(r, cap) : r.length - cap + +inPair(r, r.length - cap)
  return from === 'head' ? r.slice(0, at) + mark : mark + r.slice(at)
}

// An error's text for a client: redacted, its first 2000 characters.
export const errorHead = (e: unknown, redact: (s: string) => string) =>
  capRedacted(String((e as Error)?.message ?? e), redact, 2000, 'head', '').trim()

// The head of text, redacted and cut to cap characters, without redacting all of a long one:
// it goes through redactStream a piece at a time until more than cap has come out, so what is kept is exactly the
// head of the redacted text, however much a secret shrinks or grows in it.
const PIECE = 64 << 10
export function capHead(text: string, lines: [string, string][], cap: number): string {
  let out = ''
  const push = redactStream(
    () => lines,
    (s) => (out += s),
  )
  for (let i = 0; out.length <= cap && i < text.length; i += PIECE)
    push(text.slice(i, i + PIECE), i + PIECE >= text.length)
  return capRedacted(out, (x) => x, cap, 'head')
}

// Offset p in raw text moved off any secret it falls inside: to the start (back) or end (forward) of the overlapping
// occurrences around it. Between two adjacent whole occurrences it stays: text cut there holds each one whole, and so
// a text of nothing but secrets still keeps some. lines: what redaction matches (settings.secretLines).
export function safeAt(raw: string, lines: [string, string][], p: number, dir: 'back' | 'forward'): number {
  const blocks: [number, number][] = []
  for (const [s, e] of hitsOf(raw, lines)) {
    const b = blocks.at(-1)
    if (b && s < b[1]) b[1] = Math.max(b[1], e)
    else blocks.push([s, e])
  }
  const b = blocks.find(([s, e]) => s < p && p < e)
  if (b) p = dir === 'back' ? b[0] : b[1]
  return inPair(raw, p) ? p + (dir === 'back' ? -1 : 1) : p
}

// raw up to the start of a secret it may end in the middle of, a multi-line one's first lines too: for text still being
// written, redacted afterwards. A whole secret at its end stays whole.
export function settledText(raw: string, lines: [string, string][]): string {
  let at = raw.length
  for (const [, v] of lines)
    for (let n = Math.min(v.length - 1, raw.length); n > raw.length - at; n--)
      if (raw.endsWith(v.slice(0, n))) at = raw.length - n
  return raw.slice(0, safeAt(raw, lines, at, 'forward'))
}

// A question's answers as stored: a secret question's typed answer hidden.
export const maskAnswers = (qs: Question[], answers: string[][]) =>
  answers.map((a, i) => (qs[i]?.secret ? a.map(() => '•••') : a))
