import { expect, test } from 'bun:test'

import { asProjectId } from '../ids.ts'
import { FACTORY_KINDS, isKind, midTurn } from '../protocol.ts'
import { createMockClient, mockTickets } from './mock.ts'

// The mock reads a ticket as hostd does (factory-policy readOf): a Kind the project does not define stays off the line.
test("the mock's factory.enqueue refuses a Kind the project does not define", async () => {
  const t = mockTickets(),
    was = await t.view('ENG-142')
  await t.edit('ENG-142', { body: 'Kind: dance\n\n## Acceptance criteria\n- it dances' })
  try {
    await expect(
      createMockClient().call('local', 'factory.enqueue', { project: asProjectId('p1'), key: 'ENG-142' }),
    ).rejects.toThrow(`ENG-142's Kind must be one of ${FACTORY_KINDS.join(', ')}`)
  } finally {
    await t.edit('ENG-142', { body: was.body })
  }
})

test('the mock refuses a busy workspace with kind busy, as hostd does', async () => {
  const c = createMockClient()
  const h = c.hosts().find((h) => h.connected && h.sessions.some((s) => midTurn(s.status)))!
  const s = h.sessions.find((s) => midTurn(s.status))!
  const e = await c.call(h.name, 'workspace.remove', { id: s.workspace.id }).catch((e: unknown) => e)
  expect([isKind(e, 'busy'), isKind(e, 'dirty')]).toEqual([true, false])
})

test('the mock refuses a switch over uncommitted changes with kind dirty, as hostd does', async () => {
  const c = createMockClient()
  const h = c.hosts().find((h) => h.connected)!
  const w = h.workspaces.find(
    (w) =>
      w.mode === 'worktree' && !w.archivedAt && !h.sessions.some((s) => s.workspace.id === w.id && midTurn(s.status)),
  )!
  await expect(c.call(h.name, 'workspace.switch', { id: w.id, branch: 'dd-other' })).rejects.toMatchObject({
    kind: 'dirty',
    message: 'uncommitted changes; commit or archive first',
  })
})
