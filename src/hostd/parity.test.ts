// The parity cases (client/parity-cases.ts) on a real hostd: each on a hostd of its own (the harness's line), whose
// agent never ends a turn.
import { afterEach } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { parityCases } from '../client/parity-cases.ts'
import { cleanup, fakeGh, line, repo, waitStatus } from './hostd-harness.ts'

afterEach(cleanup)
fakeGh() // the line's PRs

parityCases('hostd', async () => {
  const l = await line('hang', { wip: 0 }) // wip 0: an enqueued item stays queued
  return {
    call: (m, p) => l.c.call(m, p),
    repo: () => repo({ 'a.txt': 'a\n' }),
    dirty: async (w) => writeFileSync(join(w.dir, 'a.txt'), 'changed\n'),
    working: (id) => waitStatus(l.c, id, 'working').then(() => {}),
    line: async () => ({
      project: l.p.id,
      ticket: async (key, body, blockedBy) => l.tk.put(key, body, { kind: null, criteria: null, blockedBy }), // its body as given
      epic: async () => (l.tk.put('ENG-149', 'x', { children: [{ key: 'ENG-137', category: 'done' }] }), 'ENG-149'),
    }),
    offQueue: async () => {
      const b = await line('commit') // builds: its item gets to pr
      await b.enqueue('ENG-160')
      await b.reach('ENG-160', 'pr')
      b.tk.put('ENG-500')
      await b.enqueue('ENG-165', undefined, { blockedBy: ['ENG-500'] })
      return { call: (m, p) => b.c.call(m, p), project: b.p.id, blocked: 'ENG-165', pr: 'ENG-160', at: 'pr' }
    },
    stop: async () => {},
  }
})
