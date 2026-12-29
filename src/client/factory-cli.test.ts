// The factory CLI's reports: of a route (factory.route's result as it comes over RPC), and of a line, over the mock.
import { expect, test } from 'bun:test'

import { lineView } from '../hostd/factory-path.ts'
import { asProjectId } from '../protocol/ids.ts'
import { lineNotes } from './factory-cli.ts'
import { createMockClient } from './mock.ts'

test("an ignored key of [factory] fails a project's CI; one of another table is not the line's", async () => {
  const c = createMockClient(),
    project = asProjectId('p1')
  const s = await c.call('local', 'settings.get', { project }),
    bad = (warning?: string) => lineNotes(lineView({ ...s, ...(warning && { warning }) })).bad
  expect([
    bad(),
    bad('ignored unknown setting project.factory.wipp'),
    bad('ignored unknown setting project.gitt'),
  ]).toEqual([false, true, false])
})
