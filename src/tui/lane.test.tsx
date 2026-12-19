import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'

import { kindLine, type KindLine } from '../client/kind-line.ts'
import { kindChats } from '../client/lane-fixture.ts'
import { roundLine } from '../client/lane.ts'
import { createMockClient } from '../client/mock.ts'
import { chatLane } from '../client/ticket-lane.ts'
import { t } from '../i18n/index.ts'
import { because, type FactoryReview, type Session } from '../protocol.ts'
import { CardLine, KindRow } from './lane.tsx'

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

// DD-173: a line chat's kind line on one row; a click on a chat it names opens that chat.
test("the kind line: a builder, a factory reviewer, a role and a review's reviewer; each chat named opens it", async () => {
  const k = kindChats(createMockClient().hosts()[0]!.sessions[0]!)
  const opened: string[] = []
  const frame = async (s: Session, width = 110, o: Partial<KindLine> = {}) => {
    const r = await testRender(
      <KindRow
        line={{ ...kindLine(s, k.all, chatLane(s, { items: [k.item], log: [] }, null))!, ...o }}
        open={(id) => opened.push(id)}
      />,
      { width, height: 1 },
    )
    await r.renderOnce()
    return r
  }
  const b = await frame(k.builder)
  expect(b.captureCharFrame()).toMatch(
    /^⚙ builder DD-29 · r2 · passed: 1 of 3  ◐ reviewing\s+Checked by: reviewer 2 r2 · review r1 ✕\s*$/m,
  )
  await b.mockMouse.click(107, 0) // review r1, at the right end
  b.renderer.destroy()
  // narrow: the left is cut, the checkers stay whole and open; the pin's needs-you rides on the line (^a)
  const n = await frame(k.builder, 56)
  expect(n.captureCharFrame().trimEnd()).toEndWith('Checked by: reviewer 2 r2 · review r1 ✕')
  await n.mockMouse.click(54, 0)
  n.renderer.destroy()
  const p = await frame(k.builder, 130, {
    need: { kind: 'hold', by: 'human', id: '1', why: because('other', { text: 'tests fail' }) },
  })
  expect(p.captureCharFrame()).toContain('needs you: tests fail  ^a')
  p.renderer.destroy()
  expect(opened.splice(0)).toEqual(['c1', 'c1'])
  const lines: string[] = []
  for (const s of [k.reviewer, k.role, k.check]) {
    const r = await frame(s)
    lines.push(r.captureCharFrame().trimEnd())
    await r.mockMouse.click(lines.at(-1)!.indexOf('DD-29') + 1, 0)
    r.renderer.destroy()
  }
  expect(lines).toEqual([
    '⚙ reviewer 2 r2 checks DD-29 Flakes under load',
    '⚙ role · architect question from DD-29 Flakes under load  awaits an answer',
    '◇ review r1 checks DD-29 Flakes under load',
  ])
  expect(opened).toEqual(['b1', 'b1', 'b1'])
})
