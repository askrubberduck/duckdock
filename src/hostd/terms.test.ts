import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'

import type { Project, Workspace, WorkspaceTerm } from '../protocol.ts'
import { termName, tmuxHas, tmuxNew } from '../tmux.ts'
import { cleanup, client, repo, start, until } from './hostd-harness.ts'

const was = process.env.TMUX_TMPDIR
afterEach(async () => {
  await cleanup()
  if (was === undefined) delete process.env.TMUX_TMPDIR
  else process.env.TMUX_TMPDIR = was
})

// Real tmux, in a socket dir of its own. A terminal is the host's: any client's start shows, and term.kill ends that one
// alone (tmux takes a name's prefix: 1 gone, its name would mean 10).
test.skipIf(!Bun.which('tmux'))(
  'host.terms lists what runs in duckdock tmux; term.kill ends one, again without an error',
  async () => {
    const tmp = mkdtempSync('/tmp/dd-terms-') // a socket path is short
    process.env.TMUX_TMPDIR = tmp
    const env = { ...process.env, TMUX: undefined, TERM: 'xterm-256color' }
    const run = (argv: string[]) => Bun.spawnSync(argv, { env })
    // as a client starts one, detached: -d before -A
    const open = (name: string, cmd: string[]) =>
      expect(run(tmuxNew(name, '/', cmd).flatMap((x) => (x === '-A' ? ['-d'] : [x]))).exitCode).toBe(0)
    try {
      const dir = await repo()
      const { call } = await client((await start(dir)).path)
      const p = await call<Project>('project.add', { path: dir })
      const ws = await call<Workspace>('workspace.create', { project: p.id, mode: 'folder' })
      const list = async () => (await call<{ terms: WorkspaceTerm[] }>('host.terms', {})).terms
      expect(await list()).toEqual([]) // no server yet
      open(termName(ws.id, 1), ['sh'])
      open(termName(ws.id, 10), ['sleep', '60'])
      open(`dd-${ws.id}-native`, ['sleep', '60'])
      open('dd-gone-1', ['sh'])
      const want = [
        { workspace: ws.id, n: 1, busy: false },
        { workspace: ws.id, n: 10, name: 'sleep', busy: true },
      ]
      await until(async () => (await list()).length === 2, 5000, 'both listed')
      expect(await list()).toMatchObject(want)
      await expect(call('term.kill', { workspace: ws.id, n: 10 })).rejects.toMatchObject({ kind: 'busy' })
      await call('term.kill', { workspace: ws.id, n: 1 })
      await call('term.kill', { workspace: ws.id, n: 1 })
      expect(await list()).toMatchObject(want.slice(1))
      expect(run(tmuxHas(termName(ws.id, 1))).exitCode).toBe(1)
    } finally {
      run(['tmux', '-L', 'duckdock', 'kill-server'])
      rmSync(tmp, { recursive: true, force: true })
    }
  },
)
