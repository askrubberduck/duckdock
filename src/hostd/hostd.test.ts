import { Database } from 'bun:sqlite'
import { afterEach, expect, spyOn, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { fake } from '../adapters/fake.ts'
import { DUCK_NAMES } from '../ducks.ts'
import type { FileContent, Project, Session, SessionEvent, Workspace, WorkspaceStatus } from '../protocol.ts'
import { checkpoint, git } from './git.ts'
import { cleanup, commit, temp, repo, start, client, waitStatus, types, chat, until } from './hostd-harness.ts'
import { startServer } from './server.ts'
import { diffLimits } from './sessions-diff.ts'
import { shellLimits, titling } from './sessions-turns.ts'

afterEach(cleanup)

test('worktree session: send, events, diff, second client, restart', async () => {
  const src = await repo()
  const home = await temp()
  const srcHead = (await git(src, ['rev-parse', 'HEAD'])).trim()
  let server = await start(home)
  const c1 = await client(server.path)

  const s = await chat(c1, src, 'worktree')
  expect(s.workspace.dir).toBe(join(home, 'wt', `${realpathSync(src).split('/').pop()}-${s.workspace.name}`))
  expect(s.workspace.branch).toBe(`duckdock/${s.workspace.name}`)
  expect(s.workspace.baseBranch).toBe((await git(src, ['symbolic-ref', '--short', 'HEAD'])).trim()) // the project's branch it was cut from
  expect(await c1.call('session.events', { session: s.id, since: 0 })).toEqual([])

  await c1.call('session.send', { session: s.id, text: 'hello' })
  await waitStatus(c1, s.id, 'idle')
  const all = await c1.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  expect(types(all)).toEqual(['user', 'turn_start', 'assistant_text', 'tool_call', 'tool_result', 'turn_end'])
  expect(all.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6])
  expect(all.at(-1)).toMatchObject({
    type: 'turn_end',
    turn: 1,
    costUsd: 0.01,
    diffstat: [{ path: 'fake.txt', added: 1, removed: 0 }],
  })
  expect(c1.events(s.id)).toEqual(all) // live notifications match the log

  const diff = await c1.call('workspace.diff', { id: s.workspace.id, sessionId: s.id })
  expect(diff.patch).toContain('+hello')
  expect(diff.stat).toEqual([{ path: 'fake.txt', added: 1, removed: 0, revertable: false }]) // a branch view says what reverts (untracked: not)
  expect((await c1.call('workspace.diff', { id: s.workspace.id, sessionId: s.id, turn: 1 })).stat).toEqual([
    { path: 'fake.txt', added: 1, removed: 0 },
  ])

  const c2 = await client(server.path)
  expect(await c2.call('session.events', { session: s.id, since: 6 })).toEqual([])
  await c2.call('session.send', { session: s.id, text: 'again' })
  await waitStatus(c2, s.id, 'idle')
  const fresh = await c2.call<SessionEvent[]>('session.events', { session: s.id, since: 6 })
  expect(fresh[0]!.seq).toBe(7)
  expect(types(fresh)).toEqual(['user', 'turn_start', 'assistant_text', 'tool_call', 'tool_result', 'turn_end'])
  expect(c2.events(s.id)).toEqual(fresh)
  expect(c2.notes.some((n) => n.method === 'session' && n.params.status === 'working')).toBe(true)
  expect((await c1.call('workspace.diff', { id: s.workspace.id, sessionId: s.id, turn: 2 })).patch).toContain('+again')
  expect((await git(src, ['rev-parse', 'HEAD'])).trim()).toBe(srcHead)

  c1.close()
  c2.close()
  await server.stop()
  server = await start(home)
  const c3 = await client(server.path)
  const after = (await c3.call<Session[]>('session.list'))[0]!
  expect(after).toMatchObject({
    id: s.id,
    status: 'idle',
    lastSeq: 12,
    agentSessionId: expect.stringMatching(/^fake-/),
  })
  expect(await c3.call('session.events', { session: s.id, since: 0 })).toEqual([...all, ...fresh])
  c3.close()
})

test('second hostd on the same home refuses to start', async () => {
  const home = await temp()
  await start(home)
  expect(await startServer(home, () => fake)).toBeNull()
})

// A start queues a diff of every workspace; a stop before it runs must not leave it to read the closed DB.
test('a stopped hostd reads its DB no more: the diffs its start queued are dropped', async () => {
  const home = await temp()
  const first = await start(home)
  const c = await client(first.path)
  const p = await c.call<Project>('project.add', { path: await repo() })
  await c.call('workspace.create', { project: p.id, mode: 'worktree' })
  c.close()
  await first.stop()
  const was = diffLimits.delayMs
  diffLimits.delayMs = 50
  const query = spyOn(Database.prototype, 'query')
  try {
    const s = (await startServer(home, () => fake))!
    await s.stop()
    query.mockClear()
    await Bun.sleep(100) // past the diff timer (diffLimits.delayMs, 50 ms)
    expect(query).not.toHaveBeenCalled()
  } finally {
    query.mockRestore()
    diffLimits.delayMs = was
  }
})

test('project.order: the listed projects take their index as rank, the rest none; a restart keeps them', async () => {
  const home = await temp()
  const first = await start(home)
  const c = await client(first.path)
  const [a, b, d] = [
    await c.call<Project>('project.add', { path: await temp() }),
    await c.call<Project>('project.add', { path: await temp() }),
    await c.call<Project>('project.add', { path: await temp() }),
  ]
  await expect(c.call('project.order', { ids: [b.id, 'nope'] })).rejects.toThrow('nope')
  await c.call('project.order', { ids: [d.id, a.id] })
  c.close()
  await first.stop()
  const c2 = await client((await start(home)).path)
  const ranks = (await c2.call<Project[]>('project.list')).map((p) => [p.id, p.rank])
  expect(ranks).toEqual([
    [a.id, 1],
    [b.id, undefined],
    [d.id, 0],
  ])
})

test('start clears temp indexes a killed hostd left in <home>/tmp', async () => {
  const home = await temp()
  mkdirSync(join(home, 'tmp', 'index-stale'), { recursive: true })
  await start(home)
  expect(existsSync(join(home, 'tmp'))).toBe(true)
  expect(existsSync(join(home, 'tmp', 'index-stale'))).toBe(false)
})

test('folder workspace: branch is the one checked out in the project dir, refreshed by list and status; none outside git', async () => {
  const src = await repo()
  await git(src, ['checkout', '-qb', 'trunk'])
  const plain = await temp()
  const server = await start(await temp())
  const c = await client(server.path)
  const g = await c.call<Project>('project.add', { path: src })
  const f = await c.call<Workspace>('workspace.create', { project: g.id, mode: 'folder' })
  expect(f).toMatchObject({ mode: 'folder', branch: 'trunk' })
  const p = await c.call<Project>('project.add', { path: plain })
  expect(await c.call<Workspace>('workspace.create', { project: p.id, mode: 'folder' })).toMatchObject({
    mode: 'folder',
    branch: null,
  })

  await git(src, ['switch', '-qc', 'other'])
  expect((await c.call<Workspace[]>('workspace.list', { project: g.id }))[0]!.branch).toBe('other')
  await git(src, ['switch', '-q', 'trunk'])
  expect((await c.call<WorkspaceStatus>('workspace.status', { id: f.id })).branch).toBe('trunk')
  const branches = () =>
    c.notes.filter((n) => n.method === 'workspace' && n.params.id === f.id).map((n) => n.params.branch)
  await until(() => branches().length >= 3)
  expect(branches()).toEqual(['trunk', 'other', 'trunk']) // create, list, status
  c.close()
})

test("a folder's status measures its branch from where it left the default one, not from its creation-time HEAD", async () => {
  const src = await repo()
  await git(src, ['branch', '-m', 'main'])
  await git(src, ['tag', 'main']) // stays at init: a short "main" would resolve to it
  const server = await start(await temp())
  const c = await client(server.path)
  const folder = async (dir: string) =>
    (
      await c.call<Workspace>('workspace.create', {
        project: (await c.call<Project>('project.add', { path: dir })).id,
        mode: 'folder',
      })
    ).id
  const status = (id: string) => c.call<WorkspaceStatus>('workspace.status', { id })
  const f = await folder(src)
  await commit(src, 'on main', '--allow-empty')
  expect(await status(f)).toMatchObject({ branch: 'main', baseBranch: null, baseSha: null, ahead: null, behind: null })
  const fork = (await git(src, ['rev-parse', 'refs/heads/main'])).trim()
  await git(src, ['switch', '-qc', 'feature'])
  await commit(src, 'on feature', '--allow-empty')
  expect(await status(f)).toMatchObject({ branch: 'feature', baseSha: fork, ahead: 1, behind: 0 })
  await git(src, ['switch', '-q', '--detach'])
  expect(await status(f)).toMatchObject({ branch: null, baseBranch: 'main', baseSha: fork, ahead: 1, behind: 0 }) // detached (mid-rebase): still measured
  await git(src, ['switch', '-q', 'feature'])

  // A clone's default is origin/HEAD (here origin/feature), over a local main.
  const clone = await temp()
  await git(clone, ['clone', '-q', src, '.'])
  await git(clone, ['switch', '-qc', 'main', 'origin/main'])
  expect(await status(await folder(clone))).toMatchObject({
    branch: 'main',
    baseBranch: 'feature',
    baseSha: fork,
    ahead: 0,
    behind: 1,
  })
  expect(await status(await folder(await temp()))).toMatchObject({
    branch: null,
    baseSha: null,
    ahead: null,
    dirty: null,
  })
  c.close()
})

test("a worktree's own base is live: its branch reset onto a newer main has no changes and is 0/0", async () => {
  const src = await repo()
  await git(src, ['branch', '-m', 'main'])
  const c = await client((await start(await temp())).path)
  const w = await c.call<Workspace>('workspace.create', {
    project: (await c.call<Project>('project.add', { path: src })).id,
    mode: 'worktree',
  })
  for (const m of ['a', 'b']) await commit(src, m, '--allow-empty')
  const main = (await git(src, ['rev-parse', 'main'])).trim()
  await git(w.dir, ['reset', '-q', '--hard', 'main'])
  const d = await c.call('workspace.diff', { id: w.id })
  expect([d.stat, d.commits, d.at?.base]).toEqual([[], [], main])
  expect(await c.call<WorkspaceStatus>('workspace.status', { id: w.id })).toMatchObject({
    baseBranch: 'main',
    baseSha: main,
    ahead: 0,
    behind: 0,
  })
  c.close()
})

test('a worktree cut from a local main with unpushed commits does not count them as its own', async () => {
  const src = await repo()
  await git(src, ['branch', '-m', 'main'])
  const clone = await temp()
  await git(clone, ['clone', '-q', src, '.'])
  for (const m of ['a', 'b']) await commit(clone, m, '--allow-empty')
  const c = await client((await start(await temp())).path)
  const w = await c.call<Workspace>('workspace.create', {
    project: (await c.call<Project>('project.add', { path: clone })).id,
    mode: 'worktree',
  })
  expect(w.baseBranch).toBe('main')
  const d = await c.call('workspace.diff', { id: w.id })
  expect([d.stat, d.commits]).toEqual([[], []])
  expect(await c.call<WorkspaceStatus>('workspace.status', { id: w.id })).toMatchObject({
    baseBranch: 'main',
    ahead: 0,
    behind: 0,
  })
  c.close()
})

test('folder outside git: works, checkpoints skipped', async () => {
  const dir = await temp()
  const server = await start(await temp())
  const c = await client(server.path)
  const s = await chat(c, dir, 'folder', { agent: 'codex', prompt: 'plain' })
  expect(s.workspace).toMatchObject({ mode: 'folder', dir: realpathSync(dir), baseBranch: null, branch: null })
  await waitStatus(c, s.id, 'idle')
  const es = await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  expect(types(es)).toEqual(['user', 'turn_start', 'assistant_text', 'tool_call', 'tool_result', 'turn_end'])
  expect(es.at(-1)).not.toHaveProperty('diffstat')
  expect(readFileSync(join(dir, 'fake.txt'), 'utf8')).toBe('plain\n')
  expect(await c.call('workspace.diff', { id: s.workspace.id, sessionId: s.id })).toEqual({
    patch: '',
    stat: [],
    commits: [],
  })
  c.close()
})

test('approval flow; restart while waiting keeps it waiting, answered to the resumed agent', async () => {
  const dir = await repo()
  const home = await temp()
  let server = await start(home)
  const c = await client(server.path)
  const s = await chat(c, dir, 'folder', { permission: 'ask' })
  await c.call('session.events', { session: s.id, since: 0 })

  await c.call('session.send', { session: s.id, text: 'one' })
  await waitStatus(c, s.id, 'needs-approval')
  const req = c.events(s.id).find((e) => e.type === 'approval_request')!
  expect(existsSync(join(dir, 'fake.txt'))).toBe(false)
  await c.call('session.approve', { session: s.id, id: (req as any).id, decision: 'allow' })
  await waitStatus(c, s.id, 'idle')
  expect(types(c.events(s.id))).toEqual([
    'user',
    'turn_start',
    'assistant_text',
    'tool_call',
    'approval_request',
    'approval_resolved',
    'tool_result',
    'turn_end',
  ])
  expect((await c.call('workspace.diff', { id: s.workspace.id, sessionId: s.id })).stat).toEqual([
    { path: 'fake.txt', added: 1, removed: 0, revertable: false },
  ]) // untracked
  // a folder shows what is not committed: once committed, nothing (not every commit since the chat began)
  ;(await git(dir, ['add', 'fake.txt']), await git(dir, ['commit', '-qm', 'fake']))
  expect((await c.call('workspace.diff', { id: s.workspace.id, sessionId: s.id })).stat).toEqual([])
  expect((await c.call('workspace.diff', { id: s.workspace.id })).stat).toEqual([])

  await expect(c.call('session.approve', { session: s.id, id: (req as any).id, decision: 'allow' })).rejects.toThrow(
    /no pending approval/,
  )
  await c.call('session.send', { session: s.id, text: 'two' })
  await waitStatus(c, s.id, 'needs-approval')
  const req2 = c.events(s.id).findLast((e) => e.type === 'approval_request')!
  c.close()
  await server.stop()
  server = await start(home)
  const c2 = await client(server.path)
  // still waiting, its call dead: the answer goes to the resumed agent as a message, after the cut turn's end
  const back = (await c2.call<Session[]>('session.list'))[0]!
  expect([back.status, back.approval?.id]).toEqual(['needs-approval', (req2 as any).id])
  const was = await c2.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  expect(was.at(-1)).toMatchObject({ type: 'approval_request' })
  await c2.call('session.approve', { session: s.id, id: (req2 as any).id, decision: 'allow' })
  await waitStatus(c2, s.id, 'needs-approval') // the fake asks again
  const now = (await c2.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).slice(was.length)
  expect(types(now)).toEqual([
    'approval_resolved', // the cut turn goes on: hostd's note reaches the agent, not the transcript
    'assistant_text',
    'tool_call',
    'approval_request',
  ])
  c2.close()
})

test('context: kept on the session across restarts; compact refused before context, while working, released; commands listed unless released', async () => {
  const dir = await repo()
  const home = await temp()
  let server = await start(home)
  const c = await client(server.path)
  const s = await chat(c, dir, 'folder', { permission: 'ask' })
  await expect(c.call('session.compact', { session: s.id })).rejects.toThrow(/no context/)
  await c.call('session.send', { session: s.id, text: 'one' })
  await waitStatus(c, s.id, 'needs-approval')
  await expect(c.call('session.compact', { session: s.id })).rejects.toThrow(/needs-approval; compact it when idle/)
  const req = (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).find(
    (e) => e.type === 'approval_request',
  )!
  await c.call('session.approve', { session: s.id, id: (req as any).id, decision: 'allow' })
  const idle = await waitStatus(c, s.id, 'idle')
  expect(idle.context).toEqual({ used: 1000, window: 200_000, compactAt: 180_000 })

  await c.call('session.compact', { session: s.id })
  await waitStatus(c, s.id, 'idle')
  const evs = await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  expect(evs.slice(-3).map((e) => [e.type, (e as any).text])).toEqual([
    ['user', '/compact'],
    ['turn_start', undefined],
    ['turn_end', undefined],
  ])
  expect((await c.call<Session[]>('session.list'))[0]!.context?.used).toBe(100)

  c.close()
  await server.stop()
  server = await start(home)
  const c2 = await client(server.path)
  expect((await c2.call<Session[]>('session.list'))[0]!.context?.used).toBe(100)
  expect(await c2.call('session.commands', { session: s.id })).toEqual({
    commands: [{ name: 'fake', description: 'a fake command' }],
  })
  await c2.call('session.release', { session: s.id })
  await expect(c2.call('session.compact', { session: s.id })).rejects.toThrow(/released/)
  expect(await c2.call('session.commands', { session: s.id })).toEqual({ commands: [] })
  c2.close()
})

test('every cut hostd makes leaves no part of a secret: tool output, thinking, errors, shell and task tails, handoff', async () => {
  const dir = await temp()
  const server = await start(await temp())
  const c = await client(server.path)
  // and a second secret that is a piece of the first: replacing it changes the length inside the first
  const K = 'Zq7w-0123456789-mnbvcxlkjh'
  const leak = (x: string) =>
    Array.from({ length: K.length - 5 }, (_, i) => K.slice(i, i + 6)).find((f) => x.includes(f)) ?? null
  const s = await chat(c, dir, 'folder')
  // sent before K is a secret: stored as is, and the fork's context below cuts its transcript entry (4000) inside K
  await c.call('session.send', { session: s.id, text: `${'x'.repeat(3990)}${K} after` })
  await waitStatus(c, s.id, 'idle')
  await c.call('secret.set', { name: 'K', value: K })
  await c.call('secret.set', { name: 'PREFIX_TOKEN', value: K.slice(1, 9) })
  const events = (id: string) => c.call<SessionEvent[]>('session.events', { session: id, since: 0 })
  const cut: Record<string, string> = {}

  await c.call('session.send', { session: s.id, text: `!long ${K}` }) // K starts 10 characters before TEXT_CAP
  await waitStatus(c, s.id, 'idle')
  const evs = await events(s.id)
  cut.thinking = (evs.findLast((e) => e.type === 'thinking') as any).text
  cut.toolOutput = (evs.findLast((e) => e.type === 'tool_result' && e.id.endsWith('l')) as any).output
  cut.error = (evs.findLast((e) => e.type === 'error') as any).message

  // the 16 KB tail starts right after K; read a secret's length early, the read starts 1 character into K, its
  // rest holding PREFIX_TOKEN
  const out = join(dir, 'bg.log')
  writeFileSync(out, `${'a'.repeat(100)}${K}${'y'.repeat((16 << 10) + 1)}`)
  await c.call('session.send', { session: s.id, text: `!bg ${out}` })
  await waitStatus(c, s.id, 'idle')
  const task = (await c.call<Session[]>('session.list')).find((x) => x.id === s.id)!.tasks!.at(-1)!.id
  cut.taskTail = (await c.call<{ text: string }>('session.taskOutput', { session: s.id, task })).text

  const keep = shellLimits.keep
  shellLimits.keep = 100
  try {
    // the kept 100 start 1 character into K
    const { id } = await c.call<{ id: string }>('session.shell', {
      session: s.id,
      command: `printf '${K}%0${101 - K.length}d' 0`,
    })
    for (let i = 0; i < 100 && !cut.shell; i++) {
      const end = (await events(s.id)).find((e) => e.type === 'shell_end' && e.id === id) as any
      if (end) cut.shell = end.output
      else await Bun.sleep(50)
    }
  } finally {
    shellLimits.keep = keep
  }

  // a fork's first send, to another agent: its context
  const last = (await c.call<Session[]>('session.list')).find((x) => x.id === s.id)!.lastSeq
  const h = await c.call<Session>('session.fork', { session: s.id, seq: last })
  await c.call('session.configure', { session: h.id, agent: 'codex', permission: 'bypass' })
  await c.call('session.send', { session: h.id, text: 'go on' })
  await waitStatus(c, h.id, 'idle')
  const first = (await events(h.id)).findLast((e) => e.type === 'user')
  cut.handoff = first?.type === 'user' ? (first.context ?? '') : ''

  expect(Object.keys(cut)).toEqual(['thinking', 'toolOutput', 'error', 'taskTail', 'shell', 'handoff'])
  expect(Object.fromEntries(Object.entries(cut).map(([k, v]) => [k, leak(v)]))).toEqual(
    Object.fromEntries(Object.keys(cut).map((k) => [k, null])),
  )
  expect([cut.thinking!, cut.toolOutput!, cut.error!].every((x) => x.endsWith('${secret:K…'))).toBe(true) // cut after redaction, through the placeholder
  expect(cut.taskTail!.endsWith('yyy') && cut.shell!.endsWith('000')).toBe(true)
  c.close()
}, 30_000) // four turns, a shell and a fork's first turn in a row: past the default 15 s under load (DD-182)

test("background tasks: an output path in duckdock's own home is refused, also through a link", async () => {
  const dir = await temp(),
    home = await temp()
  const server = await start(home)
  const c = await client(server.path)
  writeFileSync(join(home, 'secrets.json'), '{"K":{"value":"short-secret","updatedAt":1}}')
  symlinkSync(join(home, 'secrets.json'), join(dir, 'link'))
  const s = await chat(c, dir, 'folder')
  for (const [i, out] of [join(home, 'secrets.json'), join(dir, 'link')].entries()) {
    await c.call('session.send', { session: s.id, text: `!bg ${out}` })
    await waitStatus(c, s.id, 'idle')
    await expect(c.call('session.taskOutput', { session: s.id, task: `bg${i + 1}` })).rejects.toThrow(/own files/)
  }
  c.close()
})

test('background tasks: listed on the session, output tail capped, stop by id only', async () => {
  const dir = await temp()
  const server = await start(await temp())
  const c = await client(server.path)
  const s = await chat(c, dir, 'folder')
  const out = join(dir, 'bg.log')
  writeFileSync(out, `${'x'.repeat(3620)}é${'y'.repeat(16_378)}tail\n`) // 20005 bytes: the 16 KB tail starts inside é
  await expect(c.call('session.taskOutput', { session: s.id, task: 'bg1' })).rejects.toThrow(/no task bg1/)
  await c.call('session.send', { session: s.id, text: `!bg ${out}` })
  await waitStatus(c, s.id, 'idle')
  expect((await c.call<Session[]>('session.list'))[0]!.tasks).toEqual([
    { id: 'bg1', kind: 'bash', description: 'fake bg', status: 'running', startedAt: 1 },
  ])
  const r = await c.call<{ text: string; truncated: boolean }>('session.taskOutput', { session: s.id, task: 'bg1' })
  expect([Buffer.byteLength(r.text), r.truncated, r.text.endsWith('tail\n'), r.text.startsWith('yyy')]).toEqual([
    (16 << 10) - 1,
    true,
    true,
    true,
  ])
  await expect(c.call('session.taskOutput', { session: s.id, task: out })).rejects.toThrow(/no task/) // never a path
  await expect(c.call('session.stopTask', { session: s.id, task: 'nope' })).rejects.toThrow(/no running task/)
  await c.call('session.stopTask', { session: s.id, task: 'bg1' })
  expect((await c.call<Session[]>('session.list'))[0]!.tasks?.[0]?.status).toBe('stopped')
  await expect(c.call('session.stopTask', { session: s.id, task: 'bg1' })).rejects.toThrow(/no running task/)
  // An ended task's output moved (claude's task_notification): its outputRev tells the clients to read again.
  const moved = join(dir, 'bg.final')
  writeFileSync(moved, 'final\n')
  await c.call('session.send', { session: s.id, text: `!bgmove bg1 ${moved}` })
  await waitStatus(c, s.id, 'idle')
  expect((await c.call<Session[]>('session.list'))[0]!.tasks?.[0]?.outputRev).toBe(1)
  expect((await c.call<{ text: string }>('session.taskOutput', { session: s.id, task: 'bg1' })).text).toBe('final\n')
  // A task still running when the agent goes dies with it.
  await c.call('session.send', { session: s.id, text: `!bg ${out}` })
  await waitStatus(c, s.id, 'idle')
  expect((await c.call<Session[]>('session.list'))[0]!.tasks?.find((x) => x.id === 'bg3')?.status).toBe('running')
  await c.call('session.send', { session: s.id, text: '!exit' })
  await waitStatus(c, s.id, 'error')
  expect((await c.call<Session[]>('session.list'))[0]!.tasks?.find((x) => x.id === 'bg3')).toMatchObject({
    status: 'stopped',
    endedAt: expect.any(Number),
  })
  c.close()
})

// An agent task's output is its transcript: the popup shows it as a chat, no JSON, no hook lines, still redacted.
test("background tasks: an agent's output reads as its chat", async () => {
  const dir = await temp()
  const server = await start(await temp())
  const c = await client(server.path)
  const s = await chat(c, dir, 'folder')
  const K = 'Zq7w-agent-secret-0123456789'
  await c.call('secret.set', { name: 'K', value: K })
  const out = join(dir, 'agent.jsonl')
  const fixture = readFileSync(join(import.meta.dir, '../adapters/fixtures/claude-subagent.jsonl'), 'utf8')
  writeFileSync(out, fixture.replace('runs every render.', `runs every render. ${K}`))
  await c.call('session.send', { session: s.id, text: `!bgagent ${out}` })
  await waitStatus(c, s.id, 'idle')
  const r = await c.call<{ text: string }>('session.taskOutput', { session: s.id, task: 'bg1' })
  expect(r.text.split('\n').slice(0, 4)).toEqual([
    '> Find why the app freezes on open',
    'Looking at the render loop.',
    '[Bash] grep -rn useEffect src/app',
    '[Read] src/app/main.tsx',
  ])
  expect(r.text).toContain('runs every render. ${secret:K}')
  expect([r.text.includes(K), r.text.includes('{"'), r.text.includes('hook')]).toEqual([false, false, false])
  c.close()
})

test('release, reclaim, remove', async () => {
  const src = await repo()
  const server = await start(await temp())
  const c = await client(server.path)
  const s = await chat(c, src, 'worktree', { prompt: 'x' })
  await waitStatus(c, s.id, 'idle')
  const r = await c.call('session.release', { session: s.id })
  expect(r).toEqual({
    agentSessionId: expect.stringMatching(/^fake-/),
    dir: s.workspace.dir,
    exe: Bun.which('claude') ?? undefined,
  })
  await expect(c.call('session.send', { session: s.id, text: 'no' })).rejects.toThrow(/released/)
  await c.call('session.reclaim', { session: s.id })
  expect((await c.call<Session[]>('session.list'))[0]!.agentSessionId).toBe(r.agentSessionId)
  const refs = () =>
    git(src, ['for-each-ref', '--format=%(refname)', 'refs/duckdock-checkpoints/', `refs/heads/duckdock/`])
  expect(await refs()).toContain(`refs/heads/duckdock/${s.workspace.name}`)
  expect(await refs()).toContain(`refs/duckdock-checkpoints/${s.id}-1-end`)
  await c.call('session.remove', { session: s.id })
  expect(await c.call('session.list')).toEqual([])
  // The chat is gone, the workspace stays.
  expect(existsSync(s.workspace.dir)).toBe(true)
  expect(await refs()).toBe(`refs/heads/duckdock/${s.workspace.name}\n`)
  c.close()
})

test('remove folder session drops its checkpoints only', async () => {
  const dir = await repo()
  const server = await start(await temp())
  const c = await client(server.path)
  const s = await chat(c, dir, 'folder', { prompt: 'x' })
  await waitStatus(c, s.id, 'idle')
  await checkpoint(dir, 'other-1-end', tmpdir())
  const branch = (await git(dir, ['branch', '--show-current'])).trim()
  expect(await git(dir, ['for-each-ref', '--format=%(refname)', 'refs/duckdock-checkpoints/'])).toContain(
    `${s.id}-1-end`,
  )
  await c.call('session.remove', { session: s.id })
  expect(await git(dir, ['for-each-ref', '--format=%(refname)', 'refs/duckdock-checkpoints/'])).toBe(
    'refs/duckdock-checkpoints/other-1-end\n',
  )
  expect((await git(dir, ['branch', '--show-current'])).trim()).toBe(branch)
  expect(readFileSync(join(dir, 'fake.txt'), 'utf8')).toBe('x\n')
  c.close()
})

test('checkpoint leaves HEAD, index and files alone; captures untracked; skips busy repo', async () => {
  const d = await repo()
  writeFileSync(join(d, 'README.md'), 'changed\n')
  writeFileSync(join(d, 'staged.txt'), 's\n')
  await git(d, ['add', 'staged.txt'])
  writeFileSync(join(d, 'new.txt'), 'untracked\n')
  writeFileSync(join(d, '.gitignore'), 'ignored.txt\n')
  writeFileSync(join(d, 'ignored.txt'), 'no\n')
  const state = () =>
    Promise.all([git(d, ['status', '--porcelain']), git(d, ['rev-parse', 'HEAD']), git(d, ['diff', '--cached'])])
  const before = await state()

  const commit = await checkpoint(d, 'abcd-1-start', tmpdir())
  expect(commit).toMatch(/^[0-9a-f]{40}$/)
  expect(await state()).toEqual(before)
  expect(readFileSync(join(d, 'README.md'), 'utf8')).toBe('changed\n')
  const ref = 'refs/duckdock-checkpoints/abcd-1-start'
  expect(await git(d, ['show', `${ref}:new.txt`])).toBe('untracked\n')
  expect(await git(d, ['show', `${ref}:README.md`])).toBe('changed\n')
  await expect(git(d, ['show', `${ref}:ignored.txt`])).rejects.toThrow()

  writeFileSync(join(d, '.git', 'MERGE_HEAD'), before[1])
  expect(await checkpoint(d, 'abcd-1-end', tmpdir())).toBeNull()
})

test('error is logged and turn continues; exit marks error and next send resumes; remove notifies', async () => {
  const home = await temp()
  const dir = await temp()
  await start(home)
  const c = await client(join(home, 'hostd.sock'))
  const s = await chat(c, dir, 'folder')

  await c.call('session.send', { session: s.id, text: '!error' })
  await waitStatus(c, s.id, 'idle')
  expect(readFileSync(join(dir, 'fake.txt'), 'utf8')).toBe('!error\n')

  await c.call('session.send', { session: s.id, text: '!exit' })
  await waitStatus(c, s.id, 'error')
  await c.call('session.send', { session: s.id, text: 'after' })
  await waitStatus(c, s.id, 'idle')
  expect(readFileSync(join(dir, 'fake.txt'), 'utf8')).toBe('!error\nafter\n')

  await c.call('session.remove', { session: s.id })
  await until(() => c.notes.some((n) => n.method === 'removed' && n.params.session === s.id))
  c.close()
})

test('projects: git and non-git add, idempotent add, folder workspace limit, remove guard', async () => {
  const src = await repo()
  const plain = await temp()
  const server = await start(await temp())
  const c = await client(server.path)
  await expect(c.call('project.add', { path: join(plain, 'nope') })).rejects.toThrow(/no such directory/)

  const g = await c.call<Project>('project.add', { path: src })
  expect(g).toMatchObject({ path: realpathSync(src), name: realpathSync(src).split('/').pop(), git: true })
  expect(await c.call<Project>('project.add', { path: src + '/.' })).toEqual(g)
  const p = await c.call<Project>('project.add', { path: plain })
  expect(p.git).toBe(false)
  expect((await c.call<Project[]>('project.list')).map((x) => x.id)).toEqual([g.id, p.id]) // listed with zero workspaces

  await expect(c.call('workspace.create', { project: p.id, mode: 'worktree' })).rejects.toThrow(/not a git repo/)
  const f = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'folder' })
  expect(f).toMatchObject({ projectId: p.id, dir: realpathSync(plain), mode: 'folder', baseBranch: null })
  await expect(c.call('workspace.create', { project: p.id, mode: 'folder' })).rejects.toThrow(
    /already has a folder workspace/,
  )
  await expect(c.call('workspace.create', { project: g.id, mode: 'worktree', branch: '--force' })).rejects.toThrow(
    /invalid branch/,
  )
  await expect(c.call('workspace.create', { project: g.id, mode: 'worktree', branch: 'a..b' })).rejects.toThrow(
    /invalid branch/,
  )
  const w1 = await c.call<Workspace>('workspace.create', { project: g.id, mode: 'worktree', name: 'feat' })
  expect(w1).toMatchObject({ name: 'feat', branch: 'duckdock/feat', mode: 'worktree' })
  await c.call<Workspace>('workspace.create', { project: g.id, mode: 'folder' })
  expect((await c.call<Workspace[]>('workspace.list', { project: g.id })).length).toBe(2)
  expect((await c.call<Workspace[]>('workspace.list')).length).toBe(3)

  await expect(c.call('project.remove', { id: g.id })).rejects.toThrow(/workspace/)
  await c.call('project.remove', { id: g.id, force: true })
  expect(existsSync(w1.dir)).toBe(false)
  expect(existsSync(src)).toBe(true) // folder workspace never deletes its dir
  expect(await git(src, ['branch', '--list', 'duckdock/*'])).toBe('')
  expect((await c.call<Project[]>('project.list')).map((x) => x.id)).toEqual([p.id])
  expect((await c.call<Workspace[]>('workspace.list')).map((x) => x.id)).toEqual([f.id])
  await until(() =>
    ['project', 'workspace', 'workspaceRemoved', 'projectRemoved'].every((m) => c.notes.some((n) => n.method === m)),
  )
  c.close()
})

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
  process.env.HOME = d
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
    process.env.HOME = home
  }
  c.close()
})

test('a dot-named repo (.github) adds and gets a visible worktree dir', async () => {
  const r = join(await temp(), '.github')
  mkdirSync(r)
  await git(r, ['init', '-q'])
  await commit(r, 'init', '--allow-empty')
  const home = await temp()
  const c = await client((await start(home)).path)
  const p = await c.call<Project>('project.add', { path: r })
  expect([p.name, p.git]).toEqual(['.github', true])
  const w = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
  expect(w.dir).toBe(join(home, 'wt', `github-${w.name}`))
  expect(w.branch).not.toContain('.github')
  expect(existsSync(join(w.dir, '.git'))).toBe(true)
  c.close()
})

test("a chat's title is its prompt's first line, spaces collapsed", async () => {
  const server = await start(await temp())
  const c = await client(server.path)
  const s = await chat(c, await temp(), 'folder', {
    agent: 'codex',
    permission: 'ask',
    prompt: '\n  fix   the\tbuild \nthen the rest',
  })
  expect(s.title).toBe('fix the build')
  c.close()
})

test("an untitled chat takes its first message's line, a default-named workspace its first chat's; renames win", async () => {
  const src = await repo()
  const server = await start(await temp())
  const c = await client(server.path)
  const s = await chat(c, src, 'worktree')
  expect(s.title).toBe(s.workspace.name)
  expect(s.workspace.label).toBeUndefined()
  const get = async (id: string) => (await c.call<Session[]>('session.list')).find((x) => x.id === id)!
  const send = async (id: string, text: string) => (
    await c.call('session.send', { session: id, text }),
    waitStatus(c, id, 'idle')
  )
  await send(s.id, '\n  fix the\tlogin redirect \nthen the rest')
  expect((await get(s.id)).title).toBe('fix the login redirect')
  expect((await get(s.id)).workspace.label).toBe('fix the login redirect')
  expect(
    c.notes.some((n) => n.method === 'session' && n.params.id === s.id && n.params.title === 'fix the login redirect'),
  ).toBe(true)
  expect(
    c.notes.some(
      (n) => n.method === 'workspace' && n.params.id === s.workspace.id && n.params.label === 'fix the login redirect',
    ),
  ).toBe(true)
  await send(s.id, 'something else')
  expect((await get(s.id)).title).toBe('fix the login redirect')

  // A secret in the first message is redacted in the stored event and the title.
  await c.call('settings.setHost', { patch: { env: { GH: '${secret:GH_TOKEN}' } } })
  await c.call('secret.set', { name: 'GH_TOKEN', value: 'ghp_sekrit123' })
  const sx = await c.call<Session>('session.create', {
    workspace: (await c.call<Workspace>('workspace.create', { project: s.workspace.projectId, mode: 'worktree' })).id,
    agent: 'claude',
    permission: 'bypass',
  })
  await send(sx.id, 'push with ghp_sekrit123 now')
  expect((await get(sx.id)).title).toBe('push with ${secret:GH_TOKEN} now')
  expect(
    (await c.call<SessionEvent[]>('session.events', { session: sx.id, since: 0 })).find((e) => e.type === 'user'),
  ).toMatchObject({ text: 'push with ${secret:GH_TOKEN} now' })
  // Rotated while its agent runs: the agent restarts with the new value at the next send; the old one stays redacted
  // for the chat (GH_TOKEN:0); deleted: sends still go.
  await c.call('secret.set', { name: 'GH_TOKEN', value: 'ghp_rotated456' })
  await send(sx.id, 'old ghp_sekrit123 new ghp_rotated456')
  const texts = async () =>
    (await c.call<SessionEvent[]>('session.events', { session: sx.id, since: 0 })).flatMap((e) =>
      'text' in e ? [e.text] : [],
    )
  expect((await texts()).slice(-2)).toEqual([
    'old ${secret:GH_TOKEN:0} new ${secret:GH_TOKEN}',
    'echo: old ${secret:GH_TOKEN:0} new ${secret:GH_TOKEN}',
  ])
  // Rotated again: each old value keeps its label, the one just left behind takes the next
  await c.call('secret.set', { name: 'GH_TOKEN', value: 'ghp_third789' })
  await send(sx.id, 'ghp_sekrit123 ghp_rotated456 ghp_third789')
  expect((await texts()).at(-1)).toBe('echo: ${secret:GH_TOKEN:0} ${secret:GH_TOKEN:1} ${secret:GH_TOKEN}')
  await c.call('secret.set', { name: 'GH_TOKEN', value: 'ghp_rotated456' })
  await c.call('secret.delete', { name: 'GH_TOKEN' })
  await send(sx.id, 'still here')
  expect((await texts()).at(-1)).toBe('echo: still here')
  await c.call('secret.set', { name: 'GH_TOKEN', value: 'ghp_rotated456' }) // the chats below start agents

  // Renamed before its first message: kept. A second chat titles itself; the label stays the first's.
  const s2 = await c.call<Session>('session.create', {
    workspace: s.workspace.id,
    agent: 'claude',
    permission: 'bypass',
  })
  for (const title of ['', '   ', 'x'.repeat(101), 5])
    await expect(c.call('session.rename', { session: s2.id, title })).rejects.toThrow(
      'title must be 1 to 100 characters',
    )
  expect((await c.call<Session>('session.rename', { session: s2.id, title: '  Cookie \n flags ' })).title).toBe(
    'Cookie flags',
  )
  await send(s2.id, 'review the cookies')
  expect((await get(s2.id)).title).toBe('Cookie flags')
  expect((await get(s2.id)).workspace.label).toBe('fix the login redirect')

  for (const label of ['', ' ', 'y'.repeat(101), null])
    await expect(c.call('workspace.rename', { id: s.workspace.id, label })).rejects.toThrow(
      'label must be 1 to 100 characters',
    )
  const w = await c.call<Workspace>('workspace.rename', { id: s.workspace.id, label: ' Login  work ' })
  expect([w.label, w.name, w.branch]).toEqual(['Login work', s.workspace.name, s.workspace.branch])
  expect((await get(s.id)).workspace.label).toBe('Login work')
  await expect(c.call('project.rename', { id: s.workspace.projectId, name: ' ' })).rejects.toThrow(
    'name must be 1 to 100 characters',
  )
  expect((await c.call<Project>('project.rename', { id: s.workspace.projectId, name: ' My  repo ' })).name).toBe(
    'My repo',
  )
  expect((await c.call<Project[]>('project.list')).find((x) => x.id === s.workspace.projectId)?.name).toBe('My repo')

  // A named workspace keeps no automatic label.
  const named = await c.call<Workspace>('workspace.create', {
    project: s.workspace.projectId,
    mode: 'worktree',
    name: 'feature',
  })
  const s3 = await c.call<Session>('session.create', {
    workspace: named.id,
    agent: 'claude',
    permission: 'bypass',
    prompt: 'add the feature',
  })
  expect(s3.title).toBe('add the feature')
  expect((await get(s3.id)).workspace.label).toBeUndefined()

  // A label given with the workspace (a ticket's title): checked as workspace.rename's, before anything is made.
  await expect(
    c.call('workspace.create', { project: s.workspace.projectId, mode: 'worktree', label: ' ' }),
  ).rejects.toThrow('label must be 1 to 100 characters')
  const ticket = await c.call<Workspace>('workspace.create', {
    project: s.workspace.projectId,
    mode: 'worktree',
    name: 'eng-7-login',
    label: ' Fix  the login ',
  })
  expect([
    ticket.label,
    (await c.call<Workspace[]>('workspace.list', {})).find((x) => x.id === ticket.id)?.label,
  ]).toEqual(['Fix the login', 'Fix the login'])
  c.close()
}, 30_000) // four worktrees and five turns in a row: past the default 15 s under load (DD-182)

test("a codex chat's long first message gets a short title later, the workspace label too; renames, races and failures keep theirs", async () => {
  const asked: { text: string; answer: (t: string) => void; fail: (e: Error) => void; signal: AbortSignal }[] = []
  const was = { ...titling }
  titling.title = (o) => new Promise((answer, fail) => asked.push({ text: o.text, answer, fail, signal: o.signal }))
  try {
    const src = await repo()
    const c = await client((await start(await temp())).path)
    const get = async (id: string) => (await c.call<Session[]>('session.list')).find((x) => x.id === id)!
    const fresh = async (ws?: string) =>
      ws
        ? c.call<Session>('session.create', { workspace: ws, agent: 'codex', permission: 'bypass' })
        : chat(c, src, 'worktree', { agent: 'codex' })
    const send = (id: string, text: string) => c.call('session.send', { session: id, text })

    // Answered after the turn: title and the label taken from it change; quotes and the trailing period go.
    await c.call('settings.setHost', { patch: { env: { GH: '${secret:GH_TOKEN}' } } })
    await c.call('secret.set', { name: 'GH_TOKEN', value: 'ghp_sekrit123' })
    const s = await fresh()
    await send(s.id, 'please fix the login redirect that loops forever on safari')
    await waitStatus(c, s.id, 'idle')
    expect((await get(s.id)).title).toBe('please fix the login redirect that loops forever on safari')
    expect(asked.length).toBe(1)
    expect(asked[0]!.text).toBe('please fix the login redirect that loops forever on safari')
    asked[0]!.answer('"Fix Safari\'s login loop".\nextra')
    await until(async () => (await get(s.id)).title === "Fix Safari's login loop")
    expect((await get(s.id)).workspace.label).toBe("Fix Safari's login loop")
    expect(
      c.notes.some(
        (n) =>
          n.method === 'workspace' && n.params.id === s.workspace.id && n.params.label === "Fix Safari's login loop",
      ),
    ).toBe(true)
    await send(s.id, 'and now something else entirely with many words in it')
    await waitStatus(c, s.id, 'idle')
    expect(asked.length).toBe(1) // only the first message

    // Short messages are their own title: no call.
    const short = await fresh(s.workspace.id)
    await send(short.id, 'fix the typo')
    expect(asked.length).toBe(1)

    // A rename while the call is pending wins, even to the same text; the label stays the first chat's.
    const r = await fresh(s.workspace.id)
    await send(r.id, 'review the cookie handling in the auth middleware please')
    expect(asked.length).toBe(2)
    await c.call('session.rename', {
      session: r.id,
      title: 'review the cookie handling in the auth middleware please',
    })
    asked[1]!.answer('Cookie review')
    await Bun.sleep(50)
    expect((await get(r.id)).title).toBe('review the cookie handling in the auth middleware please')

    // A failure or an empty answer keeps the first line.
    const x = await fresh(s.workspace.id)
    await send(x.id, 'push the branch with ghp_sekrit123 to the fork now')
    expect(asked.at(-1)!.text).toBe('push the branch with ${secret:GH_TOKEN} to the fork now')
    asked.at(-1)!.answer('Push ghp_sekrit123 branch')
    await until(async () => (await get(x.id)).title === 'Push ${secret:GH_TOKEN} branch')

    for (const end of [
      (a: (typeof asked)[0]) => a.fail(new Error('not logged in')),
      (a: (typeof asked)[0]) => a.answer(' .. '),
    ]) {
      const f = await fresh(s.workspace.id)
      await send(f.id, 'rewrite the readme intro to sound less formal')
      end(asked.at(-1)!)
      await Bun.sleep(50)
      expect((await get(f.id)).title).toBe('rewrite the readme intro to sound less formal')
    }

    // A timeout aborts the call.
    titling.timeoutMs = 20
    const t = await fresh(s.workspace.id)
    await send(t.id, 'add a timeout to the fetch helper and its callers')
    await until(async () => asked.at(-1)!.signal.aborted)
    c.close()
  } finally {
    Object.assign(titling, was)
  }
})

// A codex chat's first auto title renames a fresh duck worktree's placeholder branch, and only that. Four tests, each
// its own hostd: a dozen chats with their worktrees in one went past the 15 s timeout under a full run's load.
async function renameRig() {
  const was = { ...titling }
  let reply = ''
  titling.title = async () => reply
  const src = await repo()
  const c = await client((await start(await temp())).path)
  const project = await c.call<Project>('project.add', { path: src })
  const ws = async (id: string) =>
    (await c.call<Workspace[]>('workspace.list', { project: project.id })).find((x) => x.id === id)!
  const fresh = async (mode = 'worktree', workspace?: string) => {
    const wid = workspace ?? (await c.call<Workspace>('workspace.create', { project: project.id, mode })).id
    return c.call<Session>('session.create', { workspace: wid, agent: 'codex', permission: 'bypass' })
  }
  // The workspace once the title came, and the branch is renamed to want or (no want) had time to be.
  const titled = async (s: Session, answer: string, title: string, want?: string) => {
    reply = answer
    await c.call('session.send', { session: s.id, text: 'please fix the login redirect that loops forever on safari' })
    const now = async () => (await c.call<Session[]>('session.list')).find((x) => x.id === s.id)!
    for (let i = 0; (await now()).title !== title || (want && (await now()).workspace.branch !== want); i++) {
      if (i > 300) break
      await Bun.sleep(10)
    }
    if (!want) await Bun.sleep(300)
    return (await now()).workspace
  }
  const current = async (dir: string) => (await git(dir, ['branch', '--show-current'])).trim()
  const restore = () => Object.assign(titling, was)
  return { src, c, ws, fresh, titled, current, restore, reply: (r: string) => (reply = r) }
}

test("a codex chat's first auto title renames a fresh duck worktree's placeholder branch; a second chat does not; taken: -2", async () => {
  const r = await renameRig()
  try {
    const { c, ws, fresh, titled, current } = r
    let s = await fresh()
    let w = s.workspace
    expect(w.branch).toBe(`duckdock/${w.name}`)
    expect(
      (
        await titled(
          s,
          'Fix Safari login loop\n`fix-safari-login-loop`',
          'Fix Safari login loop',
          'duckdock/fix-safari-login-loop',
        )
      ).branch,
    ).toBe('duckdock/fix-safari-login-loop')
    expect([await current(w.dir), (await ws(w.id)).name, (await ws(w.id)).dir]).toEqual([
      'duckdock/fix-safari-login-loop',
      w.name,
      w.dir,
    ])
    expect(
      c.notes.some(
        (n) => n.method === 'workspace' && n.params.id === w.id && n.params.branch === 'duckdock/fix-safari-login-loop',
      ),
    ).toBe(true)
    // A second chat there does not rename again.
    expect((await titled(await fresh('worktree', w.id), 'Other work\nother-work-here', 'Other work')).branch).toBe(
      'duckdock/fix-safari-login-loop',
    )

    // Taken: -2.
    s = await fresh()
    w = s.workspace
    expect(
      (await titled(s, 'Fix it again\nfix-safari-login-loop', 'Fix it again', 'duckdock/fix-safari-login-loop-2'))
        .branch,
    ).toBe('duckdock/fix-safari-login-loop-2')
    c.close()
  } finally {
    r.restore()
  }
})

test("a codex chat's auto title with a bad slug (or none) keeps the branch; the title still applies", async () => {
  const r = await renameRig()
  try {
    for (const answer of [
      'Login loop fix\nFix Login Loop!',
      'Login loop fix\nfix',
      'Login loop fix\nfix--loop',
      'Login loop fix',
    ]) {
      const s = await r.fresh()
      expect((await r.titled(s, answer, 'Login loop fix')).branch).toBe(`duckdock/${s.workspace.name}`)
    }
    r.c.close()
  } finally {
    r.restore()
  }
})

test("a codex chat's auto title keeps a branch checked out elsewhere, renamed, with an upstream or an origin copy, or a folder's", async () => {
  const r = await renameRig()
  try {
    const { src, fresh, titled, current } = r
    let name = ''
    for (const before of [
      (d: string) => git(d, ['checkout', '-qb', 'mine']),
      (d: string) => git(d, ['branch', '-m', 'theirs']),
      (d: string) =>
        git(d, ['branch', '--set-upstream-to=master']).catch(() => git(d, ['branch', '--set-upstream-to=main'])),
      async (d: string) => void (await git(d, ['update-ref', `refs/remotes/origin/duckdock/${name}`, 'HEAD'])),
    ]) {
      const s = await fresh()
      const w = s.workspace
      name = w.name
      await before(w.dir)
      expect((await titled(s, 'Kept branch\nkept-branch', 'Kept branch')).branch).toBe(`duckdock/${w.name}`)
      expect(await current(w.dir)).not.toBe('duckdock/kept-branch')
    }

    // A folder workspace's branch (the one checked out in the project) is not renamed.
    const s = await fresh('folder')
    expect((await titled(s, 'Folder work\nfolder-work', 'Folder work')).branch).toBe(await current(src))
    expect(await current(src)).not.toBe('folder-work')
    r.c.close()
  } finally {
    r.restore()
  }
})

test('a slow branch rename leaves sends and new chats free; workspace.remove deletes the renamed branch', async () => {
  const r = await renameRig()
  try {
    const { src, c, ws, fresh, titled } = r
    // git branch -m held up by a wrapper on PATH.
    const bin = await temp(),
      mark = join(bin, 'renaming')
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh\n[ "$1" = branch ] && [ "$2" = -m ] && touch ${mark} && sleep 1\nexec ${Bun.which('git')} "$@"\n`,
      { mode: 0o755 },
    )
    const path = process.env.PATH
    process.env.PATH = `${bin}:${path}`
    let s: Session
    try {
      s = await fresh()
      const w = s.workspace
      r.reply('Slow rename\nslow-rename-here')
      await c.call('session.send', {
        session: s.id,
        text: 'please fix the login redirect that loops forever on safari',
      })
      for (let i = 0; !existsSync(mark); i++) {
        if (i > 300) throw new Error('rename never started')
        await Bun.sleep(10)
      }
      await waitStatus(c, s.id, 'idle')
      await c.call('session.send', { session: s.id, text: 'more' })
      await c.call<Session>('session.create', { workspace: w.id, agent: 'codex', permission: 'bypass' })
      expect((await ws(w.id)).branch).toBe(`duckdock/${w.name}`) // still renaming
      for (let i = 0; (await ws(w.id)).branch !== 'duckdock/slow-rename-here'; i++) {
        if (i > 300) throw new Error('not renamed')
        await Bun.sleep(10)
      }
    } finally {
      process.env.PATH = path
    }
    await waitStatus(c, s.id, 'idle')

    s = await fresh()
    const w = s.workspace
    expect((await titled(s, 'Remove me\nremove-me-later', 'Remove me', 'duckdock/remove-me-later')).branch).toBe(
      'duckdock/remove-me-later',
    )
    await waitStatus(c, s.id, 'idle')
    await c.call('workspace.remove', { id: w.id })
    expect((await git(src, ['branch', '--list', 'duckdock/remove-me-later'])).trim()).toBe('')
    c.close()
  } finally {
    r.restore()
  }
})

test('a restart adopts the branch a rename cut short left checked out', async () => {
  const src = await repo()
  const home = await temp()
  let server = await start(home)
  let c = await client(server.path)
  const s = await chat(c, src, 'worktree')
  c.close()
  await server.stop()
  await git(s.workspace.dir, ['branch', '-m', 'duckdock/cut-short']) // git renamed, the db did not
  server = await start(home)
  c = await client(server.path)
  const now = async () => (await c.call<Workspace[]>('workspace.list')).find((x) => x.id === s.workspace.id)!.branch
  await until(async () => (await now()) === 'duckdock/cut-short', 3000, 'the rename adopted')
  await c.call('workspace.remove', { id: s.workspace.id })
  expect((await git(src, ['branch', '--list', 'duckdock/cut-short'])).trim()).toBe('')
  c.close()
})

test("a worktree's branch follows a checkout outside duckdock; a branch it checked out is not its own to remove", async () => {
  const src = await repo()
  const server = await start(await temp())
  const c = await client(server.path)
  const s = await chat(c, src, 'worktree')
  const now = async () => (await c.call<Workspace[]>('workspace.list')).find((x) => x.id === s.workspace.id)!.branch
  await git(s.workspace.dir, ['checkout', '-qb', 'feature'])
  expect((await c.call<WorkspaceStatus>('workspace.status', { id: s.workspace.id })).branch).toBe('feature')
  await until(async () => (await now()) === 'feature', 3000, 'the checkout seen')
  await git(s.workspace.dir, ['checkout', '-q', '--detach'])
  await c.call('workspace.status', { id: s.workspace.id })
  expect(await now()).toBe('feature') // detached: the last one stays
  await c.call('workspace.remove', { id: s.workspace.id })
  expect((await git(src, ['branch', '--list', 'feature'])).trim()).toBe('feature')
  c.close()
})

test('new worktrees take a free epithet-duck for name, branch and dir from a random point; then -2; the first chat still labels them', async () => {
  const src = await repo()
  const home = await temp()
  const server = await start(home)
  const c = await client(server.path)
  const project = await c.call<Project>('project.add', { path: src })
  const ws = (o: object = {}) => c.call<Workspace>('workspace.create', { project: project.id, mode: 'worktree', ...o })
  const rnd = spyOn(Math, 'random').mockReturnValue(0) // the scan from DUCK_NAMES[0]
  let w2: Workspace
  try {
    await git(src, ['branch', 'duckdock/brave-mallard']) // a branch has it
    const w1 = await ws()
    expect([w1.name, w1.branch, w1.dir]).toEqual([
      'brave-teal',
      'duckdock/brave-teal',
      join(home, 'wt', `${project.name}-brave-teal`),
    ])
    expect(w1.id).toMatch(/^[0-9a-f]{8}$/)
    expect((await ws({ name: 'brave-eider' })).branch).toBe('duckdock/brave-eider') // a workspace has it
    mkdirSync(join(home, 'wt', `${project.name}-brave-pintail`), { recursive: true }) // a dir has it
    await c.call('workspace.archive', { id: (await ws({ name: 'brave-wigeon' })).id }) // an archived workspace has it
    w2 = await ws()
    expect(w2.name).toBe('brave-gadwall')
    const pair = await Promise.all([ws(), ws()]) // picks in flight don't collide
    expect(pair.map((w) => w.name).sort()).toEqual(['brave-merganser', 'brave-scaup'])
    rnd.mockReturnValue(0.5) // another point: the scan starts there
    expect((await ws()).name).toBe(DUCK_NAMES[DUCK_NAMES.length / 2]!)
    rnd.mockReturnValue(0)
    const head = (await git(src, ['rev-parse', 'HEAD'])).trim() // every name a branch: -2
    const refs = Bun.spawnSync(['git', 'update-ref', '--stdin'], {
      cwd: src,
      stdin: Buffer.from(DUCK_NAMES.map((d) => `update refs/heads/duckdock/${d} ${head}\n`).join('')),
    })
    expect(refs.exitCode).toBe(0)
    expect((await ws()).branch).toBe('duckdock/brave-mallard-2')
  } finally {
    rnd.mockRestore()
  }

  const s = await c.call<Session>('session.create', {
    workspace: w2.id,
    agent: 'claude',
    permission: 'bypass',
    prompt: 'tidy the readme',
  })
  await waitStatus(c, s.id, 'idle')
  expect((await c.call<Workspace[]>('workspace.list')).find((w) => w.id === w2.id)?.label).toBe('tidy the readme')
  c.close()
})

test('Workspace.diff: committed + uncommitted lines vs the base, fresh after a turn end; none once archived', async () => {
  const saved = { ...diffLimits }
  diffLimits.delayMs = 0
  try {
    const src = await repo()
    const c = await client((await start(await temp())).path)
    const proj = await c.call<Project>('project.add', { path: src })
    const w = await c.call<Workspace>('workspace.create', { project: proj.id, mode: 'worktree' })
    const diffOf = async () =>
      (await c.call<Workspace[]>('workspace.list', { project: proj.id })).find((x) => x.id === w.id)!.diff
    await until(() => c.notes.some((n) => n.method === 'workspace' && n.params.id === w.id && n.params.diff))
    expect(await diffOf()).toEqual({ added: 0, removed: 0, ahead: 0 })
    writeFileSync(join(w.dir, 'a.txt'), '1\n2\n3\n')
    await git(w.dir, ['add', 'a.txt'])
    await commit(w.dir, 'a')
    writeFileSync(join(w.dir, 'README.md'), 'hello\n') // uncommitted: +1 -1
    const s = await c.call<Session>('session.create', { workspace: w.id, agent: 'claude', permission: 'bypass' })
    await c.call('session.send', { session: s.id, text: 'one' }) // fake.txt, untracked: +1
    await waitStatus(c, s.id, 'idle')
    await until(async () => (await diffOf())?.added === 5, 5000)
    expect(await diffOf()).toEqual({ added: 5, removed: 1, ahead: 1 })
    expect(c.notes.findLast((n) => n.method === 'workspace' && n.params.id === w.id)!.params.diff).toEqual({
      added: 5,
      removed: 1,
      ahead: 1,
    })
    expect((await c.call<Workspace>('workspace.archive', { id: w.id, force: true })).diff).toBeUndefined()
    expect(await diffOf()).toBeUndefined()
  } finally {
    Object.assign(diffLimits, saved)
  }
})

test('two chats share a workspace; workspace.remove cleans worktree, branch and refs', async () => {
  const src = await repo()
  const server = await start(await temp())
  const c = await client(server.path)
  const proj = await c.call<Project>('project.add', { path: src })
  const w = await c.call<Workspace>('workspace.create', { project: proj.id, mode: 'worktree' })
  const a = await c.call<Session>('session.create', {
    workspace: w.id,
    agent: 'claude',
    permission: 'bypass',
    prompt: 'one',
  })
  await waitStatus(c, a.id, 'idle')
  const b = await c.call<Session>('session.create', { workspace: w.id, agent: 'codex', permission: 'ask' })
  expect(b.workspace).toEqual(a.workspace)
  expect(b).toMatchObject({ agent: 'codex', permission: 'ask' })
  await c.call('session.send', { session: b.id, text: 'two' })
  await waitStatus(c, b.id, 'needs-approval')
  const req = (await c.call<SessionEvent[]>('session.events', { session: b.id, since: 0 })).find(
    (e) => e.type === 'approval_request',
  )!
  await c.call('session.approve', { session: b.id, id: (req as any).id, decision: 'allow' })
  await waitStatus(c, b.id, 'idle')
  expect(readFileSync(join(w.dir, 'fake.txt'), 'utf8')).toBe('one\ntwo\n')

  const whole = await c.call('workspace.diff', { id: w.id })
  expect(whole.stat).toEqual([{ path: 'fake.txt', added: 2, removed: 0, revertable: false }])
  expect((await c.call('workspace.diff', { id: w.id, sessionId: b.id, turn: 1 })).patch).toContain('+two')
  await expect(c.call('workspace.diff', { id: w.id, turn: 1 })).rejects.toThrow(/needs a session/)

  await git(src, ['tag', `duckdock/${w.name}`]) // same-named tag: --short would print heads/duckdock/...
  const st = await c.call<WorkspaceStatus>('workspace.status', { id: w.id })
  expect(st).toMatchObject({
    branch: `duckdock/${w.name}`,
    baseSha: (await git(src, ['rev-parse', 'HEAD'])).trim(),
    ahead: 0,
    behind: 0,
    dirty: 1,
  })
  expect(st.baseBranch).toBeString()
  expect(st.sessions.map((s) => [s.id, s.costUsd])).toEqual([
    [a.id, 0.01],
    [b.id, 0.01],
  ])

  const refs = () =>
    git(src, ['for-each-ref', '--format=%(refname)', 'refs/duckdock-checkpoints/', 'refs/heads/duckdock/'])
  expect(await refs()).toContain(`${b.id}-1-end`)
  await git(src, ['tag', '-d', `duckdock/${w.name}`])
  await c.call('workspace.remove', { id: w.id })
  expect(await c.call('session.list')).toEqual([])
  expect(await c.call('workspace.list')).toEqual([])
  expect(existsSync(w.dir)).toBe(false)
  // The uncommitted work stays saved, under a ref of its own; nothing else is left.
  expect(await refs()).toBe(`refs/duckdock-checkpoints/removed-${w.id}\n`)
  expect(await git(src, ['show', `refs/duckdock-checkpoints/removed-${w.id}:fake.txt`])).toBe('one\ntwo\n')
  expect(await git(src, ['worktree', 'list'])).not.toContain(w.dir)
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

test('workspace.read: text, binary, size cap; rejects escaping paths incl. symlinks', async () => {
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
  const server = await start(await temp())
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
  for (const bad of [
    '../' + outside.split('/').pop() + '/secret',
    join(outside, 'secret'),
    'link',
    'dirlink/secret',
    'sub/../../x',
  ]) {
    await expect(read(bad)).rejects.toThrow(/escapes|relative|no such file/)
  }
  await expect(read('link')).rejects.toThrow(/escapes/)
  await expect(read('dirlink/secret')).rejects.toThrow(/escapes/)
  await expect(read(join(outside, 'secret'))).rejects.toThrow(/relative/)
  await expect(read('fifo')).rejects.toThrow(/not a file/) // opened non-blocking: no hang
  c.close()
})

test("workspace.read/diff: duckdock's own home as a folder workspace is refused", async () => {
  const home = await temp()
  const server = await start(home)
  const c = await client(server.path)
  writeFileSync(join(home, 'secrets.json'), '{}')
  const p = await c.call<Project>('project.add', { path: home })
  const { id } = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'folder' })
  await expect(c.call('workspace.read', { id, path: 'secrets.json' })).rejects.toThrow(/own files/)
  await expect(c.call('workspace.diff', { id })).rejects.toThrow(/own files/)
  c.close()
})
