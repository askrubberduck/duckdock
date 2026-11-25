// Shell-like words (zod- and node-free: the app, the TUI and hostd read them). Whitespace splits outside quotes; a
// backslash escapes the next character (not inside ''). null: an unclosed quote.
export function words(s: string): string[] | null {
  const c = scan(s, false)
  return c && (c.parts[0] ?? [])
}

// A command line as its commands: split at ; && || | & and newlines; a # comment runs to its line's end. unsafe: what a list of plain words cannot stand
// for: $ expansion, `…`, ( ) { }, a redirection other than 2>&1 or >/dev/null. A rule allows no unsafe line
// (rules.ts); its words are still read, so a deny still sees them.
export const commands = (s: string) => scan(s, true)

function scan(s: string, ops: boolean): { parts: string[][]; unsafe: boolean } | null {
  const parts: string[][] = [[]]
  let w: string | null = null,
    q = '',
    unsafe = false
  const end = () => void (w !== null && (parts.at(-1)!.push(w), (w = null)))
  const cut = () => (end(), parts.at(-1)!.length && parts.push([]))
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!
    if (q) {
      if (c === q) q = ''
      else if (c === '\\' && q === '"' && i + 1 < s.length) w = (w ?? '') + s[++i]
      else ((unsafe ||= ops && q === '"' && (c === '$' || c === '`')), (w = (w ?? '') + c))
    } else if (/\s/.test(c)) {
      if (ops && c === '\n') cut()
      else end()
    } else if (c === "'" || c === '"') ((q = c), (w ??= ''))
    else if (ops && c === '#' && w === null && (i === 0 || ' \t\n;&|'.includes(s[i - 1]!)))
      while (i + 1 < s.length && s[i + 1] !== '\n') i++ // a comment, as sh's: # after a blank or an operator
    else if (c === '\\' && s[i + 1] === '\n') i++ // a line continued: nothing
    else if (c === '\\' && i + 1 < s.length) w = (w ?? '') + s[++i]
    else if (ops && (c === ';' || c === '|' || c === '&')) (cut(), s[i + 1] === c && i++)
    else if (ops && (c === '>' || c === '<')) {
      // 2>&1, >/dev/null: no file written; the fd's digit goes with them
      const m =
        c === '>' && (w === null || /^\d$/.test(w)) ? /^>(?:&\d|\s*\/dev\/null(?![^\s;&|]))/.exec(s.slice(i)) : null
      if (m) ((w = null), (i += m[0].length - 1))
      else ((unsafe = true), end())
    } else ((unsafe ||= ops && '$`(){}'.includes(c)), (w = (w ?? '') + c))
  }
  if (q) return null
  end()
  return { parts: parts.filter((p) => p.length), unsafe }
}
