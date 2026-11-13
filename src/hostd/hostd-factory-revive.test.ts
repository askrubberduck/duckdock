// An item queued again after its worktree's dir was deleted by hand (factory-line.ts start, sessions workspaceRevive):
// the worktree comes back on its branch, else (the branch gone too) a fresh workspace; never a loop of
// "workspace dir missing".
import { afterEach, expect, test } from 'bun:test'
import { existsSync, rmSync } from 'node:fs'

import type { Workspace } from '../protocol.ts'
import { cleanup, fakeGh, line, until } from './hostd-harness.ts'

afterEach(cleanup)
fakeGh()

for (const branchGone of [false, true])
  test(`queued again with its worktree dir deleted${branchGone ? ' and its branch' : ''}: works again`, async () => {
    const { c, p, a, enqueue, item } = await line('hang', { wip: 1 })
    await enqueue('ENG-1')
    const was = (await until(
      async () => ((await item('ENG-1')).session ? item('ENG-1') : null),
      10_000,
      'ENG-1 working',
    ))!
    await c.call('factory.stop', { project: p.id, key: 'ENG-1' })
    const ws = (await c.call<Workspace[]>('workspace.list', { project: p.id })).find((w) => w.id === was.workspace)!
    rmSync(ws.dir, { recursive: true, force: true })
    if (branchGone) {
      Bun.spawnSync(['git', 'worktree', 'prune'], { cwd: ws.repoPath })
      Bun.spawnSync(['git', 'branch', '-D', ws.branch!], { cwd: ws.repoPath })
    }
    await c.call('factory.resolve', { project: p.id, key: 'ENG-1', to: 'queued' })
    const sent = a.sends.length
    // Started again: a new prompt to its chat, revived (its dir back) or fresh.
    const now = (await until(
      async () =>
        (await item('ENG-1')).state === 'working' && (branchGone ? a.sends.length > sent : existsSync(ws.dir))
          ? item('ENG-1')
          : null,
      10_000,
      'ENG-1 working again',
    ))!
    expect(now.workspace === was.workspace).toBe(!branchGone)
  }, 30_000)
