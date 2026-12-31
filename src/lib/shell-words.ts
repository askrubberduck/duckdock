// Shell-like words (zod- and node-free: the app, the TUI and hostd read them). Whitespace splits outside quotes; a
// backslash escapes the next character (not inside ''). null: an unclosed quote.
export function words(s: string): string[] | null {
  const c = scan(s, false)
  return c && (c.parts[0] ?? [])
}

// A word as sh reads it back: bare when it is plain, else in single quotes.
export const quoted = (w: string) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replaceAll("'", `'\\''`)}'`)
// One sh word: in '', with each ' as '\''.
export const quote = (a: string) => `'${a.replaceAll("'", `'\\''`)}'`

export const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish'])
// A command as a chat shows it: a shell's -c line (/bin/zsh -lc '…', codex's every command) as the line it runs.
export function shownCommand(cmd: string): string {
  const ws = words(cmd)
  return ws?.length === 3 && SHELLS.has(ws[0]!.slice(ws[0]!.lastIndexOf('/') + 1)) && /^-[a-z]*c[a-z]*$/.test(ws[1]!)
    ? ws[2]!
    : cmd
}

// A command line as its commands: split at ; && || | & ( ) ` and newlines; a # comment runs to its line's end. unsafe:
// what a list of plain words cannot stand for: $ expansion, `…`, ( ) { }, a redirection other than 2>&1 or >/dev/null.
// A rule allows no unsafe line (lib/rules.ts); its words are still read, so a deny still sees them. A ` or the ( of <( ) stays as a word
// of its own at the end of the command that it cuts, as the $ of $( does: the command is not whole.
export const commands = (s: string) => scan(s, true)

function scan(s: string, ops: boolean): { parts: string[][]; unsafe: boolean } | null {
  const parts: string[][] = [[]]
  let w: string | null = null,
    q = '',
    unsafe = false,
    doc = '', // the end word of a heredoc whose text the shell leaves as it is: its body begins at the next line
    text = 0, // where that body ends: a ( or ` before it runs nothing
    list = false, // in NAME=( ), whose words run nothing
    gap = true // a token starts here, as in sh: at the start, after a blank or an operator (a # then comments)
  const end = () => void (w !== null && (parts.at(-1)!.push(w), (w = null)))
  const cut = () => (end(), parts.at(-1)!.length && parts.push([]))
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!,
      at: boolean = gap
    gap = false
    if (q) {
      if (c === q) q = ''
      // in "…" a backslash escapes only $ ` " \ and a newline (that one goes with it), as in sh; else it stays
      else if (c === '\\' && q === '"' && i + 1 < s.length && '$`"\\\n'.includes(s[i + 1]!))
        w = (w ?? '') + (s[++i] === '\n' ? '' : s[i])
      else ((unsafe ||= ops && q === '"' && (c === '$' || c === '`')), (w = (w ?? '') + c))
    } else if (/\s/.test(c)) {
      gap = ' \t\n'.includes(c) // sh's blanks; another space (\v) ends our word, not sh's
      if (ops && c === '\n') {
        cut()
        if (doc) {
          const n = s.slice(i).search(new RegExp(`\\n\\t*${doc}(\\n|$)`))
          text = n < 0 ? 0 : i + n
          doc = ''
        }
      } else end()
    } else if (c === "'" || c === '"') ((q = c), (w ??= ''))
    else if (ops && c === '#' && at) while (i + 1 < s.length && s[i + 1] !== '\n') i++ // a comment, as sh's
    else if (c === '\\' && s[i + 1] === '\n') ((gap = at), i++) // a line continued: nothing
    else if (c === '\\' && i + 1 < s.length) w = (w ?? '') + s[++i]
    else if (ops && (c === ';' || c === '|' || c === '&')) ((gap = true), cut(), s[i + 1] === c && i++)
    else if (ops && '()`'.includes(c) && i >= text) {
      // no gap: after $(…) a # goes on with the word
      unsafe = true
      if (list ? c === ')' : c === '(' && /^\w+\+?=$/.test(w ?? '')) ((list = !list), (w = (w ?? '') + c))
      else {
        list = false
        end()
        if ((c === '`' || (c === '(' && /[<>]/.test(s[i - 1] ?? ''))) && parts.at(-1)!.length) w = c
        cut()
      }
    } else if (ops && (c === '>' || c === '<')) {
      if (s[i - 1] !== '<' && i >= text) doc = /^<<-?[ \t]*(['"\\])([\w-]+)/.exec(s.slice(i, i + 200))?.[2] ?? doc
      // 2>&1, >/dev/null: no file written; the fd's digit goes with them
      const m =
        c === '>' && (w === null || /^\d$/.test(w)) ? /^>(?:&\d|\s*\/dev\/null(?![^\s;&|]))/.exec(s.slice(i)) : null
      if (m) ((w = null), (i += m[0].length - 1))
      else ((unsafe = true), (gap = true), end())
    } else ((unsafe ||= ops && '$`(){}'.includes(c)), (w = (w ?? '') + c))
  }
  if (q) return null
  end()
  return { parts: parts.filter((p) => p.length), unsafe }
}
