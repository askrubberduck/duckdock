// An item queued again after its worktree's dir was deleted by hand (factory-line.ts start, sessions workspaceRevive):
// the worktree comes back on its branch, else (the branch gone too) a fresh workspace; never a loop of
// "workspace dir missing".
import { expect, test } from 'bun:test'
import { existsSync, rmSync } from 'node:fs'

import type { Workspace } from '../protocol.ts'
import { fakeGh, until, shared } from './hostd-harness.ts'

fakeGh()
const h = shared() // after fakeGh: its gh on PATH before this hostd starts

for (const branchGone of [false, true])
  test(`queued again with its worktree dir deleted${branchGone ? ' and its branch' : ''}: works again`, async () => {
    const { c, p, a, enqueue, item } = await h.line('hang', { wip: 1 })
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

// The human archived or removed its workspace while it waited: Queue again restores it, else starts a fresh one; never
// a loop of "archived; restore it first" or "no workspace".
for (const how of ['archive', 'remove'] as const)
  test(`queued again with its workspace ${how}d: works again`, async () => {
    const { c, p, a, enqueue, item } = await h.line('hang', { wip: 1 })
    await enqueue('ENG-1')
    const was = (await until(
      async () => ((await item('ENG-1')).session ? item('ENG-1') : null),
      10_000,
      'ENG-1 working',
    ))!
    await c.call('factory.stop', { project: p.id, key: 'ENG-1' })
    await c.call(`workspace.${how}`, { id: was.workspace, force: true })
    await c.call('factory.resolve', { project: p.id, key: 'ENG-1', to: 'queued' })
    const sent = a.sends.length
    // Working again, its prompt sent in a live workspace: the same one restored, or a fresh one.
    const now = (await until(
      async () => {
        const r = await item('ENG-1')
        const w = (await c.call<Workspace[]>('workspace.list', { project: p.id })).find((x) => x.id === r.workspace)
        return r.state === 'working' && w && !w.archivedAt && existsSync(w.dir) && a.sends.length > sent ? r : null
      },
      10_000,
      'ENG-1 working again',
    ))!
    expect(now.workspace === was.workspace).toBe(how === 'archive')
  }, 30_000)
