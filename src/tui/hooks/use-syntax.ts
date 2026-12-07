import { SyntaxStyle } from '@opentui/core'
import { type useRenderer } from '@opentui/react'
import pierreDark from '@pierre/theme/themes/pierre-dark.json'
import { useMemo } from 'react'

import { C } from '../views.tsx'

// Code colors: the desktop's Shiki theme (pierre-dark), the first tokenColors rule naming the scope.
const shiki = (scope: string) => {
  const fg = pierreDark.tokenColors.find((r) => ([] as string[]).concat(r.scope ?? []).includes(scope))?.settings
    .foreground
  if (!fg) throw new Error(`pierre-dark: no color for ${scope}`)
  return fg
}
const CODE = {
  keyword: shiki('keyword'),
  string: shiki('string'),
  comment: shiki('comment'),
  number: shiki('constant.numeric'),
  constant: shiki('constant'),
  function: shiki('entity.name.function'),
  type: shiki('entity.name.type'),
  operator: shiki('keyword.operator'),
}

// Diff highlighting: OpenTUI's bundled tree-sitter grammars (js/ts/tsx/markdown/zig); other files get +/- colors and plain C.text.
export function useSyntax(r: ReturnType<typeof useRenderer>) {
  return useMemo(
    () =>
      SyntaxStyle.fromStyles(
        {
          default: { fg: C.text },
          keyword: { fg: CODE.keyword },
          string: { fg: CODE.string },
          comment: { fg: CODE.comment, italic: true },
          number: { fg: CODE.number },
          boolean: { fg: CODE.number },
          constant: { fg: CODE.constant },
          function: { fg: CODE.function },
          type: { fg: CODE.type },
          operator: { fg: CODE.operator },
          // Markdown: a scope falls back only to its first segment ("markup"), so the dotted ones are spelled out.
          ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`markup.heading.${n}`, { fg: C.bright, bold: true }])),
          'markup.heading': { bold: true }, // a table's header row
          'markup.strong': { bold: true },
          'markup.italic': { italic: true },
          'markup.raw': { fg: C.ok },
          'markup.raw.block': { fg: C.ok },
          'markup.link': { fg: C.link, underline: true },
          'markup.link.url': { fg: C.link, underline: true },
          'markup.link.label': { fg: C.link, underline: true }, // a ticket key (md.ts ticketMd), a [label](url)
          'markup.list': { fg: C.dim },
          'markup.quote': { fg: C.dim, italic: true },
        },
        r.nativeScene,
      ),
    [r],
  )
}
