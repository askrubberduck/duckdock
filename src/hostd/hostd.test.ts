import { Database } from 'bun:sqlite'
import { afterEach, expect, spyOn, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { fake } from '../adapters/fake.ts'
import type { Project, Session, SessionEvent, Workspace, WorkspaceStatus } from '../protocol.ts'
import { nativeName } from '../tmux.ts'
import { openDb } from './db.ts'
import { checkpoint, git } from './git.ts'
import { chat, cleanup, client, commit, repo, servers, start, temp, types, until, waitStatus } from './hostd-harness.ts'
import { startServer } from './server.ts'
import { diffLimits } from './sessions-diff.ts'
import { shellLimits } from './sessions-shell.ts'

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

test('project.order and workspace.order: the listed ones take their index as rank, the rest none; a restart keeps them', async () => {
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
  const [wa, wb] = [
    await c.call<Workspace>('workspace.create', { project: a.id, mode: 'folder' }),
    await c.call<Workspace>('workspace.create', { project: b.id, mode: 'folder' }),
  ]
  await expect(c.call('workspace.order', { project: a.id, ids: [wb.id] })).rejects.toThrow(wb.id) // another project's
  await c.call('workspace.order', { project: b.id, ids: [wb.id] })
  await c.call('workspace.order', { project: a.id, ids: [wa.id] }) // b's rank stays: another project
  c.close()
  await first.stop()
  const c2 = await client((await start(home)).path)
  const ranks = (await c2.call<Project[]>('project.list')).map((p) => [p.id, p.rank])
  expect(ranks).toEqual([
    [a.id, 1],
    [b.id, undefined],
    [d.id, 0],
  ])
  expect((await c2.call<Workspace[]>('workspace.list', {})).map((w) => [w.id, w.rank])).toEqual([
    [wa.id, 0],
    [wb.id, 0],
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
    cut.shell = (
      (await until(async () => (await events(s.id)).find((e) => e.type === 'shell_end' && e.id === id), 5000)) as any
    ).output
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

test('release, reclaim, remove; the released TUI gets the chat MCP server, its token in a file', async () => {
  const src = await repo()
  const home = await temp()
  const server = await start(home)
  const c = await client(server.path)
  const s = await chat(c, src, 'worktree', { prompt: 'x' })
  await waitStatus(c, s.id, 'idle')
  const r = await c.call('session.release', { session: s.id })
  expect([r.agentSessionId?.startsWith('fake-'), r.dir]).toEqual([true, s.workspace.dir])
  const tokenFile = join(home, 'hooks', `${s.id}.mcp.json`)
  const { token } = JSON.parse(readFileSync(tokenFile, 'utf8'))
  const duckdock = JSON.parse(r.cmd[r.cmd.indexOf('--mcp-config') + 1]).mcpServers.duckdock
  expect(duckdock.env.DUCKDOCK_MCP_TOKEN_FILE).toBe(tokenFile)
  expect(r.cmd.join(' ')).not.toContain(token) // the human's terminal shows argv
  await expect(c.call('session.send', { session: s.id, text: 'no' })).rejects.toThrow(/released/)
  // its own TUI runs: the reclaim ends it, or both would write to one agent session
  expect(Bun.spawnSync(['tmux', '-L', 'duckdock', 'new', '-d', '-s', nativeName(s.id), 'sleep', '60']).exitCode).toBe(0)
  expect((await c.call('host.terms', {})).sessions).toContain(s.id)
  await c.call('session.reclaim', { session: s.id })
  expect((await c.call('host.terms', {})).sessions).not.toContain(s.id)
  expect((await c.call<Session[]>('session.list'))[0]!.agentSessionId).toBe(r.agentSessionId)
  const refs = () =>
    git(src, ['for-each-ref', '--format=%(refname)', 'refs/duckdock-checkpoints/', `refs/heads/duckdock/`])
  expect(await refs()).toContain(`refs/heads/duckdock/${s.workspace.name}`)
  expect(await refs()).toContain(`refs/duckdock-checkpoints/${s.id}-1-end`)
  await c.call('session.remove', { session: s.id })
  expect(await c.call('session.list')).toEqual([])
  expect(existsSync(tokenFile)).toBe(false)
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

// A worktree git no longer knows (its admin dir gone) failed git worktree remove, and its files stayed in wt for good.
// The wt dir that another project of the same basename took since stays.
test("remove deletes a worktree dir that git no longer knows, never another project's", async () => {
  const app = async () => {
    const r = join(await temp(), 'app')
    mkdirSync(r)
    await git(r, ['init', '-q'])
    await commit(r, 'init', '--allow-empty')
    return r
  }
  const c = await client((await start(await temp())).path)
  const a = await c.call<Project>('project.add', { path: await app() })
  const b = await c.call<Project>('project.add', { path: await app() })

  const lost = await c.call<Workspace>('workspace.create', { project: a.id, mode: 'worktree' })
  writeFileSync(join(lost.dir, 'left.txt'), 'x\n')
  rmSync((await git(lost.dir, ['rev-parse', '--absolute-git-dir'])).trim(), { recursive: true })
  await c.call('workspace.remove', { id: lost.id })
  expect(existsSync(lost.dir)).toBe(false)

  // b's duck name lands on the dir a's archive freed: the same wt name, as duckName allows across projects.
  const old = await c.call<Workspace>('workspace.create', { project: a.id, mode: 'worktree' })
  await c.call('workspace.archive', { id: old.id })
  await git(b.path, ['worktree', 'add', '-q', '-b', 'live', old.dir])
  writeFileSync(join(old.dir, 'work.txt'), 'x\n')
  await c.call('workspace.remove', { id: old.id })
  expect(readFileSync(join(old.dir, 'work.txt'), 'utf8')).toBe('x\n')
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

test('two hostds started at once: one listens, the other exits before it touches tmp or scripts', async () => {
  const home = await temp()
  const both = await Promise.all([startServer(home, () => fake), startServer(home, () => fake)])
  const up = both.filter((x) => x !== null)
  servers.push(...up)
  expect(up.length).toBe(1)
  // What a third one would clean up or reap if it went on: a snapshot index, a script's process group.
  writeFileSync(join(home, 'tmp', 'index-left'), 'x')
  const db = openDb(home)
  db.addScriptProc(999_999, 'x')
  expect(await startServer(home, () => fake)).toBeNull()
  expect(existsSync(join(home, 'tmp', 'index-left'))).toBe(true)
  expect(db.scriptProcs()).toEqual([{ pgid: 999_999, started: 'x' }])
  // One started while the first stops: it exits too, the lock held until that stop is done (its scripts may still run).
  const stopping = up[0]!.stop() // idempotent: cleanup stops it again
  expect(await startServer(home, () => fake)).toBeNull()
  expect(db.scriptProcs()).toEqual([{ pgid: 999_999, started: 'x' }])
  db.close()
  await stopping
  const next = await startServer(home, () => fake) // the lock went with it
  expect(next).not.toBeNull()
  servers.push(next!)
})
