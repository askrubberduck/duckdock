import { Database } from 'bun:sqlite'
import { afterEach, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { git } from '../node/git.ts'
import {
  type Place,
  HostError,
  isKind,
  ONCE_MS,
  type Session,
  type SessionEvent,
  type Workspace,
  type WorkspaceStatus,
} from '../protocol.ts'
import { prunable } from './archive/prune.ts'
import { openDb } from './db.ts'
import {
  stood,
  chat,
  cleanup,
  client,
  commit,
  killable,
  manual,
  moveRig,
  repo,
  start,
  temp,
  until,
} from './hostd-harness.ts'
import { createOnce } from './once.ts'

afterEach(cleanup)

test('session.send with the same rid twice, the second after a reconnect, gives one user event and one adapter send', async () => {
  const m = manual(),
    srv = await start(await temp(), m.factory)
  const c = await client(srv.path)
  const s = await chat(c, await temp(), 'folder')
  const send = { session: s.id, text: 'go', rid: 'r-send' }
  const r = await c.call('session.send', send)
  c.close() // the answer lost: the client sends it again on its next connection
  const c2 = await client(srv.path)
  expect(await c2.call('session.send', send)).toEqual(r)
  await until(() => m.seen.sends.length || null, 3000, 'a send')
  await Bun.sleep(100)
  expect(m.seen.sends).toEqual(['go'])
  const es = await c2.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  expect(es.filter((e) => e.type === 'user')).toHaveLength(1)
})

test('a rid survives a hostd restart', async () => {
  const home = await temp()
  const first = await start(home),
    c0 = await client(first.path)
  const p = await c0.call('project.add', { path: await temp() })
  const w = await c0.call<Workspace>('workspace.create', { project: p.id, mode: 'folder', rid: 'r-ws' })
  const s = await c0.call<Session>('session.create', { workspace: w.id, agent: 'claude', rid: 'r-chat' })
  c0.close()
  await first.stop()
  const c = await client((await start(home)).path)
  expect((await c.call<Session>('session.create', { workspace: w.id, agent: 'claude', rid: 'r-chat' })).id).toBe(s.id)
  expect((await c.call<Workspace>('workspace.create', { project: p.id, mode: 'folder', rid: 'r-ws' })).id).toBe(w.id)
  expect(await c.call<Session[]>('session.list')).toHaveLength(1)
  await expect(c.call('session.send', { session: s.id, text: 'x', rid: 'r-chat' })).rejects.toThrow(
    'rid r-chat was a session.create',
  )
})

test('a hostd killed after an external effect and before done answers a retry with unknown and does not run it again', async () => {
  const { src, origin } = await moveRig()
  const home = await temp(),
    h = await killable(home)
  const s = await chat(h.c, src, 'worktree')
  const id = s.workspace.id,
    dir = s.workspace.dir
  const { branch } = await h.c.call<WorkspaceStatus>('workspace.git', { id, op: 'push' }) // publishes
  const other = await temp()
  await git(other, ['clone', '-q', '-b', branch!, origin, '.'])
  writeFileSync(join(other, 'b.txt'), 'theirs\n')
  await git(other, ['add', 'b.txt'])
  await commit(other, 'theirs')
  await git(other, ['push', '-q'])
  // The pull's merge is its effect; its hook then holds git, so hostd is killed before the pull's done.
  const ran = join(home, 'pulls')
  const hook = join(src, '.git/hooks/post-merge')
  writeFileSync(hook, `#!/bin/sh\necho $$ >> '${ran}'\nsleep 30\n`)
  chmodSync(hook, 0o755)
  const pull = { id, op: 'pull', rid: 'r-pull' }
  void h.c.call('workspace.git', pull).catch(() => {})
  const pulls = () => (existsSync(ran) ? readFileSync(ran, 'utf8').split('\n').filter(Boolean) : [])
  await until(() => pulls().length || null, 10_000, 'the merge')
  await h.kill()
  process.kill(Number(pulls()[0]), 'SIGKILL') // the hook's sleep, left by the dead hostd
  expect(existsSync(join(dir, 'b.txt'))).toBe(true)
  const c = await client((await start(home)).path)
  expect(isKind(await c.call('workspace.git', pull).catch((e: unknown) => e), 'unknown')).toBe(true)
  await Bun.sleep(200)
  expect(pulls()).toHaveLength(1)
})

test('a retry while the first call runs waits for it and gets its result', async () => {
  const once = createOnce(new Database(':memory:'))
  let runs = 0,
    end = (_: unknown) => {}
  const run = () => (runs++, new Promise((res) => (end = res)))
  const first = once('script.run', 'r1', run),
    again = once('script.run', 'r1', run)
  end({ ran: 1 })
  expect([await first, await again]).toEqual([{ ran: 1 }, { ran: 1 }])
  expect(once('script.run', 'r1', run)).toEqual({ ran: 1 })
  void once('factory.act:keep', 'r2', run)
  expect(() => once('factory.act:dropCriterion', 'r2', run)).toThrow('rid r2 was a factory.act:keep') // not joined
  expect(runs).toBe(2)
})

test("the prune keeps every rid and unknown row; a retry after a done row's result is pruned gets kind done and runs nothing", async () => {
  const db = new Database(':memory:')
  let t = 1_000_000,
    runs = 0
  const once = createOnce(db, () => t)
  const run = () => (runs++, { ran: runs })
  once('script.run', 'old', run)
  const cut = once('script.run', 'cut', async () => {
    await Bun.sleep(1)
    throw new HostError('unknown', 'no answer')
  })
  await Promise.resolve(cut).catch(() => {})
  t += ONCE_MS + 3_600_001
  once('script.run', 'new', run) // a new run prunes
  const rows = db.query('SELECT rid, state, result IS NULL AS gone FROM once ORDER BY rid').all()
  expect(rows).toEqual([
    { rid: 'cut', state: 'unknown', gone: 1 },
    { rid: 'new', state: 'done', gone: 0 },
    { rid: 'old', state: 'done', gone: 1 },
  ])
  expect(() => once('script.run', 'old', run)).toThrow(expect.objectContaining({ kind: 'done' }))
  t += ONCE_MS + 1 // past ONCE_MS with no new rid: its retry clears it, and gets kind done
  expect(() => once('script.run', 'new', run)).toThrow(expect.objectContaining({ kind: 'done' }))
  expect(db.query('SELECT rid FROM once WHERE result IS NOT NULL').all()).toEqual([])
  // An idle host: its timer's prune (server/server.ts, every PRUNE_MS) clears one no call reads.
  once('script.run', 'idle', run)
  t += ONCE_MS + 1
  once.prune()
  expect(db.query('SELECT rid FROM once WHERE result IS NOT NULL').all()).toEqual([])
  expect(db.query('SELECT count(*) AS n FROM once').get()).toEqual({ n: 4 })
  expect(runs).toBe(3)
})

test('a done row past keep goes whole and its rid runs again; within it, past ONCE_MS, kind done; unknown rows stay', async () => {
  const db = new Database(':memory:'),
    day = 86_400_000
  let t = 1_000_000,
    runs = 0
  const once = createOnce(
    db,
    () => t,
    () => 60 * day,
  )
  const run = () => (runs++, { ran: runs })
  once('script.run', 'old', run)
  const cut = once('script.run', 'cut', async () => {
    await Bun.sleep(1)
    throw new HostError('unknown', 'no answer')
  })
  await Promise.resolve(cut).catch(() => {})
  t += 45 * day
  expect(() => once('script.run', 'old', run)).toThrow(expect.objectContaining({ kind: 'done' }))
  t += 16 * day
  once.prune()
  expect(db.query('SELECT rid, state FROM once').all()).toEqual([{ rid: 'cut', state: 'unknown' }])
  expect(once('script.run', 'old', run)).toEqual({ ran: 2 })
  expect(() => once('script.run', 'cut', run)).toThrow(expect.objectContaining({ kind: 'unknown' }))
})

// The host's retentionDays, else every host's (dock), at its start (and every PRUNE_MS): off keeps all; 30 drops a ONCE
// row past it, and the events and images of an idle chat that is settled, has no message waiting and no item on the
// line or product names.
test("hostd's start prunes by retentionDays: an idle chat's events and an old ONCE row go, the rest stay", async () => {
  const home = await temp(),
    day = 86_400_000,
    old = Date.now() - 40 * day
  const first = await start(home),
    c0 = await client(first.path)
  const mk = async () => chat(c0, await temp(), 'folder')
  const ss = { idle: await mk(), recent: await mk(), busy: await mk(), waiting: await mk() }
  const line = { builder: await mk(), role: await mk(), offline: await mk() }
  c0.close()
  await first.stop()
  const all = { ...ss, ...line }
  let last = 0 // the idle chat's last seq before a prune
  const seed = (host: number | 'off' | undefined, dock: number | 'off') => {
    const db = openDb(home)
    db.setSettings('host', host === undefined ? {} : { retentionDays: host })
    db.setSettings('dock', { retentionDays: dock })
    for (const s of Object.values(all)) db.appendEvent(s.id, { type: 'user', text: 'kettle' })
    db.appendEvent(ss.idle.id, { type: 'turn_start', turn: 1 })
    last = db.appendEvent(ss.idle.id, { type: 'turn_end', turn: 1, costUsd: 0.5 }).seq
    const w = ss.waiting
    db.appendEvent(w.id, { type: 'message', id: 'm1', from: ss.idle.id, fromTitle: 'x', workspace: 'w', text: 'hi' })
    db.raw.query("UPDATE sessions SET status = 'working' WHERE id = ?").run(ss.busy.id)
    db.raw.query('UPDATE events SET ts = ?').run(old)
    db.appendEvent(ss.recent.id, { type: 'user', text: 'today' })
    db.raw.run('DELETE FROM factory_items')
    db.raw.run('DELETE FROM factory_chats')
    const item = (key: string, state: Exclude<Place, 'hold'>, role: string, id: string) => {
      const project = line.builder.workspace.projectId
      db.raw
        .query(
          "INSERT INTO factory_items (project, key, phase, step, end, prompt, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'x', 0, 0)",
        )
        .run(project, key, ...stood(state))
      db.raw
        .query('INSERT INTO factory_chats (project, key, run, role, session, created_at) VALUES (?, ?, 1, ?, ?, 0)')
        .run(project, key, role, id)
    }
    item('K-1', 'deferred', 'builder', line.builder.id)
    item('K-2', 'deferred', 'role:qa', line.role.id)
    item('K-3', 'closed', 'builder', line.offline.id)
    for (const s of [ss.idle, ss.busy]) {
      for (const [dir, file] of [
        ['images', 'a.png'],
        ['files', 'a.txt'],
      ] as const) {
        mkdirSync(join(home, dir, s.id), { recursive: true })
        writeFileSync(join(home, dir, s.id, file), 'x')
      }
      mkdirSync(join(s.workspace.dir, '.duckdock/attachments', s.id), { recursive: true }) // the agent's copy
      writeFileSync(join(s.workspace.dir, '.duckdock/attachments', s.id, 'a.txt'), 'x')
    }
    db.raw.run('DELETE FROM once')
    db.raw
      .query("INSERT INTO once (rid, method, state, result, at) VALUES ('gone', 'script.run', 'done', NULL, ?)")
      .run(old)
    db.raw.query("INSERT INTO once (rid, method, state, at) VALUES ('cut', 'script.run', 'unknown', ?)").run(old)
    db.raw
      .query("INSERT INTO once (rid, method, state, result, at) VALUES ('new', 'script.run', 'done', '{}', ?)")
      .run(Date.now())
    db.close()
  }
  // A start, then its stop once the start's prune is through: it takes the chats as made, offline last.
  const after = async (pruned: boolean) => {
    const srv = await start(home)
    if (pruned)
      await until(() => {
        const db = openDb(home),
          gone = !db.events(line.offline.id, 0).length
        db.close()
        return gone
      })
    await srv.stop()
    const db = openDb(home)
    const r = {
      chats: db.raw.query('SELECT count(*) AS n FROM sessions').get(),
      emptied: Object.entries(all)
        .filter(([, s]) => !db.events(s.id, 0).length)
        .map(([k]) => k),
      // chat_search rows without their event: none, the trigger dropped them with it
      orphans: db.raw
        .query('SELECT count(*) AS n FROM chat_search WHERE rowid NOT IN (SELECT rowid FROM events)')
        .get(),
      images: [ss.idle, ss.busy].map((s) => existsSync(join(home, 'images', s.id))),
      // attached files go with the images: hostd's own copy and the agent's in the workspace
      files: [ss.idle, ss.busy].map((s) => [
        existsSync(join(home, 'files', s.id)),
        existsSync(join(s.workspace.dir, '.duckdock/attachments', s.id)),
      ]),
      once: db.raw.query('SELECT rid FROM once ORDER BY rid').all(),
    }
    db.close()
    return r
  }
  seed('off', 30) // the host's own off over every host's 30
  expect(await after(false)).toEqual({
    chats: { n: 7 },
    emptied: [],
    orphans: { n: 0 },
    images: [true, true],
    files: [
      [true, true],
      [true, true],
    ],
    once: [{ rid: 'cut' }, { rid: 'gone' }, { rid: 'new' }],
  })
  seed(undefined, 30) // none of the host's own: every host's
  expect(await after(true)).toEqual({
    chats: { n: 7 },
    emptied: ['idle', 'offline'],
    orphans: { n: 0 },
    images: [false, true],
    files: [
      [false, false],
      [true, true],
    ],
    once: [{ rid: 'cut' }, { rid: 'new' }],
  })
  // The pruned chat numbers on from its last seq, and keeps its turns' count and dollars (both seeds' turns).
  const db = openDb(home)
  expect([db.get(ss.idle.id)?.lastSeq, db.turns(ss.idle.id), db.cost(ss.idle.id)]).toEqual([last, 2, 1])
  expect(db.appendEvent(ss.idle.id, { type: 'user', text: 'back' }).seq).toBe(last + 1)
  db.close()
})

// archivedDays (dock): an archived workspace past it goes whole, its unmerged branch too; unset keeps all.
test("hostd's start removes a workspace archived past archivedDays; not one in use", async () => {
  const home = await temp(),
    dir = await repo()
  const first = await start(home),
    c = await client(first.path)
  const mk = () => chat(c, dir, 'worktree')
  // live's chat is parent's subchat; reused's branch has a later workspace; tree is a worktree of a task that stays
  // (line). gone last: the prune saw the rest.
  const ss = {
    fresh: await mk(),
    live: await mk(),
    line: await mk(),
    parent: await mk(),
    reused: await mk(),
    tree: await mk(),
    gone: await mk(),
  }
  await commit(ss.gone.workspace.dir, 'unmerged', '--allow-empty')
  for (const s of [ss.gone, ss.fresh, ss.line, ss.parent, ss.reused, ss.tree])
    await c.call('workspace.archive', { id: s.workspace.id })
  const { projectId: project, branch } = ss.reused.workspace
  const later = await c.call<Workspace>('workspace.create', { project, mode: 'worktree', branch })
  await c.call('workspace.archive', { id: later.id })
  c.close()
  await first.stop()
  const seed = (dock: object) => {
    const db = openDb(home)
    db.setSettings('dock', dock)
    const at = Date.now() - 3 * 86_400_000
    for (const s of [ss.gone, ss.line, ss.parent, ss.reused, ss.tree]) db.setArchived(s.workspace.id, at)
    db.raw.query('UPDATE workspaces SET parent = ? WHERE id = ?').run(ss.line.workspace.id, ss.tree.workspace.id)
    db.raw
      .query("UPDATE sessions SET opts = json_set(coalesce(opts, '{}'), '$.parent', ?) WHERE id = ?")
      .run(ss.parent.id, ss.live.id)
    db.raw
      .query(
        "INSERT OR REPLACE INTO factory_items (project, key, phase, step, end, prompt, created_at, updated_at) VALUES (?, 'K-1', ?, ?, ?, 'x', 0, 0)",
      )
      .run(ss.line.workspace.projectId, ...stood('deferred'))
    db.raw
      .query(
        "INSERT OR REPLACE INTO factory_chats (project, key, run, role, session, created_at) VALUES (?, 'K-1', 1, 'builder', ?, 0)",
      )
      .run(ss.line.workspace.projectId, ss.line.id)
    db.close()
  }
  const left = async (pruned: boolean) => {
    const srv = await start(home)
    if (pruned)
      await until(() => {
        const db = openDb(home),
          gone = !db.workspace(ss.gone.workspace.id)
        db.close()
        return gone
      })
    else await Bun.sleep(500) // the start's prune, with nothing to wait for
    await srv.stop()
    const db = openDb(home)
    const has = (s: Session) => [!!db.workspace(s.workspace.id), db.has(s.id)]
    const r = Object.fromEntries(Object.entries(ss).map(([k, s]) => [k, has(s)]))
    db.close()
    return r
  }
  const whole = [true, true]
  const kept = { fresh: whole, live: whole, line: whole, parent: whole, tree: whole }
  seed({})
  expect(await left(false)).toEqual({ gone: [true, true], reused: [true, true], ...kept })
  seed({ archivedDays: 2 })
  expect(await left(true)).toEqual({ gone: [false, false], reused: [false, false], ...kept })
  expect(await git(dir, ['branch', '--list', ss.gone.workspace.branch!])).toBe('')
  expect(await git(dir, ['branch', '--list', branch!])).not.toBe('')
})

test('prunable: a settled chat with no background task, no message waiting or undelivered, none on the line', () => {
  const idle = { status: 'idle' as const }
  expect(prunable(idle, { goes: false, named: false })).toBe(true)
  expect(prunable({ status: 'error' }, { goes: false, named: false })).toBe(true)
  expect(prunable({ status: 'working' }, { goes: false, named: false })).toBe(false)
  expect(prunable({ status: 'needs-approval' }, { goes: false, named: false })).toBe(false) // an open ask or approval
  expect(prunable(idle, { goes: true, named: false })).toBe(false) // a background task runs (Session.bg)
  expect(prunable({ ...idle, pending: 1 }, { goes: false, named: false })).toBe(false) // a message waits, or a hold start's undelivered one
  expect(prunable(idle, { goes: false, named: false, queued: true })).toBe(false) // queued messages wait in SQLite
  expect(prunable(idle, { goes: false, named: true })).toBe(false) // the factory line names it
})
