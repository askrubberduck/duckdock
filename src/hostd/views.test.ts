// Views (views.ts) of a workspace: the fake agent builds (its turn appends the prompt to fake.txt), python serves.
import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { symlinkSync } from 'node:fs'
import { join } from 'node:path'

import type { Project, Workspace } from '../protocol.ts'
import { cleanup, client, repo, start, temp, until } from './hostd-harness.ts'
import { checkProject } from './settings-layers.ts'

afterEach(cleanup)

const SERVE = 'python3 -m http.server $PORT --bind 127.0.0.1'

test('[views]: serve with $PORT, at within gate and accept, keep inside the repo, a prompt', () => {
  const views = (v: object) => () => checkProject({ views: v }, 'local')
  expect(
    views({
      map: { serve: SERVE, prompt: 'p', at: ['gate', 'accept'], keep: 'floorplan', agent: 'codex', model: 'm' },
    }),
  ).not.toThrow()
  expect(views({ map: { serve: 'python3 -m http.server 8000', prompt: 'p' } })).toThrow(
    'views.map.serve must be a shell command with $PORT',
  )
  expect(views({ map: { serve: SERVE, prompt: 'p', at: ['merge'] } })).toThrow(
    'views.map.at must be a list of "gate", "accept"',
  )
  expect(views({ map: { serve: SERVE, prompt: 'p', keep: '../x' } })).toThrow(
    'views.map.keep must be a directory relative to the repo',
  )
  expect(views({ map: { serve: SERVE } })).toThrow('views.map.prompt must be set')
  expect(views({ Map: { serve: SERVE, prompt: 'p' } })).toThrow('a view is named in lower case')
})

test("a workspace's view: keep copied, built once, served on its last port, reused; run builds again; a failure is its log", async () => {
  const home = await temp(),
    src = await repo({ '.gitignore': 'kept/\n' })
  mkdirSync(join(src, 'kept'))
  writeFileSync(join(src, 'kept', 'base.txt'), 'from main\n')
  const s = await start(home)
  const c = await client(s.path)
  const p = await c.call<Project>('project.add', { path: src })
  await c.call('settings.setLocal', {
    project: p.id,
    patch: {
      views: {
        map: { serve: SERVE, prompt: 'map {stage}{ticket}', keep: 'kept' },
        bad: { serve: SERVE, prompt: '!exit' },
      },
    },
  })
  expect((await c.call<Project[]>('project.list')).find((x) => x.id === p.id)!.views).toEqual(['map', 'bad'])
  const w = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })

  const { port } = await c.call<{ port: number }>('view.open', { workspace: w.id, name: 'map' })
  expect(port).toBe(w.port! + 9)
  const get = async (f: string) => (await fetch(`http://127.0.0.1:${port}/${f}`)).text()
  expect(await get('fake.txt')).toBe('map manual\n')
  expect(await get('kept/base.txt')).toBe('from main\n')

  expect((await c.call<{ port: number }>('view.open', { workspace: w.id, name: 'map' })).port).toBe(port) // no new build, the same serve
  expect(readFileSync(join(w.dir, 'fake.txt'), 'utf8')).toBe('map manual\n')
  expect(await c.call('view.run', { workspace: w.id, name: 'map' })).toEqual({
    name: 'map',
    state: 'ready',
    stage: 'manual',
  })
  expect(await get('fake.txt')).toBe('map manual\nmap manual\n')

  const bad = await c.call('view.run', { workspace: w.id, name: 'bad' })
  expect(bad).toMatchObject({ name: 'bad', state: 'failed', stage: 'manual' })
  expect(bad.log).toContain('fake died')
  await expect(c.call('view.open', { workspace: w.id, name: 'bad' })).rejects.toThrow('bad failed: fake died')
  await expect(c.call('view.open', { workspace: w.id, name: 'nope' })).rejects.toThrow('no view nope')
})

test("each view its own port: a second view, or another listener on the workspace's last port, gets one the OS gives", async () => {
  const home = await temp(),
    src = await repo({ '.gitignore': 'a/\nb/\nkept/\n' })
  const s = await start(home)
  const c = await client(s.path)
  const p = await c.call<Project>('project.add', { path: src })
  await c.call('settings.setLocal', {
    project: p.id,
    patch: { views: { a: { serve: `${SERVE} -d a`, prompt: 'a' }, b: { serve: `${SERVE} -d b`, prompt: 'b' } } },
  })
  const w = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
  for (const d of ['a', 'b']) (mkdirSync(join(w.dir, d)), writeFileSync(join(w.dir, d, 'id.txt'), d))
  const other = Bun.listen({ hostname: '127.0.0.1', port: w.port! + 9, socket: { data() {} } }) // a user's dev server
  try {
    const [pa, pb] = await Promise.all(
      ['a', 'b'].map((name) => c.call<{ port: number }>('view.open', { workspace: w.id, name }).then((r) => r.port)),
    )
    expect(new Set([pa, pb, w.port! + 9]).size).toBe(3)
    expect(await (await fetch(`http://127.0.0.1:${pa}/id.txt`)).text()).toBe('a')
    expect(await (await fetch(`http://127.0.0.1:${pb}/id.txt`)).text()).toBe('b')
  } finally {
    other.stop(true)
  }
})

test("a workspace's build told to every client: its workspace building, then with the end, the end once", async () => {
  const home = await temp(),
    src = await repo({})
  const s = await start(home)
  const c = await client(s.path),
    other = await client(s.path)
  const p = await c.call<Project>('project.add', { path: src })
  await c.call('settings.setLocal', { project: p.id, patch: { views: { bad: { serve: SERVE, prompt: '!exit' } } } })
  const w = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
  const failed = await c.call('view.run', { workspace: w.id, name: 'bad' })
  await until(() => other.notes.some((n) => n.method === 'view'))
  const said = other.notes.flatMap((n) =>
    n.method === 'view'
      ? [n]
      : n.method === 'workspace' && n.params.id === w.id && n.params.views
        ? [n.params.views]
        : [],
  )
  expect(said).toEqual([
    [{ name: 'bad', state: 'building', stage: 'manual' }],
    [failed],
    { method: 'view', params: { at: { workspace: w.id }, v: failed, ws: w.id } },
  ])
  expect((await other.call<Workspace[]>('workspace.list', {})).find((x) => x.id === w.id)!.views).toEqual([failed])
})

test("keep is never copied through a link in the view's directory", async () => {
  const home = await temp(),
    src = await repo({ '.gitignore': 'kept/\n' })
  mkdirSync(join(src, 'kept'))
  writeFileSync(join(src, 'kept', 'base.txt'), 'x')
  const s = await start(home)
  const c = await client(s.path)
  const p = await c.call<Project>('project.add', { path: src })
  await c.call('settings.setLocal', {
    project: p.id,
    patch: { views: { map: { serve: SERVE, prompt: 'm', keep: 'kept' } } },
  })
  const w = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
  symlinkSync(await temp(), join(w.dir, 'kept'))
  expect(await c.call('view.run', { workspace: w.id, name: 'map' })).toMatchObject({
    state: 'failed',
    log: "keep: kept is a link in the view's directory",
  })
})

test('serves started together: two views never share a port, one view twice spawns one child', async () => {
  const home = await temp(),
    src = await repo({ '.gitignore': 'spawns-*\n' })
  const s = await start(home)
  const c = await client(s.path)
  const p = await c.call<Project>('project.add', { path: src })
  const counted = (n: string) => `echo x >> spawns-${n}; exec ${SERVE}`
  await c.call('settings.setLocal', {
    project: p.id,
    patch: { views: { a: { serve: counted('a'), prompt: 'a' }, b: { serve: counted('b'), prompt: 'b' } } },
  })
  const w = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
  await Promise.all(['a', 'b'].map((name) => c.call('view.run', { workspace: w.id, name })))
  const open = (name: string) => c.call<{ port: number }>('view.open', { workspace: w.id, name }).then((r) => r.port)
  const [a1, b1, a2] = await Promise.all([open('a'), open('b'), open('a')])
  expect(a1).toBe(a2)
  expect(a1).not.toBe(b1)
  expect([a1, b1]).toContain(w.port! + 9)
  expect(readFileSync(join(w.dir, 'spawns-a'), 'utf8')).toBe('x\n')
})
