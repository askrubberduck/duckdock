// A part of the chat quoted in a message is a markdown quote: its lines start with "> ". The app and the TUI add
// one from a transcript selection and show a run of quoted lines in a sent message as one chip; the agent reads
// plain markdown.

export const quote = (s: string) =>
  s
    .trim()
    .split('\n')
    .map((l) => (l.trim() ? `> ${l.trimEnd()}` : '>'))
    .join('\n')

// The text with the quote of s on lines of its own in place of [from, to); the spaces around it go.
function insertQuote(text: string, s: string, from: number, to: number) {
  const before = text.slice(0, from).replace(/[ \t]+$/, ''),
    after = text.slice(to).replace(/^[ \t]+/, '')
  return `${before}${before && !before.endsWith('\n') ? '\n' : ''}${quote(s)}\n${after.startsWith('\n') ? '' : '\n'}${after}`
}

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
    if (at >= 0) text = insertQuote(text, q.text, at, at + quoteTag(q.n).length)
  }
  return text
}
// A chat's quotes waiting in its composer, and the text they make of a draft.
export type Quotes = { added: { n: number; text: string }[]; reply?: string }
export const quotesOut = (q: Quotes | undefined, text: string) =>
  q ? withReply(q.reply, expandQuotes(text, q.added)) : text
