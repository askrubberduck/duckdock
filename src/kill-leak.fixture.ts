// scripts/test-kill-leak.sh's run, not part of `bun run test` (no .test. in the name): a hostd started as a client
// starts it (a bridge's: detached, its own session) with a git repo, and a TUI in its tmux server, all up when it
// prints UP; then it waits to be killed. No cleanup of its own: the shared helpers' must do.
import { test } from 'bun:test'
import { join } from 'node:path'

import { bridge } from './hostd/hostd-harness.ts'
import { Duration } from './lib/time.ts'
import { git } from './node/git.ts'
import { testHome } from './test-hostd.ts'
import { tuiHarness } from './tui/tui-harness.ts'

const tui = tuiHarness()

test('waits to be killed', async () => {
  const dir = await testHome('dd-kill-')
  await git(dir, ['init', '-q', join(dir, 'repo')])
  const b = bridge(dir, {})
  await b.ask('project.add', { path: join(dir, 'repo') })
  tui.launch()
  await tui.until('the workspaces', (s) => s.includes('Request logging'))
  console.log('UP')
  await Bun.sleep(Duration.Minute)
}, 70_000)
