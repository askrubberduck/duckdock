import { expect, test } from 'bun:test'

import { FACTORY_KINDS } from '../protocol.ts'
import { createMockClient, mockTickets } from './mock.ts'

// The mock reads a ticket as hostd does (factory-policy readOf): a Kind the project does not define stays off the line.
test("the mock's factory.enqueue refuses a Kind the project does not define", async () => {
  const t = mockTickets(),
    was = await t.view('ENG-142')
  await t.edit('ENG-142', { body: 'Kind: dance\n\n## Acceptance criteria\n- it dances' })
  try {
    await expect(
      createMockClient().call('local', 'factory.enqueue', { project: 'p1', key: 'ENG-142' }),
    ).rejects.toThrow(`ENG-142's Kind must be one of ${FACTORY_KINDS.join(', ')}`)
  } finally {
    await t.edit('ENG-142', { body: was.body })
  }
})
