import { expect, test } from 'bun:test'

import { PARAMS } from '../schema/params/params.ts'
import { LINE, type LineFacts, nextOf, walkOf } from './factory-steps.ts'
import type { SessionStatus } from './turn.ts'

const page = await Bun.file(new URL('../../docs/architecture.md', import.meta.url)).text()
const diagrams = [...page.matchAll(/^```mermaid\n(.*?)^```/gms)].map((m) => m[1]!)
// The moves that a section's state diagrams draw: one "from to outcome" for each word of a label.
const drawn = (heading: string) =>
  page
    .split(/^## /m)
    .find((s) => s.startsWith(`${heading}\n`))!
    .split('```mermaid')
    .slice(1)
    .map((d) =>
      [...d.matchAll(/^ +(\w+) --> (\w+): (.+)$/gm)].flatMap(([, from, to, label]) =>
        label!.split(', ').map((o) => `${from} ${to} ${o}`),
      ),
    )

// docs/architecture.md tells contributors how the parts fit: one that shows a state, a move or a method that the code
// does not have misleads each of them.
test('the diagrams of docs/architecture.md show the code: chat states, factory lines, methods', () => {
  const states = { working: 1, 'needs-approval': 1, idle: 1, error: 1, released: 1 } satisfies Record<SessionStatus, 1>
  const shown = drawn('Chat states')[0]!.flatMap((m) => m.split(' ', 2).map((s) => s.replace('_', '-')))
  expect([...new Set(shown)].sort()).toEqual(Object.keys(states).sort())

  const line = (doc: boolean) => {
    const f: LineFacts = { doc, reviewers: 1, check: true, merge: true }
    return walkOf(f).flatMap((s) =>
      s.outcomes
        .map((o) => [s.id, nextOf(LINE, s.id, o, { ...f, retryLeft: true }).to, o])
        .filter(([from, to]) => from !== to) // a document has no check to be unchecked by
        .map((m) => m.join(' ')),
    )
  }
  expect(drawn('The factory line').map((d) => d.sort())).toEqual([line(false).sort(), line(true).sort()])

  const spaces = new Set(Object.keys(PARAMS).map((m) => m.split('.')[0]))
  const methods = diagrams
    .flatMap((d) => d.match(/\b[a-z]+\.[a-z]\w*/gi) ?? [])
    .filter((m) => spaces.has(m.split('.')[0]!))
  expect(methods.length).toBeGreaterThan(0)
  expect(methods.filter((m) => !(m in PARAMS))).toEqual([])
})
