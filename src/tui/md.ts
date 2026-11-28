import { RGBA, StyledText, TextRenderable, TextAttributes, type MarkdownOptions, type TextChunk } from '@opentui/core'
import { Lexer, type Token, type Tokens } from 'marked'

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

const chunk = (text: string, fg: string, bg?: string, bold = false): TextChunk => ({
  __isChunk: true,
  text,
  fg: RGBA.fromHex(fg),
  ...(bg && { bg: RGBA.fromHex(bg) }),
  ...(bold && { attributes: TextAttributes.BOLD }),
})
// A table's alignment from its delimiter row, the second line, without a list's indent or a quote's `>`.
const tableAlign = (raw: string) =>
  (raw.split('\n')[1] ?? '')
    .replace(/^[\s>]*\|?|\|\s*$/g, '')
    .split('|')
    .map((s) => ((s = s.trim()), s.endsWith(':') ? (s.startsWith(':') ? 'center' : 'right') : null))
// A cell's inline markdown as chunks: strong is bold, and a link keeps its target (ticketMd's [KEY](KEY) opens a
// popup on click). Other styles show as plain text.
const inline = (ts: Token[], fg: string, bold: boolean): TextChunk[] =>
  ts.flatMap((t) =>
    t.type === 'link'
      ? [{ ...chunk((t as Tokens.Link).text, fg, undefined, bold), link: { url: (t as Tokens.Link).href } }]
      : 'tokens' in t && t.tokens?.length
        ? inline(t.tokens, fg, bold || t.type === 'strong')
        : [chunk('text' in t ? String(t.text) : t.raw, fg, undefined, bold)],
  )
const DIFF_LANG = /^(diff|patch)\b/
const width = (cs: TextChunk[]) => Bun.stringWidth(cs.map((c) => c.text).join(''))

const lines = (ls: TextChunk[][], c: MdColors) => ls.flatMap((l, i) => (i ? [chunk('\n', c.text), ...l] : l))

export function tableText(cells: TextChunk[][][], align: (string | null)[], c: MdColors): TextChunk[] {
  // A ragged row pads to the widest row's column count.
  const n = Math.max(...cells.map((r) => r.length))
  cells = cells.map((r) => Array.from({ length: n }, (_, j) => r[j] ?? []))
  const w = cells[0]!.map((_, j) => Math.max(...cells.map((r) => width(r[j]!))))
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

// The markdown renderBlock: tables and diff/patch fences drawn here, the rest left to MarkdownRenderable. One
// stable function: setting a new renderBlock makes MarkdownRenderable re-parse everything.
export function mdNode(c: MdColors): MarkdownOptions['renderBlock'] {
  return (block, ctx) => {
    if (block.kind !== 'table' && !(block.kind === 'code' && DIFF_LANG.test(block.lang ?? ''))) return undefined
    const def = ctx.defaultRender()
    if (!def) return undefined
    if (block.kind === 'table' && !block.children.length) return undefined
    const content =
      block.kind === 'code'
        ? diffText(block.text, c)
        : tableText(
            block.children.map((r, i) => r.children.map((cell) => inline(Lexer.lexInline(cell.raw), c.text, !i))),
            tableAlign(block.raw),
            c,
          )
    // ponytail: a table wider than the pane is clipped (wrapMode none), not refitted like TextTable does.
    return new TextRenderable(def.ctx, {
      content: new StyledText(content),
      wrapMode: block.kind === 'table' ? 'none' : 'char',
      fg: c.text,
      flexShrink: 0,
    })
  }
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
