// A part of the chat quoted in a message is a markdown quote: its lines start with "> ". The app and the TUI add
// one from a transcript selection and show a run of quoted lines in a sent message as one chip; the agent reads
// plain markdown. A long paste goes the same way as a fenced block: a chip in the composer and in the transcript.

export const quote = (s: string) =>
  s
    .trim()
    .split('\n')
    .map((l) => (l.trim() ? `> ${l.trimEnd()}` : '>'))
    .join('\n')

// The text with block on lines of its own in place of [from, to); the spaces around it go.
function onLines(text: string, block: string, from: number, to: number) {
  const before = text.slice(0, from).replace(/[ \t]+$/, ''),
    after = text.slice(to).replace(/^[ \t]+/, '')
  return `${before}${before && !before.endsWith('\n') ? '\n' : ''}${block}\n${after.startsWith('\n') ? '' : '\n'}${after}`
}

// A comment on an artifact (artifacts.html, step 4) quotes its path, then the text selected in it (none: the file).
export const artQuote = (path: string, sel?: string) => (sel?.trim() ? `${path}: ${sel.trim()}` : path)

// A reply's quote goes first, a blank line, then the text.
export const withReply = (reply: string | undefined, text: string) =>
  reply?.trim() ? `${quote(reply)}\n\n${text}` : text

// The text cut into plain parts and quotes: a run of lines that start with ">" is one quote, its markers gone.
// The blank line after a quote stays out of the next part.
export function quoteSegs(text: string): MsgSeg[] {
  const out: MsgSeg[] = [],
    plain: string[] = [],
    q: string[] = []
  const flush = () => {
    if (q.length) out.push({ kind: 'quote', text: q.splice(0).join('\n') })
  }
  for (const l of text.split('\n')) {
    if (/^>( |$)/.test(l)) {
      if (plain.length) out.push(plain.splice(0).join('\n'))
      q.push(l.replace(/^> ?/, ''))
    } else {
      if (q.length) {
        flush()
        if (!l) continue
      }
      plain.push(l)
    }
  }
  flush()
  if (plain.length) out.push(plain.join('\n'))
  return out.filter((s) => s !== '')
}

// A paste over 10 lines or 1000 characters stands in the composer as its tag, as in Claude Code, and goes as a fenced
// block: its fence longer than any run of backticks in it. The transcript shows such a block as a chip again.
const PASTE_LINES = 10,
  PASTE_CHARS = 1000
const lineCount = (s: string) => s.split('\n').length
export const bigPaste = (s: string) => lineCount(s) > PASTE_LINES || s.length > PASTE_CHARS
// A paste is the copied Finder files (names): its text is their names, a line each, or its files are some of them.
export function finderMatches(text: string, files: { name: string }[], names: string[]) {
  return (
    names.length > 0
    && (names.join('\r') === text.replace(/\r\n|\n/g, '\r')
      || (files.length > 0 && files.every((file) => names.includes(file.name))))
  )
}
const fenced = (s: string) => {
  const f = '`'.repeat(Math.max(3, ...[...s.matchAll(/`+/g)].map((m) => m[0].length + 1)))
  return `${f}\n${s}\n${f}`
}

// A chip in the composer stands in its text as its tag, as an attachment does (tags.ts), numbered per kind. A quote
// goes out as a markdown quote, a paste as a fenced block. A new kind is a case in each switch below and a stem.
export type ChipBody = { kind: 'quote'; text: string } | { kind: 'paste'; text: string }
export type Chip = ChipBody & { n: number }
type Kind = ChipBody['kind']
// what each tag of its kind starts with: a free number is one no tag in the text has
const STEM: Record<Kind, (n: number) => string> = {
  quote: (n) => `[Quote #${n}]`,
  paste: (n) => `[Pasted text #${n} `,
}
export function chipTag(c: Chip) {
  switch (c.kind) {
    case 'quote':
      return STEM.quote(c.n)
    case 'paste':
      return `${STEM.paste(c.n)}+${lineCount(c.text)} lines]`
  }
}
function chipOut(c: Chip) {
  switch (c.kind) {
    case 'quote':
      return quote(c.text)
    case 'paste':
      return fenced(c.text)
  }
}
// The next number of kind after those in chips that no tag in text has.
export function nextChip(kind: Kind, chips: Chip[], text: string) {
  let n = Math.max(0, ...chips.filter((c) => c.kind === kind).map((c) => c.n)) + 1
  while (text.includes(STEM[kind](n))) n++
  return n
}
// Pastes go after quotes: a paste's own text may hold anything, a quote tag too.
const ORDER: Kind[] = ['quote', 'paste']
// The text to send: each live tag replaced by its chip's text on lines of its own.
export function expandChips(text: string, chips: Chip[]) {
  for (const k of ORDER)
    for (const c of chips) {
      if (c.kind !== k) continue
      const tag = chipTag(c),
        at = text.indexOf(tag)
      if (at >= 0) text = onLines(text, chipOut(c), at, at + tag.length)
    }
  return text
}

// A chat's chips waiting in its composer and its reply (the TUI's), and the text they make of a draft.
export type Quotes = { chips: Chip[]; reply?: string }
export const quotesOut = (q: Quotes | undefined, text: string) =>
  q ? withReply(q.reply, expandChips(text, q.chips)) : text

// A sent message's text cut into plain parts, quotes and pastes: a fenced block a paste would be is a paste (its
// fences and the blank line after it gone), the rest read for quotes.
export type MsgSeg = string | ChipBody
export function msgSegs(text: string): MsgSeg[] {
  const out: MsgSeg[] = [],
    ls = text.split('\n')
  let plain = 0 // the first line not yet out
  const flush = (to: number) => to > plain && out.push(...quoteSegs(ls.slice(plain, to).join('\n')))
  for (let i = 0; i < ls.length; i++) {
    const open = /^(`{3,})[^`]*$/.exec(ls[i]!)?.[1]
    if (!open) continue
    const end = ls.findIndex((l, j) => j > i && new RegExp(`^\`{${open.length},}\\s*$`).test(l))
    if (end < 0) break // unclosed: plain text
    const body = ls.slice(i + 1, end).join('\n')
    if (bigPaste(body)) {
      flush(i)
      out.push({ kind: 'paste', text: body })
      plain = end + 1 + (ls[end + 1] === '' ? 1 : 0)
    }
    i = end
  }
  flush(ls.length)
  return out.filter((s) => s !== '')
}
