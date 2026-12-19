import { expect, test } from 'bun:test'

import type { KitTool } from '../protocol.ts'
import { toolLook } from './kit-steps.ts'

// The one precedence of a kit tool's state, over each pair of what a run keeps and what is on the host. Catches a
// command on the host that hides a run still going or a failed install (npm's bin, then its postinstall failed), a
// password need that sticks once the human installed the tool, and an install time lost or shown for a tool gone.
test('toolLook: a run that holds the tool, then a failed one, then the host, then a password need', () => {
  const tool = (state: KitTool['state'], more?: Partial<KitTool>): KitTool => ({
    kind: 'pkg',
    name: 'jq',
    state,
    ...more,
  })
  const runs: Record<string, KitTool | undefined> = {
    queued: tool('queued'),
    running: tool('running', { at: 1 }),
    failed: tool('failed', { at: 1, ms: 5 }),
    password: tool('password', { argv: ['sudo'] }),
    ok: tool('ok', { at: 1, ms: 9 }),
    none: undefined,
  }
  const hosts = ['ok', 'missing', 'conflict'] as const
  // the state shown, and whether it carries the run's time (ms)
  const shown = Object.fromEntries(
    Object.entries(runs).map(([r, run]) => [
      r,
      hosts.map((h) => {
        const x = toolLook(tool(h), run)
        return `${x.state}${x.ms !== undefined ? '+ms' : ''}`
      }),
    ]),
  )
  expect(shown).toEqual({
    //         host: ok         missing      conflict
    queued: ['queued', 'queued', 'queued'],
    running: ['running', 'running', 'running'],
    failed: ['failed+ms', 'failed+ms', 'failed+ms'],
    password: ['ok', 'password', 'password'],
    ok: ['ok+ms', 'missing', 'conflict'],
    none: ['ok', 'missing', 'conflict'],
  })
})
