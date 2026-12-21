import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'

import { kindLine } from '../client/kind-line.ts'
import { kindChats } from '../client/lane-fixture.ts'
import { createMockClient } from '../client/mock.ts'
import { chatLane } from '../client/ticket-lane.ts'
import { type FactoryReview, type Session } from '../protocol.ts'
import { CardLine, KindRow } from './lane.tsx'

const REVIEW: FactoryReview = {
  round: 2,
  reviewer: 'codex',
  sha: '9c41d02aa1',
  verdict: 'changes',
  ts: Date.now(),
  changed: ['a.ts', 'b.ts', 'c.ts'],
  findings: [
    { path: 'src/hostd/hostd-harness.ts', line: 120, text: 'no test fails on the old leak', status: 'open', url: null },
  ],
  url: 'https://github.com/o/r/pull/1#r2',
}

test("a review round's line: a click unfolds its findings at file:line, a click on its link opens the review", async () => {
  const opened: string[] = []
  const s = await testRender(
    <CardLine
      c={{ k: 'review', ts: REVIEW.ts, r: REVIEW }}
      width={130}
      open={(u) => opened.push(u)}
    />,
    { width: 130, height: 5 },
  )
  await s.renderOnce()
  expect(s.captureCharFrame()).not.toContain('no test fails on the old leak') // one line till clicked
  await s.mockMouse.click(5, 0)
  await s.renderOnce()
  const f = s.captureCharFrame()
  expect(f).toMatch(/src\/hostd\/hostd-harness\.ts:120 no test fails on the old leak/)
  await s.mockMouse.click(
    5,
    f.split('\n').findIndex((l) => l.includes('↗ reviewer chat')),
  )
  expect(opened).toEqual(['https://github.com/o/r/pull/1#r2'])
  s.renderer.destroy()
})

// DD-173: a line chat's kind line on one row; a click on a chat it names opens that chat.
test("the kind line of a builder, a factory reviewer, a role and a review's reviewer: a click on a chat named opens it", async () => {
  const k = kindChats(createMockClient().hosts()[0]!.sessions[0]!)
  const opened: string[] = []
  const click = async (s: Session, name: string) => {
    const r = await testRender(
      <KindRow
        line={kindLine(s, k.all, chatLane(s, { items: [k.item], log: [] }, null))!}
        open={(id) => opened.push(id)}
      />,
      { width: 110, height: 1 },
    )
    await r.renderOnce()
    await r.mockMouse.click(r.captureCharFrame().indexOf(name) + 1, 0)
    r.renderer.destroy()
  }
  await click(k.builder, 'review r1')
  for (const s of [k.reviewer, k.role, k.check]) await click(s, 'DD-29')
  expect(opened).toEqual(['c1', 'b1', 'b1', 'b1'])
})
