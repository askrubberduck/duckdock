// What a client reads of a host's files: fs.list for a project's folder, workspace.files and workspace.read,
// bounded and kept inside the workspace.
import { afterAll, afterEach, expect, mock, test } from 'bun:test'
import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { type FileContent, MAX_READ_BYTES, type Project, type Workspace } from '../protocol.ts'
import { setEnv } from '../test-hostd.ts'
import { cleanup, client, repo, start, temp } from './hostd-harness.ts'

afterEach(cleanup)
// The real node:fs, taken before a test mocks it: under --no-isolate a mock stays for the worker's later files.
const realFs = { ...(await import('node:fs')) }
afterAll(() => void mock.module('node:fs', () => realFs))

test('fs.list: dirs only (symlinked ones too), git flag, ~, bounded; project.add expands ~', async () => {
  const d = await temp()
  for (const x of ['r/.git', 'b', '.hid']) mkdirSync(join(d, x), { recursive: true })
  writeFileSync(join(d, 'f.txt'), 'secret\n')
  symlinkSync(join(d, 'b'), join(d, 'l'))
  symlinkSync(join(d, 'f.txt'), join(d, 'lf'))
  symlinkSync(join(d, 'gone'), join(d, 'dangling'))
  Bun.spawnSync(['mkfifo', join(d, 'pipe')])
  for (let i = 0; i < 5000; i++) mkdirSync(join(d, 'many', `d${String(i).padStart(4, '0')}`), { recursive: true })
  const server = await start(await temp())
  const c = await client(server.path)
  const home = process.env.HOME
  setEnv('HOME', d)
  try {
    const r = await c.call('fs.list', { path: d })
    expect(r).toEqual({
      path: realpathSync(d),
      home: d,
      git: false,
      truncated: false,
      dirs: [
        { name: 'r', git: true },
        { name: 'b', git: false },
        { name: 'l', git: false },
        { name: 'many', git: false },
        { name: '.hid', git: false },
      ],
    })
    mkdirSync(join(d, 'Music', '.git'), { recursive: true }) // macOS would ask for consent to look inside
    symlinkSync(join(d, 'r'), join(d, 'lr')) // a link may lead into such a folder
    const probed = (await c.call<{ dirs: { name: string; git: boolean }[] }>('fs.list', {})).dirs
      .filter((x) => x.git)
      .map((x) => x.name)
    expect(probed).toEqual(process.platform === 'darwin' ? ['r'] : ['lr', 'Music', 'r'])
    rmSync(join(d, 'Music'), { recursive: true })
    rmSync(join(d, 'lr'))
    expect((await c.call('fs.list', {})).path).toBe(realpathSync(d))
    expect((await c.call('fs.list', { path: '~/r' })).git).toBe(true)
    const t0 = performance.now()
    const many = await c.call('fs.list', { path: join(d, 'many') })
    expect(performance.now() - t0).toBeLessThan(5000)
    expect([many.dirs.length, many.truncated, many.dirs[0].name, many.dirs.at(-1).name]).toEqual([
      500,
      true,
      'd0000',
      'd0499',
    ])
    await expect(c.call('fs.list', { path: 'rel/x' })).rejects.toThrow(/absolute/)
    await expect(c.call('fs.list', { path: join(d, 'f.txt') })).rejects.toThrow(/not a directory/)
    await expect(c.call('fs.list', { path: join(d, 'nope') })).rejects.toThrow(/no such directory/)
    expect((await c.call<Project>('project.add', { path: '~/r' })).path).toBe(realpathSync(join(d, 'r')))
    await expect(c.call('project.add', { path: 'r' })).rejects.toThrow(/absolute/)
  } finally {
    setEnv('HOME', home)
  }
  c.close()
})

test('workspace.files honors .gitignore; non-git walk skips .git/node_modules', async () => {
  const src = await repo()
  writeFileSync(join(src, '.gitignore'), 'ignored.txt\n')
  writeFileSync(join(src, 'ignored.txt'), 'no\n')
  writeFileSync(join(src, 'new.txt'), 'yes\n')
  writeFileSync(join(src, ' lead.txt'), '') // sorts first: a trimmed listing would lose the space
  const plain = await temp()
  mkdirSync(join(plain, 'node_modules/x'), { recursive: true })
  mkdirSync(join(plain, 'sub'))
  writeFileSync(join(plain, 'node_modules/x/i.js'), '')
  writeFileSync(join(plain, 'sub/a.txt'), '')
  writeFileSync(join(plain, 'b.txt'), '')
  const server = await start(await temp())
  const c = await client(server.path)
  const folder = async (path: string) => {
    const p = await c.call<Project>('project.add', { path })
    return c.call<Workspace>('workspace.create', { project: p.id, mode: 'folder' })
  }
  const g = await c.call('workspace.files', { id: (await folder(src)).id })
  expect(g).toEqual({
    files: expect.arrayContaining([' lead.txt', '.gitignore', 'README.md', 'new.txt']),
    truncated: false,
  })
  expect(g.files).not.toContain('ignored.txt')
  const n = await c.call('workspace.files', { id: (await folder(plain)).id })
  expect(n.files.sort()).toEqual(['b.txt', 'sub/a.txt'])
  c.close()
})

test("workspace.read: text, binary, size cap; rejects escaping paths incl. symlinks, and duckdock's own home as a folder workspace", async () => {
  const dir = await temp()
  const outside = await temp()
  writeFileSync(join(outside, 'secret'), 's\n')
  writeFileSync(join(dir, 'a.txt'), 'hello\n')
  writeFileSync(join(dir, 'bin'), Buffer.from([1, 0, 2]))
  writeFileSync(join(dir, 'big'), 'x'.repeat((1 << 20) + 5))
  symlinkSync(join(outside, 'secret'), join(dir, 'link'))
  symlinkSync(outside, join(dir, 'dirlink'))
  symlinkSync(join(dir, 'a.txt'), join(dir, 'inlink'))
  Bun.spawnSync(['mkfifo', join(dir, 'fifo')])
  const home = await temp()
  const server = await start(home)
  const c = await client(server.path)
  const p = await c.call<Project>('project.add', { path: dir })
  const { id } = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'folder' })
  const read = (path: string) => c.call<FileContent>('workspace.read', { id, path })
  expect(await read('a.txt')).toEqual({ path: 'a.txt', size: 6, binary: false, truncated: false, text: 'hello\n' })
  expect(await read('inlink')).toMatchObject({ text: 'hello\n' })
  expect(await read('bin')).toMatchObject({ binary: true, text: null, size: 3 })
  const big = await read('big')
  expect(big).toMatchObject({ truncated: true, size: (1 << 20) + 5 })
  expect(big.text!.length).toBe(1 << 20)
  for (const bad of ['../' + outside.split('/').pop() + '/secret', 'link', 'dirlink/secret', 'sub/../../x']) {
    await expect(read(bad)).rejects.toThrow(/escapes|relative|no such file/)
  }
  await expect(read('link')).rejects.toThrow(/escapes/)
  await expect(read('dirlink/secret')).rejects.toThrow(/escapes/)
  // an absolute path or one under ~ (a link in a chat): any file of the host, but duckdock's own
  const abs = join(outside, 'secret')
  expect(await read(abs)).toEqual({
    path: abs,
    real: realpathSync(abs),
    size: 2,
    binary: false,
    truncated: false,
    text: 's\n',
  })
  const was = process.env.HOME
  setEnv('HOME', outside)
  try {
    expect(await read('~/secret')).toMatchObject({ path: '~/secret', real: realpathSync(abs), text: 's\n' })
  } finally {
    setEnv('HOME', was)
  }
  await expect(read(join(outside, 'gone'))).rejects.toThrow(/no such file/)
  await expect(read(outside)).rejects.toThrow(/not a file/)
  await expect(read('fifo')).rejects.toThrow(/not a file/) // opened non-blocking: no hang
  // as 'bytes': the whole file of a known type, through the same guard; an unknown type or one past the cap refused.
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0]), Buffer.alloc((1 << 20) + 5, 1)])
  writeFileSync(join(dir, 'a.png'), png)
  writeFileSync(join(dir, 'huge.pdf'), Buffer.alloc(MAX_READ_BYTES + 1))
  symlinkSync(join(outside, 'secret'), join(dir, 'out.pdf'))
  const bytes = (path: string) => c.call<FileContent>('workspace.read', { id, path, as: 'bytes' })
  expect(await bytes('a.png')).toEqual({
    path: 'a.png',
    size: png.length,
    binary: true,
    truncated: false,
    text: null,
    data: png.toString('base64'),
  })
  await expect(bytes('a.txt')).rejects.toThrow(/not a type/)
  expect(await bytes('huge.pdf')).toEqual({
    path: 'huge.pdf',
    size: MAX_READ_BYTES + 1,
    binary: true,
    truncated: true,
    text: null,
  })
  await expect(bytes('out.pdf')).rejects.toThrow(/escapes/)
  // duckdock's own home as a folder workspace: neither read nor diff
  writeFileSync(join(home, 'secrets.json'), '{}')
  const own = await c.call<Workspace>('workspace.create', {
    project: (await c.call<Project>('project.add', { path: home })).id,
    mode: 'folder',
  })
  await expect(c.call('workspace.read', { id: own.id, path: 'secrets.json' })).rejects.toThrow(/own files/)
  await expect(read(join(home, 'secrets.json'))).rejects.toThrow(/own files/)
  symlinkSync(join(home, 'secrets.json'), join(outside, 'own'))
  await expect(read(join(outside, 'own'))).rejects.toThrow(/own files/)
  await expect(c.call('workspace.diff', { id: own.id })).rejects.toThrow(/own files/)
  c.close()
})

test('workspace.read: a parent dir swapped for an outside link after the check is refused', async () => {
  const dir = await temp()
  const outside = await temp()
  mkdirSync(join(dir, 'sub'))
  writeFileSync(join(dir, 'sub/f'), 'inside\n')
  writeFileSync(join(outside, 'f'), 'secret\n')
  const fs = await import('node:fs')
  const open = fs.openSync
  void mock.module('node:fs', () => ({
    ...fs,
    openSync: (path: string, ...rest: any[]) => {
      if (typeof path === 'string' && path.endsWith('/sub/f') && !path.startsWith(outside)) {
        fs.renameSync(join(dir, 'sub'), join(dir, 'sub.old'))
        fs.symlinkSync(outside, join(dir, 'sub'))
      }
      return (open as any)(path, ...rest)
    },
  }))
  try {
    const server = await start(await temp())
    const c = await client(server.path)
    const p = await c.call<Project>('project.add', { path: dir })
    const { id } = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'folder' })
    await expect(c.call('workspace.read', { id, path: 'sub/f' })).rejects.toThrow(/escapes/)
    c.close()
  } finally {
    void mock.module('node:fs', () => realFs)
  }
})
