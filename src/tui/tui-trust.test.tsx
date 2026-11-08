// DD-79: the trust page's first line, a project file's state as its look.ts glyph in its role's colour.
import { expect, test } from 'bun:test'

import type { RGBA } from '@opentui/core'
import { testRender } from '@opentui/react/test-utils'
import { act } from 'react'

import { TRUST_LOOK } from '../client/look.ts'
import { t } from '../i18n/index.ts'
import { asProjectId } from '../ids.ts'
import type { Project } from '../protocol.ts'
import { Trust } from './popup.tsx'
import { C } from './views.tsx'

const hex = (c: RGBA) =>
  `#${c
    .toInts()
    .slice(0, 3)
    .map((x) => x.toString(16).padStart(2, '0'))
    .join('')}`

test("Trust: each state's glyph and words in its role's colour", async () => {
  const seen = new Set<string>()
  for (const [c, glyph, fg] of [
    ['green', '⛊', C.ok],
    ['yellow', '⛉', C.warn],
    ['red', '⊘', C.err],
    ['grey', '○', C.dim],
  ] as const) {
    const p: Project = {
      id: asProjectId('p'),
      path: '/x/p',
      name: 'p',
      git: true,
      createdAt: 0,
      trustMode: 'ask',
      trustColor: c,
      origin: null,
    }
    const s = await testRender(
      <Trust
        p={p}
        v={null}
      />,
      { width: 70, height: 6 },
    )
    await act(async () => {
      await s.renderOnce()
    })
    const line = s.captureSpans().lines[0]!.spans.filter((x) => x.text.trim())
    s.renderer.destroy()
    expect(TRUST_LOOK[c].glyph).toBe(glyph)
    expect(
      line
        .map((x) => x.text)
        .join('')
        .trimEnd(),
    ).toBe(`${glyph} ${t(`trust.${c}`)}`)
    expect(line.map((x) => hex(x.fg))).toEqual(line.map(() => fg.toLowerCase()))
    seen.add(glyph)
  }
  expect(seen.size).toBe(4)
})
