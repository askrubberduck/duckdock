/** @jsxImportSource react */
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'

import { state } from '../client/store.ts'
import { asSessionId } from '../ids.ts'
import type { AgentEvent, SessionEvent } from '../protocol.ts'
import { Chat } from './chat.tsx'

const render = (...es: AgentEvent[]) =>
  renderToString(
    createElement(Chat, {
      k: 'h/s',
      agent: 'claude',
      status: 'working',
      ws: 'w',
      dir: '/w',
      approve: () => {},
      changes: () => {},
      link: () => ({ title: '' }),
      image: () => new Promise<never>(() => {}),
      events: es.map((e, i): SessionEvent => ({ ...e, session: asSessionId('s'), seq: i + 1, ts: 1000 * (i + 1) })),
    }),
  )

// DD-179: the host checklist's .step grid cut off the working step's name.
test("the working line's step has a class no other rule styles", () => {
  state.pending.set('h/s', { id: 'c', name: 'утка', at: 1000 })
  let h: string
  try {
    h = render({ type: 'turn_start', turn: 1 })
  } finally {
    state.pending.delete('h/s')
  }
  const cls = /<span class="([^"]*)" title="утка"/.exec(h)?.[1]?.split(' ')
  expect(cls).toContain('cursor')
  const own = cls!.filter((c) => c !== 'cursor')
  const css = readFileSync(join(import.meta.dir, 'style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const styled = [...css.matchAll(/([^{}]*)\{[^{}]*\}/g)]
    .flatMap((m) => m[1]!.split(','))
    .map((s) => s.trim())
    .filter((s) => own.some((c) => new RegExp(`\\.${c}(?![\\w-])`).test(s)))
  expect(styled).toEqual(own.map((c) => `.${c}`))
  expect(h).toMatch(/утка…<\/span>.*?class="clock".*?class="working-time"/)
})

test('the working line keeps its phrase for the turn and puts the clock below the tip', () => {
  const start = { type: 'turn_start', turn: 3 } as const
  expect(render(start)).toMatch(/The duck is at work….*?working-tip.*?working-time.*?class="clock"/)
  expect(render(start, { type: 'assistant_text', text: 'Visible progress' })).toContain('The duck is at work…')
  expect(render({ ...start, turn: 4 })).toContain('The duck is on it…')
})

test('the group previews the message on its own row and leaves the answer below it', () => {
  const start: AgentEvent[] = [
    { type: 'turn_start', turn: 3 },
    { type: 'thinking', text: 'Think' },
    { type: 'tool_call', id: 'read', name: 'Read', input: { file_path: 'README.md' } },
    { type: 'tool_result', id: 'read', output: '', isError: false },
    { type: 'assistant_text', text: '\nChecking the fix\nSecond line' },
  ]
  const run = { type: 'tool_call', id: 'run', name: 'Bash', input: { command: 'bun run check' } } as const
  const result = { type: 'tool_result', id: 'run', output: 'done', isError: false } as const
  const answer = { type: 'assistant_text', text: 'The checks passed.' } as const
  for (const html of [render(...start, run), render(...start, run, result), render(...start, run, result, answer)]) {
    const [feed, panel] = html.split('<div class="working">')
    expect(feed).toMatch(/fold-message.*?Checking the fix.*?bun run check/)
    expect(feed).not.toContain('Second line')
    expect(panel).toContain('The duck is at work…')
    expect(panel).toContain('working-time')
  }
  expect(render(...start, run, result, answer)).toMatch(/fold-preview.*?Checking the fix.*?The checks passed\./)
})
