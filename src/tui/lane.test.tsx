import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'

import { roundLine } from '../client/lane.ts'
import { t } from '../i18n/index.ts'
import type { FactoryReview } from '../protocol.ts'
import { CardLine } from './lane.tsx'

const review = (findings: FactoryReview['findings'], verdict: FactoryReview['verdict']): FactoryReview => ({
  round: 2,
  reviewer: 'codex',
  sha: '9c41d02aa1',
  verdict,
  ts: Date.now(),
  changed: ['a.ts', 'b.ts', 'c.ts'],
  findings,
  url: 'https://github.com/o/r/pull/1#r2',
})

test("a review round's line: round, reviewer, sha, changed since the last, verdict, findings counted; a click unfolds them at file:line and the review's link", async () => {
  const opened: string[] = []
  const r = review(
    [
      {
        path: 'src/hostd/hostd-harness.ts',
        line: 120,
        text: 'no test fails on the old leak',
        status: 'open',
        url: null,
      },
      { path: 'src/a.ts', line: 3, text: 'done', status: 'fixed', url: null },
    ],
    'changes',
  )
  const s = await testRender(
    <CardLine
      c={{ k: 'review', ts: r.ts, r }}
      width={130}
      open={(u) => opened.push(u)}
    />,
    {
      width: 130,
      height: 5,
    },
  )
  await s.renderOnce()
  let f = s.captureCharFrame()
  expect(f).toMatch(/r2 Review r2 · codex · 9c41d02 · changed since r1: 3 files · CHANGES · 1 fixed · 1 open/)
  expect(f).not.toContain('└') // one line till clicked
  await s.mockMouse.click(5, 0)
  await s.renderOnce()
  f = s.captureCharFrame()
  expect(f).toMatch(/└ open src\/hostd\/hostd-harness\.ts:120 no test fails on the old leak/)
  expect(f).toMatch(/└ fixed src\/a\.ts:3 done/)
  expect(f).toContain('↗ reviewer chat')
  await s.mockMouse.click(5, 3)
  expect(opened).toEqual(['https://github.com/o/r/pull/1#r2'])
  s.renderer.destroy()
  const one = await testRender(
    <CardLine
      c={{
        k: 'review',
        ts: Date.now(),
        r: review([{ path: 'a.ts', line: 1, text: 'x', status: 'fixed', url: null }], 'approve'),
      }}
      width={110}
    />,
    { width: 110, height: 3 },
  )
  await one.renderOnce()
  expect(one.captureCharFrame()).not.toContain('└') // nothing open: one line
  one.renderer.destroy()
})

test('the round under way: one line, how many reviewers passed, no time', async () => {
  const s = await testRender(
    <CardLine
      c={{ k: 'reviewing', ts: Infinity, round: 2, seat: 1, seats: 2 }}
      width={80}
    />,
    { width: 80, height: 2 },
  )
  await s.renderOnce()
  expect(s.captureCharFrame().split('\n')[0]!.trimEnd()).toBe(
    `◐ ${`${t('lane.card.reviewers')} ${roundLine({ round: 2, seat: 1, seats: 2 })}`}`,
  )
  s.renderer.destroy()
})
