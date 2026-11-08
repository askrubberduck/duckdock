import { expect, test } from 'bun:test'

import { asSessionId } from '../ids.ts'
import { transcript } from './handoff.ts'

test("a delivered message is labelled relayed, not the user's; the message events themselves are left out", () => {
  const t = transcript([
    { type: 'user', text: 'hi' },
    { type: 'message', id: 'm1', from: asSessionId('s2'), fromTitle: 'Usage', workspace: 'w', text: 'add a column' },
    { type: 'user', text: 'framed', relay: 'm1' },
    { type: 'message_resolved', id: 'm1', delivered: true },
  ])
  expect(t).toContain('HUMAN: hi')
  expect(t).toContain('RELAYED FROM ANOTHER CHAT (not the human): framed')
  expect(t).not.toContain('HUMAN: framed')
  expect(t).not.toContain('add a column')
})

test('a relay whose send failed: none once discarded, one when a retry delivered it', () => {
  const msg = {
    type: 'message',
    id: 'm1',
    from: asSessionId('s2'),
    fromTitle: 'Usage',
    workspace: 'w',
    text: 'x',
  } as const
  const failed = { type: 'user', text: 'framed', relay: 'm1' } as const
  expect(transcript([msg, failed, { type: 'message_resolved', id: 'm1', delivered: false }])).not.toContain('framed')
  expect(
    transcript([msg, failed, failed, { type: 'message_resolved', id: 'm1', delivered: true }]).split('framed').length
      - 1,
  ).toBe(1)
})
