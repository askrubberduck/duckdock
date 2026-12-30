// The verdict block in the TUI's transcript (its call); /factory's popups draw the same block (DD-55).
import { expect, test } from 'bun:test'

import { SyntaxStyle } from '@opentui/core'
import { useRenderer } from '@opentui/react'
import { testRender } from '@opentui/react/test-utils'
import { act, useMemo, type ReactNode } from 'react'

import { openKey } from '../client/chat/transcript.ts'
import type { AgentEvent, SessionEvent } from '../protocol.ts'
import { asSessionId } from '../protocol/ids.ts'
import { Entry, turnsOf } from './transcript/transcript.tsx'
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
const entries = (es: AgentEvent[]) => {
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
            pending={false}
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

test("the verdict in the reviewer's chat: its criteria marked ✓ and ✕ with their evidence", async () => {
  const E = entries(call('v', 'mcp__duckdock__factory_verdict', { criteria, notes: 'slow' }))
  const chat = await draw(<E />)
  expect(chat).toMatch(/✓ c1\n\s+12 pass\n\s+✕ c2\n\s+1\.8 s/)
  expect(chat).not.toContain('factory_verdict (MCP)')
})
