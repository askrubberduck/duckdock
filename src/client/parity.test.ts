// The parity cases (parity-cases.ts) on the mock: each on a mock of its own, on its local host.
import { midTurn } from '../protocol.ts'
import { asProjectId } from '../protocol/ids.ts'
import { until } from '../test-hostd.ts'
import type { TicketView } from '../trackers/shared.ts'
import { createMockClient, mockTickets } from './mock.ts'
import { parityCases } from './parity-cases.ts'

parityCases('mock', async () => {
  const c = createMockClient(),
    t = mockTickets(),
    edited = new Map<string, TicketView>()
  return {
    call: (m, p) => c.call('local', m, p),
    repo: async () => '/Users/me/code/tools/lint', // a repo of its tree, no project yet
    folder: async () => ({ path: '/home/me/src', repos: ['/home/me/src/api', '/home/me/src/worker'] }),
    dirty: async () => {}, // the mock's tree is always dirty
    working: (id) =>
      until(() =>
        c
          .hosts()
          .find((h) => h.name === 'local')!
          .sessions.some((s) => s.id === id && midTurn(s.status)),
      ).then(() => {}),
    line: async () => ({
      project: asProjectId('p1'), // the seeded project with a factory line
      ticket: async (key, body, blockedBy = []) => {
        const v = await t.view(key)
        if (!edited.has(key)) edited.set(key, v)
        await t.edit(key, { body })
        await t.link(key, { blockedBy, relates: [], unlink: (v.blockedBy ?? []).map((x) => x.key) })
      },
      epic: async () => 'ENG-149', // seeded: its one ticket done
    }),
    offQueue: async () => ({
      call: (m, p) => c.call('local', m, p),
      project: asProjectId('p1'),
      blocked: 'ENG-165',
      pr: 'ENG-160',
      at: 'merge', // the project merges by rule
    }), // seeded
    stop: async () => {
      for (const [key, v] of edited) {
        const now = (await t.view(key)).blockedBy ?? []
        await t.edit(key, { body: v.body })
        await t.link(key, {
          blockedBy: (v.blockedBy ?? []).map((x) => x.key),
          relates: [],
          unlink: now.map((x) => x.key),
        })
      }
    },
  }
})
