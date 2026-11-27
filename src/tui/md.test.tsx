import { expect, test } from 'bun:test'

import { CodeRenderable, SyntaxStyle, type BaseRenderable, type TextChunk } from '@opentui/core'
import { useRenderer } from '@opentui/react'
import { testRender } from '@opentui/react/test-utils'
import { act, useMemo, useState } from 'react'

import { state } from '../client/store.ts'
import { until } from '../test-hostd.ts'
import { diffText, endsCustom, mdNode, tableText, ticketMd } from './md.ts'
import { C } from './views.tsx'

const cell = (text: string) => [{ __isChunk: true, text } as TextChunk]
const plain = (cs: TextChunk[]) => cs.map((c) => c.text).join('')

test('a table is padded, one line per row, ruled under the header only', () => {
  const rows = [
    ['тип', 'n'],
    ['a', '1'],
    ['bb', '22'],
  ].map((r) => r.map(cell))
  expect(plain(tableText(rows, [null, 'right'], C)).split('\n')).toEqual([
    '┌─────┬────┐',
    '│ тип │  n │',
    '├─────┼────┤',
    '│ a   │  1 │',
    '│ bb  │ 22 │',
    '└─────┴────┘',
  ])
})

test('a diff fence colours + and - lines but not the file headers', () => {
  const cs = diffText('--- a\n+++ b\n@@ -1 +1 @@\n-old\n+new\n same', C)
  expect(cs.filter((c) => c.bg).map((c) => c.text)).toEqual(['-old', '+new'])
  expect(plain(cs)).toBe('--- a\n+++ b\n@@ -1 +1 @@\n-old\n+new\n same')
})

// Through MarkdownRenderable itself, as views.tsx's Md uses it: a routing change in OpenTUI (codeBlockOnly, which
// tokens reach renderNode, block reuse, spacing) shows here.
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
          renderNode={node}
          marginBottom={endsCustom(md) ? -1 : 0}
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

test('content arriving in steps keeps the blank row after a block that was last', async () => {
  const cut = (s: string) => FULL.slice(0, FULL.indexOf(s) + s.length)
  expect((await frame([cut('| 1 | 2 |'), cut('-y\n```'), FULL])).slice(0, 13)).toEqual(WANT)
})

test('a text ending in a table leaves no extra blank row', async () => {
  expect((await frame(['x\n\n| a |\n|---|\n| 1 |'])).slice(0, 8)).toEqual([
    'x',
    '',
    '┌───┐',
    '│ a │',
    '├───┤',
    '│ 1 │',
    '└───┘',
    'NEXT',
  ])
  expect([
    endsCustom('~~~diff\n+a\n~~~'),
    endsCustom('```diff\n+a\n```'),
    endsCustom('```ts\na\n```'),
    endsCustom('```diff\n+a\n```\n\n```ts\nb\n```'),
    endsCustom('text'),
    endsCustom('x\n\n| a | b |'),
  ]).toEqual([true, true, false, false, false, false])
})

test('a last line that only looks like a table keeps its row above what follows', async () => {
  for (const [md, last] of [
    ['x\n\n| a | b |', '| a | b |'],
    ['x\n\n| a | b |\n|---|---|', '|---|---|'],
    ['x\n\n| not a table', '| not a table'],
  ]) {
    const f = await frame([md!], 8)
    expect(f.slice(f.indexOf('NEXT') - 1, f.indexOf('NEXT') + 1)).toEqual([
      expect.stringContaining(last!.slice(-3)),
      'NEXT',
    ])
  }
})

test('a known ticket key becomes a link shown as the key alone; SHA-256 and a key in code do not', async () => {
  state.tickets.set('o', {
    tickets: [
      { key: 'DD-1', title: 't', url: 'https://t/DD-1', tracker: 'jira', state: '', category: 'todo', updatedAt: '' },
    ],
    fetchedAt: 1,
  })
  try {
    const md = ticketMd('see #DD-1, DD-9, SHA-256 `DD-1`\n\n```\nDD-1\n```')
    expect(md).toBe('see #[DD-1](DD-1), [DD-9](DD-9), SHA-256 `DD-1`\n\n```\nDD-1\n```')
    expect((await frame([md])).slice(0, 1)).toEqual(['see #DD-1, DD-9, SHA-256 DD-1'])
  } finally {
    state.tickets.clear()
  }
})

test('a URL alone in inline code becomes a link; other code and a fenced block stay as written', () => {
  expect(ticketMd('see `https://e.com/x`, `npm i`\n\n```\n`https://e.com/y`\n```')).toBe(
    'see [https://e.com/x](https://e.com/x), `npm i`\n\n```\n`https://e.com/y`\n```',
  )
})
