// The parity cases (parity-cases.ts) on the mock: each on a mock of its own, on its local host.
import { asProjectId } from '../ids.ts'
import { midTurn } from '../protocol.ts'
import { until } from '../test-hostd.ts'
import { createMockClient, mockTickets } from './mock.ts'
import { parityCases } from './parity-cases.ts'

parityCases('mock', async () => {
  const c = createMockClient(),
    t = mockTickets(),
    edited = new Map<string, string>()
  return {
    call: (m, p) => c.call('local', m, p),
    repo: async () => '/Users/me/code/tools/lint', // a repo of its tree, no project yet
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
      ticket: async (key, body) => {
        if (!edited.has(key)) edited.set(key, (await t.view(key)).body)
        await t.edit(key, { body })
      },
      epic: async () => 'ENG-149', // seeded: its one ticket done
    }),
    offQueue: async () => ({
      call: (m, p) => c.call('local', m, p),
      project: asProjectId('p1'),
      blocked: 'ENG-165',
      pr: 'ENG-160',
    }), // seeded
    stop: async () => {
      for (const [key, body] of edited) await t.edit(key, { body })
    },
  }
})
