// The host's checkpoints (checkpoints.ts): a push that failed is tried again, the tree unchanged.
import { afterEach, expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { asWorkspaceId } from '../ids.ts'
import type { Project, Workspace } from '../protocol.ts'
import { autoRef, dropAuto, restoreRef } from './checkpoints.ts'
import { git, tryGit } from './git.ts'
import { cleanup, client, moveRig, start, temp, until } from './hostd-harness.ts'
import { limits } from './limits.ts'

afterEach(cleanup)

test('a checkpoint whose push failed reaches the remote once it answers again', async () => {
  const tick = limits.checkpointTickMs
  limits.checkpointTickMs = 100
  try {
    const { src, origin } = await moveRig()
    const a = await client((await start(await temp())).path)
    const p = await a.call<Project>('project.add', { path: src })
    const w = await a.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
    writeFileSync(join(w.dir, 'work.txt'), 'unsaved\n')
    const ref = `refs/duckdock-checkpoints/auto-${w.id}`
    await git(src, ['remote', 'set-url', 'origin', `${origin}.away`]) // the remote unreachable: the push fails
    await a.call('settings.setHost', { patch: { checkpoints: { on: true, every: 0.001 } } })
    await until(async () => !!(await tryGit(src, ['rev-parse', '-q', '--verify', ref])), 20_000) // a round tried it
    await git(src, ['remote', 'set-url', 'origin', origin])
    await until(async () => !!(await tryGit(origin, ['rev-parse', '-q', '--verify', ref])), 20_000)
    expect(await tryGit(origin, ['rev-parse', '-q', '--verify', ref])).toBeTruthy()
  } finally {
    limits.checkpointTickMs = tick
  }
}, 60_000)

test("a workspace a restore brought back drops its checkpoint on the remote too, with no ref of this host's own", async () => {
  const { src, origin } = await moveRig()
  const w = asWorkspaceId('w-restored')
  await git(src, ['update-ref', autoRef(w), 'HEAD'])
  await git(src, ['push', '-q', 'origin', `${autoRef(w)}:${autoRef(w)}`])
  await git(src, ['update-ref', '-d', autoRef(w)])
  await git(src, ['update-ref', restoreRef(w), 'HEAD']) // as restoreTrees fetches it
  await dropAuto(src, w, () => ({}), 'origin')
  expect(await tryGit(origin, ['rev-parse', '-q', '--verify', autoRef(w)])).toBeNull()
  expect(await tryGit(src, ['rev-parse', '-q', '--verify', restoreRef(w)])).toBeNull()
})
