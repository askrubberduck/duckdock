/** @jsxImportSource react */
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'

import { state } from '../client/store.ts'
import type { SessionEvent } from '../protocol.ts'
import { Chat } from './chat.tsx'

// DD-179: the working line's step shared `.step` with the host checklist, whose grid cut it to a few letters. Its class
// is its own: the one rule that styles it is its own.
test("the working line's step has a class no other rule styles", () => {
  state.pending.set('h/s', { id: 'c', name: 'утка', at: 1000 }) // a call still being written: the line names it
  const h = renderToString(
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
      events: [{ type: 'turn_start', turn: 1 }].map(
        (e, i) => ({ ...e, session: 's', seq: i + 1, ts: 1000 * (i + 1) }) as SessionEvent,
      ),
    }),
  )
  state.pending.delete('h/s')
  const cls = /<span class="([^"]*)" title="⠋ утка"/.exec(h)?.[1]?.split(' ')
  expect(cls).toContain('cursor')
  const own = cls!.filter((c) => c !== 'cursor')
  const css = readFileSync(join(import.meta.dir, 'style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const styled = [...css.matchAll(/([^{}]*)\{[^{}]*\}/g)]
    .flatMap((m) => m[1]!.split(','))
    .map((s) => s.trim())
    .filter((s) => own.some((c) => new RegExp(`\\.${c}(?![\\w-])`).test(s)))
  expect(styled).toEqual(own.map((c) => `.${c}`))
})
