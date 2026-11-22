import {
  RGBA,
  StyledText,
  TextRenderable,
  TextTableRenderable,
  type MarkdownOptions,
  type TextChunk,
} from '@opentui/core'
import { Lexer, type Tokens } from 'marked'

import { ticketSpans } from '../client/ticket-links.ts'

// MarkdownRenderable's own table rules every row and has no cell padding; ```diff has no grammar. Both are drawn
// here as one text block: a table Claude Code style (padded cells, a rule under the bold header only), a diff
// fence with +/- lines coloured.
export interface MdColors {
  text: string
  dim: string
  ok: string
  err: string
  diffAdd: string
  diffDel: string
}

const chunk = (text: string, fg: string, bg?: string): TextChunk => ({
  __isChunk: true,
  text,
  fg: RGBA.fromHex(fg),
  ...(bg && { bg: RGBA.fromHex(bg) }),
})
const width = (cs: TextChunk[]) => Bun.stringWidth(cs.map((c) => c.text).join(''))

const lines = (ls: TextChunk[][], c: MdColors) => ls.flatMap((l, i) => (i ? [chunk('\n', c.text), ...l] : l))

export function tableText(cells: TextChunk[][][], align: (string | null)[], c: MdColors): TextChunk[] {
  const w = cells[0]!.map((_, j) => Math.max(...cells.map((r) => width(r[j] ?? []))))
  const rule = (l: string, m: string, r: string) => [chunk(`${l}${w.map((n) => '─'.repeat(n + 2)).join(m)}${r}`, c.dim)]
  const row = (r: TextChunk[][]) =>
    r
      .flatMap((cs, j) => {
        const gap = w[j]! - width(cs),
          left = align[j] === 'right' ? gap : align[j] === 'center' ? gap >> 1 : 0
        return [
          chunk(j ? ' │ ' : '│ ', c.dim),
          chunk(' '.repeat(left), c.text),
          ...cs,
          chunk(' '.repeat(gap - left), c.text),
        ]
      })
      .concat(chunk(' │', c.dim))
  return lines(
    [rule('┌', '┬', '┐'), row(cells[0]!), rule('├', '┼', '┤'), ...cells.slice(1).map(row), rule('└', '┴', '┘')],
    c,
  )
}

export function diffText(code: string, c: MdColors): TextChunk[] {
  return lines(
    code
      .split('\n')
      .map((l) => [
        l.startsWith('+') && !l.startsWith('+++')
          ? chunk(l, c.ok, c.diffAdd)
          : l.startsWith('-') && !l.startsWith('---')
            ? chunk(l, c.err, c.diffDel)
            : l.startsWith('@@')
              ? chunk(l, c.dim)
              : chunk(l, c.text),
      ]),
    c,
  )
}

// The markdown renderNode: tables and diff/patch fences drawn here, the rest left to MarkdownRenderable. One
// stable function: setting a new renderNode makes MarkdownRenderable re-parse everything. In 0.6.3's coalesced
// mode a custom block gets no inter-block margin, and an unchanged block is reused without asking again, so each
// keeps a blank row after itself; endsCustom lets the caller take back the one after the last block.
export function mdNode(c: MdColors): MarkdownOptions['renderNode'] {
  const node: NonNullable<MarkdownOptions['renderNode']> & { codeBlockOnly?: boolean } = (token, ctx) => {
    if (token.type !== 'table' && !(token.type === 'code' && DIFF_LANG.test((token as Tokens.Code).lang ?? '')))
      return undefined
    const def = ctx.defaultRender()
    if (!def) return undefined
    const content =
      token.type === 'code'
        ? diffText((token as Tokens.Code).text, c)
        : def instanceof TextTableRenderable
          ? tableText(
              def.content.map((r) => r.map((cs) => cs ?? [])),
              (token as Tokens.Table).align,
              c,
            )
          : null
    if (!content) return def
    // ponytail: a table wider than the pane is clipped (wrapMode none), not refitted like TextTable does.
    return new TextRenderable(def.ctx, {
      content: new StyledText(content),
      wrapMode: token.type === 'table' ? 'none' : 'char',
      fg: c.text,
      flexShrink: 0,
      marginBottom: 1,
    })
  }
  // @opentui/core 0.6.3: a codeBlockOnly renderNode keeps ordinary blocks coalesced yet still gets tables and code
  // (any other renderNode renders each token alone with its trailing blank lines). md.test.tsx renders through it.
  node.codeBlockOnly = true
  return node
}

// The agent's markdown with its ticket keys that link (ticket-links.ts) as [KEY](KEY): OpenTUI draws a link's label
// alone when it is its URL, and a click hands the key to openLink (use-links.ts), which opens its popup. #KEY keeps
// its # outside the link. A URL alone in inline code becomes [URL](URL): OpenTUI links no code span, and a code label
// gets "(URL)" after it.
const CODE_URL = /^(`+) ?(https?:\/\/[^\s`]+) ?\1$/
export const ticketMd = (text: string) =>
  ticketSpans(text)
    .map((x) =>
      typeof x === 'string'
        ? x.replace(CODE_URL, '[$2]($2)')
        : `${x.raw.startsWith('#') ? '#' : ''}[${x.ref.key}](${x.ref.key})`,
    )
    .join('')

const DIFF_LANG = /^(diff|patch)\b/
// Whether the text's last block is one mdNode draws: a diff/patch fence, or a table with rows (a header and
// delimiter alone stay text in MarkdownRenderable 0.6.3).
export function endsCustom(text: string) {
  const t = Lexer.lex(text)
    .filter((t) => t.type !== 'space')
    .at(-1)
  return (
    (t?.type === 'table' && (t as Tokens.Table).rows.length > 0)
    || (t?.type === 'code' && DIFF_LANG.test((t as Tokens.Code).lang ?? ''))
  )
}
