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
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'

import { fakeForks, fakeSends } from '../adapters/fake.ts'
import { uploaded } from '../client/attach.ts'
import { type Call, copyChat, moveLimits, moveWorkspace } from '../client/move.ts'
import { HostError, type Project, type Session, type SessionEvent, type Workspace } from '../protocol.ts'
import { MAX_LIVE } from './blob.ts'
import { openDb } from './db.ts'
import { git } from './git.ts'
import {
  cleanup,
  servers,
  temp,
  start,
  client,
  waitStatus,
  types,
  chat,
  until,
  commit,
  moveRig,
  dirtyTree,
  readBlob,
  status,
  twoHosts,
  caller,
  PNG,
  sha256,
} from './hostd-harness.ts'
import { shellLimits } from './sessions-turns.ts'

afterEach(cleanup)

test('move: chats carried, source archived with movedTo, full bundle when the target lacks the base', async () => {
  const { a, b } = await twoHosts()
  const { src: other, origin } = await moveRig()
  const dst = await temp()
  await git(dst, ['clone', '-q', origin, '.']) // the same origin
  const pb = await b.call<Project>('project.add', { path: dst })
  writeFileSync(join(other, 'other.txt'), 'x\n')
  await git(other, ['add', '.'])
  await commit(other, 'only in the other origin')
  await git(other, ['push', '-q', 'origin', 'HEAD:refs/heads/main'])
  await git(other, ['fetch', '-q', 'origin'])
  const sa = await chat(a, other, 'worktree')
  // origin drops it again (a force-push): a still takes it for origin's, so its bundle leaves it out; b cannot fetch it
  await git(origin, ['update-ref', 'refs/heads/main', 'refs/heads/main~1'])
  await a.call('session.send', { session: sa.id, text: 'hello' })
  await waitStatus(a, sa.id, 'idle')
  await dirtyTree(sa.workspace.dir)
  await a.call('settings.setHost', { patch: { env: { GH: '${secret:GH_TOKEN}' } } })
  const was = await status(sa.workspace.dir)
  const log: string[] = []
  const r = await moveWorkspace(caller(a, b), 'a', 'b', { workspace: sa.workspace.id, project: pb.id }, (l) =>
    log.push(l),
  )
  if (!('workspace' in r)) throw new Error('diverged')
  expect(r.missingSecrets).toEqual(['GH_TOKEN'])
  expect(log).toContain('b lacks commits the bundle builds on; sending the whole history')
  expect(log).toContain('missing on b: GH_TOKEN')
  expect(await status(r.workspace.dir)).toEqual(was)
  const src = (await a.call<Workspace[]>('workspace.list'))[0]!
  expect(src).toMatchObject({ archivedAt: expect.any(Number), movedTo: { host: 'b', workspace: r.workspace.id } })
  expect(existsSync(sa.workspace.dir)).toBe(false)
  expect((await b.call<Session[]>('session.list')).map((s) => s.movedFrom)).toEqual([{ host: 'a', session: sa.id }])
  expect((await b.call<Workspace[]>('workspace.list')).find((w) => w.id === r.workspace.id)?.label).toBe('hello') // its first chat's, carried
  a.close()
  b.close()
})

// A copy is a move that keeps the source: a new workspace on its own branch there, the one chat up to seq, a forked
// event naming the source host; its first send takes the transcript as text, never a native fork of a session that
// lives on the source machine.
// The copy is a new chat there: b's default permission, b's check of the model (refused: the agent's defaults), only
// the env refs whose secrets b has (the rest reported).
test('copy: one chat up to seq to a new workspace on another host; the source stays; a folder outside git and another origin are refused', async () => {
  const { src, a, b, pb } = await twoHosts()
  await a.call('secret.set', { name: 'ONLY_A', value: 'only-a-1234' })
  // haiku has no effort "bogus": a has no cached listing to check it against, b has
  const sa = await chat(a, src, 'worktree', { model: 'haiku', effort: 'bogus', env: { K: '${secret:ONLY_A}' } })
  await b.call('agent.models', { agent: 'claude', project: pb.id })
  await b.call('settings.setHost', { patch: { agents: { claude: { defaultPermission: 'ask' } } } })
  for (const text of ['one', 'two']) {
    await a.call('session.send', { session: sa.id, text })
    await waitStatus(a, sa.id, 'idle')
  }
  await dirtyTree(sa.workspace.dir)
  const evs = await a.call<SessionEvent[]>('session.events', { session: sa.id, since: 0 })
  const cut = evs.find((e) => e.type === 'turn_end')!.seq // the first turn's end: a native fork would take it
  const named = (await a.call<Session[]>('session.list')).find((s) => s.id === sa.id)!.title
  const r = await copyChat(caller(a, b), 'a', 'b', {
    workspace: sa.workspace.id,
    session: sa.id,
    seq: cut,
    project: pb.id,
  })

  expect(await git(src, ['for-each-ref', 'refs/duckdock-checkpoints/'])).not.toContain(`move-${sa.workspace.id}`)
  expect(r.envDropped).toEqual(['K'])
  expect(r.missingSecrets).toContain('ONLY_A')
  expect(r.session).toMatchObject({ agent: 'claude', permission: 'ask' })
  expect(r.session.model).toBeUndefined()
  expect(r.session.effort).toBeUndefined()
  const there = await b.call<Workspace[]>('workspace.list')
  expect(there.map((w) => w.id)).toEqual([r.session.workspace.id])
  expect(there[0]!.branch).not.toBe(sa.workspace.branch)
  expect(there[0]!.movedFrom).toBeUndefined()
  expect(readFileSync(join(there[0]!.dir, 'local.txt'), 'utf8')).toBe('local\n')
  expect(readFileSync(join(there[0]!.dir, 'new.txt'), 'utf8')).toBe('untracked\n')
  expect((await b.call<Session[]>('session.list')).map((s) => s.id)).toEqual([r.session.id])
  const copied = await b.call<SessionEvent[]>('session.events', { session: r.session.id, since: 0 })
  const kept = evs.filter((e) => e.seq <= cut).map((e) => [e.seq, e.type])
  expect(copied.slice(0, kept.length).map((e) => [e.seq, e.type])).toEqual(kept)
  expect(copied.filter((e) => e.seq > cut).map((e) => e.type)).toEqual(['forked'])
  expect(copied.at(-1)).toMatchObject({
    type: 'forked',
    from: sa.id,
    at: cut,
    agent: 'claude',
    fromHost: 'a',
    title: named,
  })
  expect(copied.some((e) => e.type === 'moved')).toBe(false)

  const home = (await a.call<Workspace[]>('workspace.list')).find((w) => w.id === sa.workspace.id)!
  expect(home.archivedAt).toBeUndefined()
  expect(home.movedTo).toBeUndefined()
  expect(await a.call<SessionEvent[]>('session.events', { session: sa.id, since: 0 })).toEqual(evs)

  fakeForks.calls.length = 0
  await b.call('session.send', { session: r.session.id, text: 'three' }) // stored with its context once it returns
  const u = (await b.call<SessionEvent[]>('session.events', { session: r.session.id, since: 0 })).findLast(
    (e): e is Extract<SessionEvent, { type: 'user' }> => e.type === 'user',
  )!
  expect(u.text).toBe('three')
  expect(u.context).toStartWith('You continue a chat that claude')
  expect(u.native).toBeUndefined()
  expect(fakeForks.calls).toEqual([])

  const elsewhere = await b.call<Project>('project.add', { path: (await moveRig()).src })
  const from = (await a.call<Project[]>('project.list', {})).find((x) => x.id === sa.workspace.projectId)!.origin
  await expect(
    copyChat(caller(a, b), 'a', 'b', { workspace: sa.workspace.id, session: sa.id, seq: cut, project: elsewhere.id }),
  ).rejects.toThrow(
    `project ${elsewhere.name} here is ${elsewhere.approvedOrigin}, not ${from}; pick the project of that origin`,
  )

  const plain = await chat(a, await temp(), 'folder')
  await expect(
    copyChat(caller(a, b), 'a', 'b', { workspace: plain.workspace.id, session: plain.id, seq: 1, project: pb.id }),
  ).rejects.toThrow(`workspace ${plain.workspace.name} is not in git; a copy to another host takes a git repository`)
  a.close()
  b.close()
})

// A copy taken mid-turn, a message waiting at the cut, the source's agent off on the target, a chat that cannot be made.
test('copy: mid-turn up to seq, the source going on; a waiting message closed; another agent; a failed chat rolled back', async () => {
  const { src, a: first, aHostd, b, pb } = await twoHosts()
  const sa = await chat(first, src, 'worktree', { permission: 'ask' })
  // A message waiting for its user, as session.start leaves one, written while a is down.
  first.close()
  await servers.splice(servers.indexOf(aHostd), 1)[0]!.stop()
  const db = openDb(dirname(aHostd.path))
  db.appendEvent(sa.id, { type: 'message', id: 'm1', from: sa.id, fromTitle: 't', workspace: 'w', text: 'later' })
  db.close()
  const a = await client((await start(dirname(aHostd.path))).path)
  await a.call('session.send', { session: sa.id, text: '?pick' }) // a question: the turn stays open
  const evs = await until(async () => {
    const xs = await a.call<SessionEvent[]>('session.events', { session: sa.id, since: 0 })
    return xs.some((e) => e.type === 'question') ? xs : null
  })
  const cut = evs.at(-1)!.seq
  const was = (await a.call<Session[]>('session.list')).find((s) => s.id === sa.id)!
  const o = { workspace: sa.workspace.id, session: sa.id, seq: cut, project: pb.id }

  await b.call('settings.setHost', { patch: { env: { X: '${secret:NOPE}' } } })
  await expect(copyChat(caller(a, b), 'a', 'b', o)).rejects.toThrow(/missing secret NOPE/)
  expect(await b.call<Workspace[]>('workspace.list')).toEqual([])
  await b.call('settings.setHost', { patch: { env: null, agents: { claude: { off: true } } } })

  const r = await copyChat(caller(a, b), 'a', 'b', o)
  expect(r.session.agent).toBe('codex')
  expect(r.session.permission).toBe('bypass') // b's default, not the source's
  const copied = await b.call<SessionEvent[]>('session.events', { session: r.session.id, since: 0 })
  expect(copied.filter((e) => e.seq <= cut).map((e) => [e.seq, e.type])).toEqual(evs.map((e) => [e.seq, e.type]))
  expect(copied.filter((e) => e.seq > cut).map(({ seq: _, ts: __, session: ___, ...e }) => e)).toEqual([
    { type: 'message_resolved', id: 'm1', delivered: false },
    { type: 'forked', from: sa.id, at: cut, agent: 'claude', fromHost: 'a', title: was.title },
  ])
  const now = (await a.call<Session[]>('session.list')).find((s) => s.id === sa.id)!
  expect(now.status).toBe(was.status)
  expect((await a.call<SessionEvent[]>('session.events', { session: sa.id, since: 0 })).slice(0, evs.length)).toEqual(
    evs,
  )
  a.close()
  b.close()
})

test('move: a target dropped mid-upload leaves both sides as they were; a refused archive removes the copy', async () => {
  const { src, a, b, bPath, dst, pb } = await twoHosts()
  const sa = await chat(a, src, 'worktree')
  const w = sa.workspace
  await dirtyTree(w.dir)
  writeFileSync(join(w.dir, 'big.bin'), crypto.getRandomValues(new Uint8Array(3 << 20))) // incompressible: chunks
  const was = await status(w.dir)
  let writes = 0
  const drop = caller(a, b, (host, method) => {
    if (host === 'b' && method === 'blob.write' && ++writes === 2) {
      b.close()
      throw new HostError('disconnected', 'b is disconnected')
    }
  })
  await expect(moveWorkspace(drop, 'a', 'b', { workspace: w.id, project: pb.id })).rejects.toThrow(/disconnected/)
  expect((await a.call<Workspace[]>('workspace.list'))[0]!.archivedAt).toBeUndefined()
  expect(await status(w.dir)).toEqual(was)
  const b2 = await client(bPath)
  expect(await b2.call('workspace.list')).toEqual([])

  // dst has the branch at an ancestor: the import fast-forwards it, and the rollback puts it back.
  await git(dst, ['branch', w.branch!, 'origin/main'])
  const before = (await git(dst, ['rev-parse', w.branch!])).trim()
  const edit = caller(a, b2, (host, method) => {
    if (host === 'a' && method === 'workspace.archive') writeFileSync(join(w.dir, 'new.txt'), 'edited meanwhile\n')
  })
  await expect(moveWorkspace(edit, 'a', 'b', { workspace: w.id, project: pb.id })).rejects.toThrow(
    /a kept the workspace: .*changed since it was exported/,
  )
  expect(await b2.call('workspace.list')).toEqual([])
  expect((await git(dst, ['rev-parse', w.branch!])).trim()).toBe(before)
  // A branch the import created goes with the rollback.
  await git(dst, ['branch', '-D', w.branch!])
  writeFileSync(join(w.dir, 'new.txt'), 'untracked\n')
  await expect(moveWorkspace(edit, 'a', 'b', { workspace: w.id, project: pb.id })).rejects.toThrow(
    /a kept the workspace/,
  )
  expect(await git(dst, ['branch', '--list', w.branch!])).toBe('')
  expect((await a.call<Workspace[]>('workspace.list'))[0]!.archivedAt).toBeUndefined()
  a.close()
  b2.close()
})

test('move: a lost import reply never archives the source; it says whether the target shows a copy', async () => {
  const { src, a, b, pb } = await twoHosts()
  const saved = { ...moveLimits }
  moveLimits.landedMs = 300
  const lost = (after: boolean): Call =>
    (async (host: string, method: string, params: unknown) => {
      if (host !== 'b' || method !== 'workspace.import') return (host === 'a' ? a : b).call(method, params)
      if (after) await b.call(method, params)
      throw new HostError('disconnected', 'b is disconnected')
    }) as Call
  const archived = async (id: string) =>
    (await a.call<Workspace[]>('workspace.list')).find((w) => w.id === id)!.archivedAt
  try {
    const kept = (await chat(a, src, 'worktree')).workspace
    await expect(moveWorkspace(lost(false), 'a', 'b', { workspace: kept.id, project: pb.id })).rejects.toThrow(
      `b did not show ${kept.name} within 0.3 s; check b before retrying`,
    )
    expect(await archived(kept.id)).toBeUndefined()
    const w = (await chat(a, src, 'worktree')).workspace
    await expect(moveWorkspace(lost(true), 'a', 'b', { workspace: w.id, project: pb.id })).rejects.toThrow(
      `b now has a copy of ${w.name}; check it there, then archive it here`,
    )
    expect(await archived(w.id)).toBeUndefined()
    expect((await b.call<Workspace[]>('workspace.list')).map((x) => x.movedFrom)).toEqual([
      { host: 'a', workspace: w.id },
    ])
    // The checks after it: one that never answers is bounded; another error is itself.
    const after = (list: () => Promise<unknown>): Call => {
      let lost = false
      return (async (host: string, method: string, params: unknown) => {
        if (host === 'b' && method === 'workspace.import')
          throw ((lost = true), new HostError('disconnected', 'b is disconnected'))
        if (host === 'b' && method === 'workspace.list' && lost) return list()
        return (host === 'a' ? a : b).call(method, params)
      }) as Call
    }
    await expect(
      moveWorkspace(
        after(() => new Promise(() => {})),
        'a',
        'b',
        { workspace: kept.id, project: pb.id },
      ),
    ).rejects.toThrow(`b did not show ${kept.name} within 0.3 s`)
    await expect(
      moveWorkspace(
        after(async () => {
          throw new Error('b: no such project')
        }),
        'a',
        'b',
        { workspace: kept.id, project: pb.id },
      ),
    ).rejects.toThrow(/^b: no such project$/)
    expect(await archived(kept.id)).toBeUndefined()
  } finally {
    Object.assign(moveLimits, saved)
  }
  a.close()
  b.close()
})

test('move back revives the source: same id and dir, branch fast-forwarded, chat events merged once', async () => {
  const { src, a, b, pb } = await twoHosts()
  const sa = await chat(a, src, 'worktree')
  const wa = sa.workspace
  await a.call('session.send', { session: sa.id, text: 'on a' })
  await waitStatus(a, sa.id, 'idle')
  await dirtyTree(wa.dir)
  const original = await a.call<SessionEvent[]>('session.events', { session: sa.id, since: 0 })
  const there = await moveWorkspace(caller(a, b), 'a', 'b', { workspace: wa.id, project: pb.id })
  if (!('workspace' in there)) throw new Error('diverged')
  const wb = there.workspace
  const sb = (await b.call<Session[]>('session.list'))[0]!
  for (const text of ['on b 1', 'on b 2']) {
    await b.call('session.send', { session: sb.id, text })
    await waitStatus(b, sb.id, 'idle')
  }
  await git(wb.dir, ['add', '-A'])
  await commit(wb.dir, 'committed on b')
  writeFileSync(join(wb.dir, 'after.txt'), 'uncommitted on b\n')
  const onB = await status(wb.dir)
  const headB = (await git(wb.dir, ['rev-parse', 'HEAD'])).trim()
  const evB = await b.call<SessionEvent[]>('session.events', { session: sb.id, since: 0 })
  const pa = (await a.call<Project[]>('project.list'))[0]!

  const back = await moveWorkspace(caller(a, b), 'b', 'a', { workspace: wb.id, project: pa.id })
  if (!('workspace' in back)) throw new Error('diverged')
  expect(back.workspace).toMatchObject({ id: wa.id, dir: wa.dir, revived: true, port: expect.any(Number) })
  expect(back.workspace.archivedAt).toBeUndefined()
  expect(back.workspace.movedTo).toBeUndefined()
  expect((await git(wa.dir, ['rev-parse', 'HEAD'])).trim()).toBe(headB)
  expect(await status(wa.dir)).toEqual(onB)
  expect(await git(src, ['for-each-ref', 'refs/duckdock-checkpoints/archive-*', 'refs/duckdock-move'])).toBe('')
  const chats = await a.call<Session[]>('session.list')
  expect(chats.map((s) => s.id)).toEqual([sa.id])
  expect(chats[0]).toMatchObject({ agentSessionId: null, status: 'idle' })
  const merged = await a.call<SessionEvent[]>('session.events', { session: sa.id, since: 0 })
  const strip = (es: SessionEvent[]) => es.map(({ session: _, ...e }) => e)
  // original + moved (on b) + b's two turns, then moved (back here); every seq once.
  expect(strip(merged.slice(0, -1))).toEqual(strip(evB))
  expect(strip(merged.slice(0, original.length))).toEqual(strip(original))
  expect(types(merged.slice(original.length))).toEqual([
    'moved',
    ...Array(2).fill(types(original).slice(0, 6)).flat(),
    'moved',
  ])
  expect(merged.map((e) => e.seq)).toEqual(merged.map((_, i) => i + 1))
  expect((await b.call<Workspace[]>('workspace.list'))[0]).toMatchObject({
    archivedAt: expect.any(Number),
    movedTo: { host: 'a', workspace: wa.id },
  })
  a.close()
  b.close()
})

test('move while another chat on the source streams events', async () => {
  const { src, a, b, pb } = await twoHosts()
  const busy = await chat(a, src, 'worktree')
  await a.call('session.events', { session: busy.id, since: 0 }) // a gets its live events alongside the blob replies
  const sa = await chat(a, src, 'worktree')
  writeFileSync(join(sa.workspace.dir, 'big.bin'), crypto.getRandomValues(new Uint8Array(6 << 20)))
  let stop = false
  const chatter = (async () => {
    for (let i = 0; !stop; i++) {
      await a.call('session.send', { session: busy.id, text: `${i} ${'y'.repeat(200_000)}` })
      await waitStatus(a, busy.id, 'idle')
    }
  })()
  const r = await moveWorkspace(caller(a, b), 'a', 'b', { workspace: sa.workspace.id, project: pb.id })
  stop = true
  await chatter
  expect('workspace' in r).toBe(true)
  expect(readFileSync(join((r as { workspace: Workspace }).workspace.dir, 'big.bin')).length).toBe(6 << 20)
  // The connection never dropped: every event live, from the first to the stored last. Not against a session.events
  // backlog: that is the newest 4 MB, and a slow move lets the 200 kB sends pass it.
  const last = (await a.call<SessionEvent[]>('session.events', { session: busy.id, since: 0 })).at(-1)!.seq
  expect(a.events(busy.id).map((e) => e.seq)).toEqual(Array.from({ length: last }, (_, i) => i + 1))
  a.close()
  b.close()
})

test("export carries a chat's ${secret:…} env only; literal values stay and are named", async () => {
  const { src } = await moveRig()
  const c = await client((await start(await temp())).path)
  await c.call('secret.set', { name: 'TOK', value: 'tok-value-123' })
  const s = await chat(c, src, 'worktree', { env: { LIT: 'sk-pasted-key-123', REF: 'Bearer ${secret:TOK}' } } as any)
  const r = await c.call('workspace.export', { id: s.workspace.id })
  expect(r.meta).toMatchObject({ envDropped: ['LIT'], secretNames: ['TOK'], lastSeqs: { [s.id]: 0 } })
  const chats = JSON.parse((await readBlob(c, r.chats.token)).toString())
  expect(chats[0].opts.env).toEqual({ REF: 'Bearer ${secret:TOK}' })
  expect(JSON.stringify(chats)).not.toContain('sk-pasted')
  c.close()
})

test('blob.write: a bad first write leaves no file; at most MAX_LIVE blobs at once', async () => {
  const home = await temp()
  const c = await client((await start(home)).path)
  const blobs = () =>
    require('node:fs')
      .readdirSync(join(home, 'tmp'))
      .filter((f: string) => f.startsWith('blob-')).length
  await expect(c.call('blob.write', { offset: 3, data: '' })).rejects.toThrow(/offset 0/)
  await expect(c.call('blob.write', { offset: 0, data: 5 })).rejects.toThrow(/base64/)
  expect(blobs()).toBe(0)
  for (let i = 0; i < MAX_LIVE; i++) await c.call('blob.write', { offset: 0, data: '' })
  await expect(c.call('blob.write', { offset: 0, data: '' })).rejects.toThrow(new RegExp(`${MAX_LIVE} blobs`))
  expect(blobs()).toBe(MAX_LIVE)
  c.close()
})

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
  fakeSends.length = 0
  await send([{ name: 'Волгоград.odt', data: doc }])
  await waitStatus(c, s.id, 'idle')
  const id = `${sha256(Buffer.from('doc')).slice(0, 8)}-Волгоград.odt`
  const user = (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 }))[0]!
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
  expect(ea.output).toBe(`${realpathSync(dir)}\n[p]\n0\n\${secret:TOK}\noops\n`) // no secret in its env, even one the agent gets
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
      `<bash-input>pwd; echo "[$TOK$HK$PLAIN]"; env | grep -c tok-value; echo \${secret:TOK}; echo oops >&2; exit 3</bash-input>\n<bash-stdout>${realpathSync(dir)}\n[p]\n0\n\${secret:TOK}\noops\n</bash-stdout>\n<bash-exit-code>3</bash-exit-code>\n<bash-input>seq 1 5000</bash-input>`,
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
