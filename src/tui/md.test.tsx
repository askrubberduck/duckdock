import { expect, test } from 'bun:test'

import { CodeRenderable, SyntaxStyle, type BaseRenderable } from '@opentui/core'
import { useRenderer } from '@opentui/react'
import { testRender } from '@opentui/react/test-utils'
import { act, useMemo, useState } from 'react'

import { until } from '../test-hostd.ts'
import { mdNode, ticketMd } from './md.ts'
import { C } from './views.tsx'

// Through MarkdownRenderable itself, as views.tsx's Md uses it: a routing change in OpenTUI (which
// blocks reach renderBlock, block reuse, spacing) shows here.
// tree-sitter styles each text block after its render: a render starts it, the next render shows it. Done once two
// renders in a row start none.
const highlighting = (r: BaseRenderable): boolean =>
  (r instanceof CodeRenderable && r.isHighlighting) || r.getChildren().some(highlighting)
const highlighted = async (s: Awaited<ReturnType<typeof testRender>>) => {
  for (let i = 0; i < 2; i++) if ((await s.renderOnce(), highlighting(s.renderer.root))) return false
  return true
}

async function frame(steps: string[], h = 18) {
  const node = mdNode(C)
  let set: (s: string) => void = () => {}
  const M = () => {
    const r = useRenderer()
    const st = useMemo(() => SyntaxStyle.fromStyles({ default: { fg: C.text } }, r.nativeScene), [r])
    const [md, setMd] = useState(steps[0]!)
    set = setMd
    return (
      <box flexDirection="column">
        <markdown
          content={md}
          syntaxStyle={st}
          renderBlock={node}
        />
        <text>NEXT</text>
      </box>
    )
  }
  const s = await testRender(<M />, { width: 30, height: h })
  for (const step of steps) {
    await act(async () => set(step))
    await act(async () => void (await until(() => highlighted(s), 5000, 'the highlight')))
  }
  const f = s
    .captureCharFrame()
    .split('\n')
    .map((l) => l.trimEnd())
  s.renderer.destroy()
  return f
}

const FULL = '## Head\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```diff\n+x\n-y\n```\n\nafter'
const WANT = [
  'Head',
  '',
  '┌───┬───┐',
  '│ a │ b │',
  '├───┼───┤',
  '│ 1 │ 2 │',
  '└───┴───┘',
  '',
  '+x',
  '-y',
  '',
  'after',
  'NEXT',
]

test('MarkdownRenderable routes tables and diff fences to the node, one blank row between blocks', async () => {
  expect((await frame([FULL])).slice(0, 13)).toEqual(WANT)
})

test('a URL alone in inline code becomes a link; other code and a fenced block stay as written', () => {
  expect(ticketMd('see `https://e.com/x`, `npm i`\n\n```\n`https://e.com/y`\n```')).toBe(
    'see [https://e.com/x](https://e.com/x), `npm i`\n\n```\n`https://e.com/y`\n```',
  )
})
