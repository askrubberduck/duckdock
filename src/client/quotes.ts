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
export type QuoteSeg = string | { quote: string }
export function quoteSegs(text: string): QuoteSeg[] {
  const out: QuoteSeg[] = [],
    plain: string[] = [],
    q: string[] = []
  const flush = () => {
    if (q.length) out.push({ quote: q.splice(0).join('\n') })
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

// A quote added in the composer stands in its text as its tag, as an attachment does (tags.ts), numbered on its own.
export const quoteTag = (n: number) => `[Quote #${n}]`
export const freeQuote = (n: number, text: string) => {
  while (text.includes(quoteTag(n))) n++
  return n
}
// The text to send: each live tag replaced by its quote on lines of its own.
export function expandQuotes(text: string, quotes: { n: number; text: string }[]) {
  for (const q of quotes) {
    const at = text.indexOf(quoteTag(q.n))
    if (at >= 0) text = onLines(text, quote(q.text), at, at + quoteTag(q.n).length)
  }
  return text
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
export type Pasted = { n: number; text: string }
export const pasteTag = (p: Pasted) => `[Pasted text #${p.n} +${lineCount(p.text)} lines]`
export const freePaste = (n: number, text: string) => {
  while (text.includes(`[Pasted text #${n} `)) n++
  return n
}
const fenced = (s: string) => {
  const f = '`'.repeat(Math.max(3, ...[...s.matchAll(/`+/g)].map((m) => m[0].length + 1)))
  return `${f}\n${s}\n${f}`
}
// Pastes go after quotes: a paste's own text may hold anything, a quote tag too.
function expandPastes(text: string, pastes: Pasted[]) {
  for (const p of pastes) {
    const at = text.indexOf(pasteTag(p))
    if (at >= 0) text = onLines(text, fenced(p.text), at, at + pasteTag(p).length)
  }
  return text
}

// A chat's quotes and pastes waiting in its composer, and the text they make of a draft.
export type Quotes = { added: { n: number; text: string }[]; reply?: string; pasted?: Pasted[] }
export const quotesOut = (q: Quotes | undefined, text: string) =>
  q ? withReply(q.reply, expandPastes(expandQuotes(text, q.added), q.pasted ?? [])) : text

// A sent message's text cut into plain parts, quotes and pastes: a fenced block a paste would be is a paste (its
// fences and the blank line after it gone), the rest read for quotes.
export type MsgSeg = QuoteSeg | { paste: string }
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
      out.push({ paste: body })
      plain = end + 1 + (ls[end + 1] === '' ? 1 : 0)
    }
    i = end
  }
  flush(ls.length)
  return out.filter((s) => s !== '')
}
