import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { asProjectId, asSessionId, asWorkspaceId } from '../ids.ts'
import { openDb } from './db.ts'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

// workspace.history tells whose a removed chat was: its kind outlives the row, for each of its agent sessions.
test('a removed chat keeps its kind by agent session; the human’s own keeps none', () => {
  const home = mkdtempSync(join(tmpdir(), 'dd-kinds-'))
  dirs.push(home)
  const db = openDb(home)
  db.insertProject({ id: asProjectId('p'), path: home, name: 'p', git: false, createdAt: 0 })
  db.insertWorkspace(
    {
      id: asWorkspaceId('w'),
      projectId: asProjectId('p'),
      repoPath: home,
      dir: home,
      mode: 'folder',
      name: 'w',
      branch: null,
      baseBranch: null,
    },
    false,
  )
  // next: a /clear's agent session; the first stays the chat's (agent_sessions)
  const chat = (id: string, a: string, opts: Parameters<typeof db.insert>[2], next?: string) => {
    const sid = asSessionId(id)
    db.insert(
      { id: sid, agent: 'claude', agentSessionId: a, status: 'idle', permission: 'bypass', title: id, createdAt: 0 },
      asWorkspaceId('w'),
      opts,
    )
    if (next) db.setAgentSessionId(sid, next)
    db.remove(sid)
  }
  chat('r', 'r1', { factory: true, reviewer: true }, 'r2')
  chat('b', 'b1', { factory: true })
  chat('h', 'h1', {})
  expect([...db.kinds('claude')].sort()).toEqual([
    ['b1', 'builder'],
    ['r1', 'reviewer'],
    ['r2', 'reviewer'],
  ])
  db.close()
})

// Session.kind: hostd derives it from what started the chat, so a client marks a factory chat (⚙) without its opts.
test('a live chat carries its kind: a builder’s, the human’s own', () => {
  const home = mkdtempSync(join(tmpdir(), 'dd-kinds-'))
  dirs.push(home)
  const db = openDb(home)
  db.insertProject({ id: asProjectId('p'), path: home, name: 'p', git: false, createdAt: 0 })
  db.insertWorkspace(
    {
      id: asWorkspaceId('w'),
      projectId: asProjectId('p'),
      repoPath: home,
      dir: home,
      mode: 'folder',
      name: 'w',
      branch: null,
      baseBranch: null,
    },
    false,
  )
  const chat = (id: string, opts: Parameters<typeof db.insert>[2]) =>
    db.insert(
      {
        id: asSessionId(id),
        agent: 'claude',
        agentSessionId: null,
        status: 'idle',
        permission: 'bypass',
        title: id,
        createdAt: 0,
      },
      asWorkspaceId('w'),
      opts,
    )
  chat('b', { factory: true })
  chat('h', {})
  expect([db.get(asSessionId('b'))?.kind, db.get(asSessionId('h'))?.kind]).toEqual(['builder', 'chat'])
  db.close()
})
