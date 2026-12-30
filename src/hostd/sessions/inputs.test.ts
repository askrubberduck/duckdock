// What the human hands a chat besides text: images, files, and shell runs (session.shell), kept through a restart
// and a move.
import { afterEach, expect, test } from 'bun:test'
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
} from 'node:fs'
import { join } from 'node:path'

import { fakeSends } from '../../adapters/fake.ts'
import { uploaded } from '../../client/chat/attach.ts'
import { moveWorkspace } from '../../client/move.ts'
import type { Session, SessionEvent, Workspace } from '../../protocol.ts'
import {
  caller,
  chat,
  cleanup,
  client,
  PNG,
  readBlob,
  servers,
  sha256,
  start,
  temp,
  twoHosts,
  until,
  waitStatus,
} from '../hostd-harness.ts'
import { shellLimits } from './shell.ts'

afterEach(cleanup)

test('images: checked before anything is stored; kept 0600 under the session; served by id; gone with the chat', async () => {
  const home = await temp()
  const c = await client((await start(home)).path)
  const s = await chat(c, await temp(), 'folder')
  const send = (images: unknown, text = 'look') => c.call('session.send', { session: s.id, text, images })
  const big = Buffer.alloc((5 << 20) + 1)
  Buffer.from(PNG, 'base64').copy(big)
  await expect(send([{ mime: 'image/png', data: Buffer.from('GIF89a....').toString('base64') }])).rejects.toThrow(
    /image 1 is not a image\/png/,
  )
  await expect(send([{ mime: 'image/bmp', data: PNG }])).rejects.toThrow(/mime must be one of/)
  await expect(send([{ mime: 'image/png', data: 'not base64!' }])).rejects.toThrow(/base64/)
  await expect(send([{ mime: 'image/png', data: big.toString('base64') }])).rejects.toThrow(/over 5 MB/)
  await expect(send([{ mime: 'image/png' }])).rejects.toThrow(/data, or token with at and size/)
  await expect(send([{ mime: 'image/png', data: PNG, token: 'x' }])).rejects.toThrow(/data, or token with at and size/)
  await expect(send([{ mime: 'image/png', token: 'x' }])).rejects.toThrow(/data, or token with at and size/) // no at, size
  const over = await c.call<{ token: string; path: string }>('blob.write', { offset: 0, data: PNG })
  truncateSync(over.path, (5 << 20) + 1)
  await expect(send([{ mime: 'image/png', token: over.token, at: 0, size: (5 << 20) + 1 }])).rejects.toThrow(
    /image 1 is over 5 MB/,
  )
  expect(existsSync(over.path)).toBe(false) // a blob is read once, refused or not
  await expect(send([{ mime: 'image/png', data: PNG }], '/fake')).rejects.toThrow(/slash command/)
  expect(await c.call('session.events', { session: s.id, since: 0 })).toEqual([])
  expect(existsSync(join(home, 'images'))).toBe(false)

  // any number, inline or as slices of one blob (the client's uploaded)
  const gone = { mime: 'image/png', token: 'f'.repeat(32), at: 0, size: 1 }
  await expect(send([gone])).rejects.toThrow(/no such blob/)
  const later = await c.call<{ token: string; path: string }>('blob.write', { offset: 0, data: PNG })
  await expect(
    send([
      { mime: 'image/bmp', data: PNG },
      { mime: 'image/png', token: later.token, at: 0, size: 1 },
    ]),
  ).rejects.toThrow()
  await expect(send([gone, { mime: 'image/png', token: later.token, at: 0, size: 1 }])).rejects.toThrow(/no such blob/)
  expect(existsSync(later.path)).toBe(false) // a refusal before it was read still removes it
  const up = await uploaded((_, m, p) => c.call(m, p), 'h', { images: Array(6).fill({ mime: 'image/png', data: PNG }) })
  expect(new Set(up.images!.map((x) => x.token)).size).toBe(1)
  fakeSends.length = 0
  await send([...Array(6).fill({ mime: 'image/png', data: PNG }), ...up.images!], '')
  await waitStatus(c, s.id, 'idle')
  expect(readdirSync(join(home, 'tmp')).filter((f) => f.startsWith('blob-'))).toEqual([]) // read, then removed
  const id = sha256(Buffer.from(PNG, 'base64'))
  const user = (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 }))[0]!
  const ref = { id, mime: 'image/png', bytes: Buffer.from(PNG, 'base64').length }
  expect(user).toMatchObject({ type: 'user', text: '', images: Array(12).fill(ref) })
  const file = join(home, 'images', s.id, `${id}.png`)
  expect(statSync(file).mode & 0o777).toBe(0o600)
  expect(statSync(join(home, 'images', s.id)).mode & 0o777).toBe(0o700)
  expect(fakeSends).toEqual([{ text: '', images: Array(12).fill({ mime: 'image/png', data: PNG, path: file }) }])
  expect(await c.call('session.image', { session: s.id, id })).toEqual({ mime: 'image/png', data: PNG })
  await expect(c.call('session.image', { session: s.id, id: '../../state.db' })).rejects.toThrow(/64 hex/)
  await expect(c.call('session.image', { session: s.id, id: '0'.repeat(64) })).rejects.toThrow(/no image/)
  await send([{ mime: 'image/png', data: PNG, name: 'shot.png' }], 'named') // the client's name, kept for it
  await waitStatus(c, s.id, 'idle')
  const named = (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).findLast(
    (e) => e.type === 'user',
  )
  expect(named).toMatchObject({ text: 'named', images: [{ ...ref, name: 'shot.png' }] })

  await c.call('session.remove', { session: s.id })
  expect(existsSync(join(home, 'images', s.id))).toBe(false)
  c.close()
})

test('files: checked first; written into the workspace, git-ignored; the agent gets their paths; gone with the chat', async () => {
  const home = await temp()
  const c = await client((await start(home)).path)
  const dir = await temp()
  const s = await chat(c, dir, 'folder')
  const send = (files: unknown, text = 'read it') => c.call('session.send', { session: s.id, text, files })
  const doc = Buffer.from('doc').toString('base64')
  await expect(send([{ name: '../x', data: doc }])).rejects.toThrow(/name must be/)
  await expect(send([{ name: '..', data: doc }])).rejects.toThrow(/name must be/)
  await expect(send([{ name: `${'名'.repeat(67)}.pdf`, data: doc }])).rejects.toThrow(/name must be/) // over 200 bytes
  const big = await c.call<{ token: string; path: string }>('blob.write', { offset: 0, data: doc })
  truncateSync(big.path, (100 << 20) + 1)
  await expect(send([{ name: 'a.odt', token: big.token, at: 0, size: (100 << 20) + 1 }])).rejects.toThrow(
    /file 1 is over 100 MB/,
  )
  await expect(send([{ name: 'a.odt', data: doc }], '/fake')).rejects.toThrow(/slash command/)
  expect(existsSync(join(dir, '.duckdock'))).toBe(false)

  fakeSends.length = 0
  const many = Array.from({ length: 5 }, (_, i) => ({
    name: `f${i}.txt`,
    data: Buffer.from(`f${i}`).toString('base64'),
    n: i + 1,
  }))
  // a new chat's first message, through one blob: read once, its files sent
  const { files } = await uploaded((_, m, p) => c.call(m, p), 'h', { files: many })
  const sm = await c.call<Session>('session.create', {
    workspace: s.workspace.id,
    agent: 'claude',
    permission: 'bypass',
    prompt: 'all',
    files,
  })
  await waitStatus(c, sm.id, 'idle')
  const sent = (await c.call<SessionEvent[]>('session.events', { session: sm.id, since: 0 })).find(
    (e) => e.type === 'user',
  )
  expect(sent).toMatchObject({ files: many.map((_, i) => ({ name: `f${i}.txt`, bytes: 2, n: i + 1 })) })
  // a file of more than one chunk (768 KiB): each byte once, in its place
  const large = Buffer.from(Uint8Array.from({ length: (1 << 20) + 5 }, (_, i) => (i * 31 + (i >> 8)) & 255))
  const parts = await uploaded((_, m, p) => c.call(m, p), 'h', {
    files: [{ name: 'large.bin', data: large.toString('base64') }],
  })
  await send(parts.files)
  await waitStatus(c, s.id, 'idle')
  const kept = (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).findLast(
    (e) => e.type === 'user',
  ) as { files: { id: string }[] }
  expect(sha256(readFileSync(join(dir, `.duckdock/attachments/${s.id}/${kept.files[0]!.id}`)))).toBe(sha256(large))
  fakeSends.length = 0
  await send([{ name: 'Волгоград.odt', data: doc }])
  await waitStatus(c, s.id, 'idle')
  const id = `${sha256(Buffer.from('doc')).slice(0, 8)}-Волгоград.odt`
  const user = (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).findLast(
    (e) => e.type === 'user',
  )
  expect(user).toMatchObject({ type: 'user', text: 'read it', files: [{ id, name: 'Волгоград.odt', bytes: 3 }] })
  const rel = `.duckdock/attachments/${s.id}/${id}`
  expect(statSync(join(dir, rel)).mode & 0o777).toBe(0o600)
  expect(readFileSync(join(dir, '.duckdock/attachments/.gitignore'), 'utf8')).toBe('*\n')
  expect(fakeSends).toEqual([{ text: `read it\n\nAttached files (in the workspace):\n- ${rel}` }])
  const fileOf = async () => {
    const r = await c.call<{ name: string; token: string }>('session.file', { session: s.id, id })
    return { name: r.name, data: (await readBlob(c, r.token)).toString('base64') }
  }
  expect(await fileOf()).toEqual({ name: 'Волгоград.odt', data: doc })
  await expect(c.call('session.file', { session: s.id, id: '../../state.db' })).rejects.toThrow(/bad file id/)
  await expect(c.call('session.file', { session: s.id, id: '00000000-none' })).rejects.toThrow(/no file/)
  // the agent's copy is its own: a download or retry reads hostd's, not a link or an edit put in its place
  rmSync(join(dir, rel))
  symlinkSync(join(home, 'state.db'), join(dir, rel))
  expect(await fileOf()).toEqual({ name: 'Волгоград.odt', data: doc })
  await send([{ name: 'Волгоград.odt', data: doc }]) // sent again: a fresh file, not written through the link
  await waitStatus(c, s.id, 'idle')
  expect(lstatSync(join(dir, rel)).isSymbolicLink()).toBe(false)
  // a workspace whose .duckdock is a link (repo content) takes no files: nothing written outside it
  const out = await temp(),
    dir2 = await temp()
  symlinkSync(out, join(dir2, '.duckdock'))
  const s2 = await chat(c, dir2, 'folder')
  await expect(
    c.call('session.send', { session: s2.id, text: 'x', files: [{ name: 'a.odt', data: doc }] }),
  ).rejects.toThrow(/not a directory/)
  expect(existsSync(join(out, 'attachments'))).toBe(false)

  await c.call('session.remove', { session: s.id })
  expect(existsSync(join(dir, '.duckdock/attachments', s.id))).toBe(false)
  expect(existsSync(join(home, 'files', s.id))).toBe(false)
  c.close()
})

test('images with session.create go with the first message; a bad one makes no chat', async () => {
  const c = await client((await start(await temp())).path)
  await expect(
    chat(c, await temp(), 'folder', { images: [{ mime: 'image/png', data: 'not base64!' }] } as never),
  ).rejects.toThrow(/base64/)
  await expect(
    chat(c, await temp(), 'folder', { prompt: '/fake', images: [{ mime: 'image/png', data: PNG }] } as never),
  ).rejects.toThrow(/slash command/)
  expect(await c.call<Session[]>('session.list', {})).toEqual([])
  fakeSends.length = 0
  const s = await chat(c, await temp(), 'folder', {
    prompt: 'look',
    images: [{ mime: 'image/png', data: PNG }],
  } as never)
  await waitStatus(c, s.id, 'idle')
  expect((await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 }))[0]).toMatchObject({
    type: 'user',
    text: 'look',
    images: [{ mime: 'image/png' }],
  })
  expect(fakeSends).toMatchObject([{ text: 'look', images: [{ mime: 'image/png', data: PNG }] }])
  c.close()
})

test('session.shell: workspace dir, project env without secrets, output redacted, exit code, tail cap, interrupt; the next send gets it once', async () => {
  const c = await client((await start(await temp())).path)
  await c.call('secret.set', { name: 'TOK', value: 'tok-value-123' })
  await c.call('settings.setHost', { patch: { env: { HK: '${secret:TOK}', PLAIN: 'p' } } })
  const dir = await temp()
  const s = await chat(c, dir, 'folder', { env: { TOK: '${secret:TOK}' } } as any)
  const end = async (id: string) => {
    for (let i = 0; i < 500; i++) {
      const e = (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).find(
        (x) => x.type === 'shell_end' && x.id === id,
      )
      if (e) return e as Extract<SessionEvent, { type: 'shell_end' }>
      await Bun.sleep(10)
    }
    throw new Error(`shell ${id} never ended`)
  }
  await expect(c.call('session.shell', { session: s.id, command: ' ' })).rejects.toThrow(/non-empty/)
  const a = await c.call('session.shell', {
    session: s.id,
    command: 'pwd; echo "[$TOK$HK$PLAIN]"; env | grep -c tok-value; echo tok-value-123; echo oops >&2; exit 3',
  })
  const ea = await end(a.id)
  expect(ea).toMatchObject({ exitCode: 3 })
  // The two pipes can deliver stderr before or after stdout.
  expect(ea.output).toMatch(/^oops$/m)
  expect(ea.output.replace(/^oops\n/m, '')).toBe(`${realpathSync(dir)}\n[p]\n0\n\${secret:TOK}\n`)
  expect(ea.cut).toBeUndefined()

  const keep = shellLimits.keep
  shellLimits.keep = 100
  try {
    const eb = await end((await c.call('session.shell', { session: s.id, command: 'seq 1 5000' })).id)
    expect(eb).toMatchObject({ exitCode: 0, cut: true })
    expect(eb.output.length).toBe(100)
    expect(eb.output.endsWith('4999\n5000\n')).toBe(true)
    // the kept tail starts inside a secret: redacted before the cut, so no part of it shows
    const ec = await end(
      (await c.call('session.shell', { session: s.id, command: "printf 'tok-value-123%095d' 0" })).id,
    )
    expect([ec.cut, ec.output.includes('-123'), ec.output.endsWith('000')]).toEqual([true, false, true])
  } finally {
    shellLimits.keep = keep
  }
  const t0 = Date.now()
  const sl = await c.call('session.shell', { session: s.id, command: 'sleep 30' })
  await Bun.sleep(100)
  await c.call('session.interrupt', { session: s.id })
  expect((await end(sl.id)).exitCode).toBeNull()
  expect(Date.now() - t0).toBeLessThan(5000)
  const evs = await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  expect(evs.find((e) => e.type === 'shell')).toMatchObject({
    command: 'pwd; echo "[$TOK$HK$PLAIN]"; env | grep -c tok-value; echo ${secret:TOK}; echo oops >&2; exit 3',
  })
  expect(s.status).toBe('idle')

  fakeSends.length = 0
  await c.call('session.send', { session: s.id, text: 'next' })
  await waitStatus(c, s.id, 'idle')
  await c.call('session.send', { session: s.id, text: 'again' })
  await waitStatus(c, s.id, 'idle')
  const [first, second] = fakeSends.map((x) => x.text)
  expect(
    first!.startsWith(
      `<bash-input>pwd; echo "[$TOK$HK$PLAIN]"; env | grep -c tok-value; echo \${secret:TOK}; echo oops >&2; exit 3</bash-input>\n<bash-stdout>${ea.output}</bash-stdout>\n<bash-exit-code>3</bash-exit-code>\n<bash-input>seq 1 5000</bash-input>`,
    ),
  ).toBe(true)
  expect(first).toContain(
    '<bash-input>sleep 30</bash-input>\n<bash-stdout></bash-stdout>\n<bash-exit-code>killed</bash-exit-code>\n\nnext',
  )
  expect(first).not.toContain('tok-value-123')
  expect(second).toBe('again')
  const users = (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).filter(
    (e) => e.type === 'user',
  )
  expect(users.map((e) => (e as { text: string }).text)).toEqual(['next', 'again'])

  await c.call('session.release', { session: s.id })
  await expect(c.call('session.shell', { session: s.id, command: 'true' })).rejects.toThrow(/released/)
  c.close()
})

test('a shell still running when hostd stops gets its end on the next start', async () => {
  const home = await temp()
  let server = await start(home)
  let c = await client(server.path)
  const s = await chat(c, await temp(), 'folder')
  const { id } = await c.call('session.shell', { session: s.id, command: 'sleep 30' })
  const done = await c.call('session.shell', { session: s.id, command: 'true' }) // started and ended after the long one
  await until(async () =>
    (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).some(
      (e) => e.type === 'shell_end' && e.id === done.id,
    ),
  )
  c.close()
  await server.stop()
  servers.splice(servers.indexOf(server), 1)
  server = await start(home)
  c = await client(server.path)
  const evs = await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  expect(evs.filter((e) => e.type === 'shell_end')).toMatchObject([
    { id: done.id, exitCode: 0 },
    { id, exitCode: null, output: 'hostd restarted' },
  ])
  c.close()
})

test("a shell's group outliving its hostd (no SIGKILL came) is killed by the next start", async () => {
  const home = await temp()
  let server = await start(home)
  let c = await client(server.path)
  const dir = await temp()
  const s = await chat(c, dir, 'folder')
  const killMs = shellLimits.killMs
  shellLimits.killMs = 60_000 // the stop's SIGKILL never comes in time: as if hostd died
  try {
    await c.call('session.shell', { session: s.id, command: `trap '' TERM; echo $$ > pid; sleep 61` })
    const pid = await until(() => existsSync(join(dir, 'pid')) && Number(readFileSync(join(dir, 'pid'), 'utf8')))
    c.close()
    await server.stop()
    servers.splice(servers.indexOf(server), 1)
    await Bun.sleep(200)
    expect(() => process.kill(-pid, 0)).not.toThrow() // SIGTERM ignored: the group lives on
    server = await start(home)
    for (let i = 0; i < 200; i++) {
      try {
        process.kill(-pid, 0)
      } catch {
        break
      }
      await Bun.sleep(10)
    }
    expect(() => process.kill(-pid, 0)).toThrow()
  } finally {
    shellLimits.killMs = killMs
  }
})

test("a moved chat's first send, a slash command, still carries the shell runs, once", async () => {
  const { src, a, b, pb } = await twoHosts()
  const sa = await chat(a, src, 'worktree')
  const r = await moveWorkspace(caller(a, b), 'a', 'b', { workspace: sa.workspace.id, project: pb.id })
  const wb = (r as { workspace: Workspace }).workspace
  const sb = (await b.call<Session[]>('session.list')).find((x) => x.workspace.id === wb.id)!
  const { id } = await b.call('session.shell', { session: sb.id, command: 'echo moved-shell' })
  await until(async () =>
    (await b.call<SessionEvent[]>('session.events', { session: sb.id, since: 0 })).some(
      (e) => e.type === 'shell_end' && e.id === id,
    ),
  )
  fakeSends.length = 0
  await b.call('session.send', { session: sb.id, text: '/fake' })
  await waitStatus(b, sb.id, 'idle')
  await b.call('session.send', { session: sb.id, text: 'after' })
  await waitStatus(b, sb.id, 'idle')
  const texts = fakeSends.map((x) => x.text)
  expect(
    texts.filter((x) =>
      x.includes('<bash-input>echo moved-shell</bash-input>\n<bash-stdout>moved-shell\n</bash-stdout>'),
    ),
  ).toHaveLength(1)
  // The command goes alone (no turn of its own for the context); the next plain send carries it.
  expect(texts[0]).toBe('/fake')
  expect(texts.at(-1)).toEndWith('after')
  a.close()
  b.close()
})
