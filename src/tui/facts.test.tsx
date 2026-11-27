// One renderer per fact in the TUI's chat and /factory (DD-55): the approval, verdict and dispute blocks in the
// transcript (their calls); /factory's popups draw the same blocks (app-factory.test.tsx).
import { expect, test } from 'bun:test'

import { SyntaxStyle } from '@opentui/core'
import { useRenderer } from '@opentui/react'
import { testRender } from '@opentui/react/test-utils'
import { act, useMemo, type ReactNode } from 'react'

import { openKey } from '../client/transcript.ts'
import { asSessionId } from '../ids.ts'
import type { AgentEvent, SessionEvent } from '../protocol.ts'
import { Approval, Verdict } from './cards.tsx'
import { CardLine } from './lane.tsx'
import { Entry, turnsOf } from './transcript.tsx'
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
  const nodes = turnsOf(
    es.map((e, i): SessionEvent => ({ ...e, session: asSessionId('x'), seq: i + 1, ts: (i + 1) * 1000 })),
  ).flatMap((x) => x.shown)
  return function E() {
    const r = useRenderer()
    const st = useMemo(() => SyntaxStyle.fromStyles({ default: { fg: C.text } }, r.nativeScene), [r])
    return (
      <>
        {nodes.map((n) => (
          <Entry
            key={openKey(n)}
            i={n}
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

test("the verdict: its block in the reviewer's chat is /factory's, criteria marked ✓ and ✕ with their evidence", async () => {
  const E = entries(call('v', 'mcp__duckdock__factory_verdict', { criteria, notes: 'slow' }))
  const chat = await draw(<E />)
  expect(chat).toContain('✕ verdict 1/2')
  expect(chat).toMatch(/ {2}✓ c1\n {4}12 pass\n {2}✕ c2\n {4}1\.8 s\n {2}slow/)
  expect(chat).not.toContain('factory_verdict (MCP)')
  const fac = await draw(
    <Verdict
      criteria={criteria}
      notes="slow"
    />,
  )
  expect(chat).toBe(fac)
})

// /factory's block, with the criterion's text and the evidence: app-factory.test's card acts.
test("the dispute: in the builder's chat its words to the factory (DD-172)", async () => {
  const E = entries(call('d', 'mcp__duckdock__factory_dispute', { criterion: 'c2', why: 'speed is another ticket' }))
  const chat = await draw(<E />)
  expect(chat).toContain('↗ ⚡ to the factory · disputes c2')
  expect(chat).toContain('speed is another ticket')
  expect(chat).not.toContain("The builder's reason")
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

// /factory's document to accept in the same block, its title as head: app-factory.test's card acts.
test("the approval: the chat's pending one is the block /factory's choices draw, its question the app's", async () => {
  const ask = { type: 'approval_request', id: 'a', tool: 'Bash', input: { command: 'bun run typecheck' } } as const
  const E = entries([ask], true)
  const chat = await draw(<E />)
  expect(chat).toMatch(/│ ! Run this command\?\n│ bun run typecheck/)
  expect(chat).toBe(await draw(<Approval e={{ ...ask, session: asSessionId('x'), seq: 1, ts: 1000 }} />))
  // answered: one dim line, no block
  expect(await draw(<E2 />)).not.toContain('│')
})
const E2 = entries([{ type: 'approval_request', id: 'a', tool: 'Bash', input: { command: 'ls' } }])
