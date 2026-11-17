// One renderer per fact in the TUI's chat and /factory (DD-55): the approval, verdict and dispute blocks in the
// transcript (their calls); /factory's popups draw the same blocks (app-factory.test.tsx).
import { expect, test } from 'bun:test'

import { SyntaxStyle } from '@opentui/core'
import { useRenderer } from '@opentui/react'
import { testRender } from '@opentui/react/test-utils'
import { act, useMemo, type ReactNode } from 'react'

import { asSessionId } from '../ids.ts'
import type { AgentEvent, SessionEvent } from '../protocol.ts'
import { Approval, AskBlock, Dispute, Verdict } from './cards.tsx'
import { CardLine } from './lane.tsx'
import { Entry, tree } from './transcript.tsx'
import { C } from './views.tsx'

async function draw(el: ReactNode) {
  const s = await testRender(<box flexDirection="column">{el}</box>, { width: 70, height: 20 })
  await act(async () => {
    await s.renderOnce()
  })
  const f = s
    .captureCharFrame()
    .split('\n')
    .map((l) => l.trimEnd())
    .filter(Boolean)
    .join('\n')
  s.renderer.destroy()
  return f
}
const entries = (es: AgentEvent[], pending = false) => {
  const nodes = tree(
    es.map((e, i): SessionEvent => ({ ...e, session: asSessionId('x'), seq: i + 1, ts: (i + 1) * 1000 })),
  )
  return function E() {
    const r = useRenderer()
    const st = useMemo(() => SyntaxStyle.fromStyles({ default: { fg: C.text } }, r.nativeScene), [r])
    return (
      <>
        {nodes.map((n) => (
          <Entry
            key={n.e.seq}
            n={n}
            pending={pending}
            open={false}
            syntax={st}
            width={70}
          />
        ))}
      </>
    )
  }
}
const call = (id: string, name: string, input: unknown): AgentEvent[] => [
  { type: 'tool_call', id, name, input },
  { type: 'tool_result', id, output: '{}', isError: false },
]
const criteria = [
  { id: 'c1', pass: true, evidence: '12 pass' },
  { id: 'c2', pass: false, evidence: '1.8 s' },
]

test("the verdict: its block in the reviewer's chat is /factory's, criteria marked ✓ and ✗ with their evidence", async () => {
  const E = entries(call('v', 'mcp__duckdock__factory_verdict', { criteria, notes: 'slow' }))
  const chat = await draw(<E />)
  expect(chat).toContain('✗ verdict 1/2')
  expect(chat).toMatch(/ {2}✓ c1\n {4}12 pass\n {2}✗ c2\n {4}1\.8 s\n {2}slow/)
  expect(chat).not.toContain('factory_verdict (MCP)')
  const fac = await draw(
    <Verdict
      criteria={criteria}
      notes="slow"
    />,
  )
  expect(chat).toBe(fac)
})

test("the dispute: its block in the builder's chat is /factory's, which adds the criterion's text and the evidence", async () => {
  const E = entries(call('d', 'mcp__duckdock__factory_dispute', { criterion: 'c2', why: 'speed is another ticket' }))
  const chat = await draw(<E />)
  expect(chat).toContain('⚖ disputes c2')
  expect(chat).toContain("The builder's reason: untrusted text.")
  expect(chat).toContain('speed is another ticket')
  expect(chat).toBe(
    await draw(
      <Dispute
        criterion="c2"
        why="speed is another ticket"
      />,
    ),
  )
  const fac = await draw(
    <Dispute
      criterion="c2"
      text="runs under 1 s"
      why="speed is another ticket"
      evidence="1.8 s"
      live
    />,
  )
  expect(fac).toContain('⚖ The builder disputes c2: “runs under 1 s”')
  expect(fac).toContain("The reviewer's evidence")
})

test("the chat's review card (DD-41's lane): a failed one unfolds on a click to the same verdict block", async () => {
  const v = {
    run: 1,
    round: 1,
    sha: '9c41d02',
    pass: false,
    notes: 'slow',
    ts: 1,
    criteria: [
      { id: 'c1', text: 'c1', pass: true, evidence: '12 pass' },
      { id: 'c2', text: 'c2', pass: false, evidence: '1.8 s' },
    ],
  }
  const r = await testRender(
    <box flexDirection="column">
      <CardLine
        c={{ k: 'reviewers', ts: 1, pass: false, why: null, v }}
        width={70}
      />
    </box>,
    { width: 70, height: 20 },
  )
  await act(async () => {
    await r.renderOnce()
  })
  expect(r.captureCharFrame()).not.toContain('slow') // one line till clicked
  await act(async () => {
    await r.mockMouse.click(2, 0)
    await Bun.sleep(10)
  })
  await act(async () => {
    await r.renderOnce()
  })
  const card = r
    .captureCharFrame()
    .split('\n')
    .map((l) => l.trimEnd())
    .join('\n')
  r.renderer.destroy()
  const block = await draw(
    <Verdict
      criteria={v.criteria}
      notes={v.notes}
    />,
  )
  expect(card).toContain(
    block
      .split('\n')
      .map((l) => `  ${l}`)
      .join('\n'),
  )
})

test("the approval: the chat's pending one is the block /factory's choices draw (AskBlock), its question the app's", async () => {
  const ask = { type: 'approval_request', id: 'a', tool: 'Bash', input: { command: 'bun run typecheck' } } as const
  const E = entries([ask], true)
  const chat = await draw(<E />)
  expect(chat).toMatch(/│ ! Run this command\?\n│ bun run typecheck/)
  expect(chat).toBe(await draw(<Approval e={{ ...ask, session: asSessionId('x'), seq: 1, ts: 1000 }} />))
  // /factory's document to accept: the same block, its title as head
  const doc = await draw(
    <AskBlock
      head="why are logins slow?"
      live
    >
      <text>p95 login: 840 ms</text>
    </AskBlock>,
  )
  expect(doc).toMatch(/│ why are logins slow\?\n│ p95 login: 840 ms/)
  // answered: one dim line, no block
  expect(await draw(<E2 />)).not.toContain('│')
})
const E2 = entries([{ type: 'approval_request', id: 'a', tool: 'Bash', input: { command: 'ls' } }])

test("a ticket_edit's approval: the title before and after, the description's diff, the rest folded", async () => {
  const body = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join('\n')
  const f = await draw(
    <Approval
      e={{
        type: 'approval_request',
        id: 'a',
        tool: 'duckdock.ticket_edit',
        input: { title: 'New', body: `Kind: code\n${body}` },
        before: { key: 'DD-74', title: 'Old', body },
        session: asSessionId('x'),
        seq: 1,
        ts: 1000,
      }}
    />,
  )
  for (const s of [
    'Edit this ticket?',
    'Title: Old → New',
    'DD-74 description',
    '+ Kind: code',
    'line 3',
    '… 7 unchanged lines',
  ])
    expect(f).toContain(s)
  expect(f).not.toContain('line 4')
})
