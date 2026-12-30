import { expect, test } from 'bun:test'

import { asSessionId } from '../../protocol/ids.ts'
import { logged, mapped } from '../recorded-fixture.ts'
import { chatMarkdown } from './markdown.ts'

// One chat as it is exported: a subagent's turn, an edit turn rewound away, then a command whose output has a fence.
test('a chat exports its live turns, subagent steps nested, fences intact', async () => {
  const sub = await mapped('claude-subagent-text'),
    edit = await mapped('claude-edit')
  const fenced = 'README.md:\n```ts\nconst x = 1\n```'
  const evs = logged([
    { type: 'forked', from: asSessionId('src'), at: 1, agent: 'claude' },
    { type: 'user', text: 'write about ducks', context: 'You continue a chat' },
    ...sub,
    { type: 'user', text: 'now edit the file' },
    ...edit,
    { type: 'rewound', to: sub.length + 1 },
    { type: 'user', text: 'show the readme' },
    { type: 'tool_call', id: 'cat', name: 'Bash', input: { command: 'cat README.md' } },
    { type: 'tool_result', id: 'cat', output: fenced, isError: false },
  ])
  const md = chatMarkdown({ title: 'Ducks', agent: 'claude', host: 'mac', at: 0 }, evs)

  expect(md).toContain('> ↪ Forked from src\n\nwrite about ducks')
  // the rewound turn: its message and its agent's work are gone, the rewind's line stays
  expect(md).not.toContain('now edit the file')
  const editText = edit.findLast((e) => e.type === 'assistant_text')
  expect(editText?.type === 'assistant_text' && md.includes(editText.text)).toBe(false)
  expect(md).toContain('> Chat rewound to here; files were not reverted')
  // the subagent's text sits under its Agent call, indented
  const lines = md.split('\n'),
    at = lines.findIndex((l) => l.startsWith('- `Agent`'))
  expect(at).toBeGreaterThan(-1)
  expect(lines.slice(at + 1, at + 4)).toContain('  I could only send one reply, so both sentences are here.')
  // a fence longer than the output's own keeps it whole
  expect(md).toContain(`  \`\`\`\`\n${fenced.replace(/^/gm, '  ')}\n  \`\`\`\``)
})
