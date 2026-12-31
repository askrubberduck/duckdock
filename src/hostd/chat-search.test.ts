import { afterEach, expect, test } from 'bun:test'

import { HIT_OFF, HIT_ON, type MessageHit } from '../protocol.ts'
import { asSessionId } from '../protocol/ids.ts'
import { openDb } from './db.ts'
import { chat, cleanup, client, repo, start, temp, waitStatus } from './hostd-harness.ts'

afterEach(cleanup)

type Found = { hits: MessageHit[]; total: number }

// session.search over hostd: the echo agent's chats, one archived and one removed.
test("session.search finds a chat's messages, an archived workspace's too, and none of a removed chat", async () => {
  const c = await client((await start(await temp())).path)
  const a = await chat(c, await repo(), 'worktree'),
    b = await chat(c, await repo(), 'folder')
  for (const [s, text] of [
    [a, 'where did we fix flock on macOS'],
    [b, 'the flock lock again'],
  ] as const) {
    await c.call('session.send', { session: s.id, text })
    await waitStatus(c, s.id, 'idle')
  }
  const find = (q: string, mode = 'best') => c.call<Found>('session.search', { q, mode })

  const r = await find('flock')
  expect(r.total).toBe(4) // each chat's user message and the agent's echo of it
  const mine = r.hits.find((h) => h.session === a.id && h.role === 'user')!
  expect(mine.snippet).toBe(`where did we fix ${HIT_ON}flock${HIT_OFF} on macOS`)
  expect(r.hits.filter((h) => h.role === 'agent').map((h) => h.snippet)).toContainEqual(
    `…o: where did we fix ${HIT_ON}flock${HIT_OFF} on macOS`,
  )
  expect((await find('fix mac')).hits.map((h) => h.session)).toEqual([a.id, a.id]) // all words; the last a prefix
  expect((await find('"flock" OR x')).total).toBe(0) // FTS5 syntax is a word like any other

  await c.call('workspace.archive', { id: a.workspace.id, force: true })
  expect((await find('macos')).hits.map((h) => h.session)).toEqual([a.id, a.id])

  await c.call('session.remove', { session: b.id })
  const left = await find('flock', 'recent')
  expect(left.total).toBe(2)
  expect(left.hits.map((h) => h.session)).toEqual([a.id, a.id])
  expect(left.hits[0]!.seq).toBeGreaterThan(left.hits[1]!.seq) // newest first
})

// The index in the DB: what it holds, rewinds, the recent mode's cursor, and a DB made before it existed.
test('chat_search: only the chat messages, rewound ones left out, paged below the cursor, backfilled once', async () => {
  const home = await temp()
  let db = openDb(home)
  const s = asSessionId('s1')
  for (const x of ['TABLE chat_search', 'TRIGGER chat_search_add']) db.raw.run(`DROP ${x}`) // as a build before search left it
  db.appendEvent(s, { type: 'user', text: 'old kettle' })
  db.raw.run(`INSERT INTO sessions (id, workspace_id, agent, status, permission, title, created_at, opts)
    VALUES ('old', 'w', 'claude', 'idle', 'ask', 't', 1, '{"box":{"auto":[{}]}}')`)
  db.close()
  db = openDb(home)
  const find = (q: string, after?: MessageHit) =>
    db.search({ q, mode: after ? 'recent' : 'best', ...(after && { after }) })
  expect([find('kettle').total, db.sessionOpts(asSessionId('old')).box]).toEqual([1, { pool: true }]) // before 0.18.0: auto

  db.appendEvent(s, { type: 'assistant_text', text: 'a deployment failed' })
  expect(find('deploy').total).toBe(1) // a word typed part-way: no stemmer between it and the text
  expect(find('deplo').total).toBe(1)
  db.appendEvent(s, { type: 'assistant_text', text: 'kettle by a subagent', parent: 't1' })
  db.appendEvent(s, { type: 'user', text: 'kettle relayed', relay: 'm1' })
  db.appendEvent(s, { type: 'thinking', text: 'kettle thoughts' })
  db.appendEvent(s, { type: 'tool_result', id: 't', output: 'kettle', isError: false })
  expect(find('kettle').total).toBe(1)

  const kept = db.appendEvent(s, { type: 'assistant_text', text: 'new kettle' }) // seq 7
  db.appendEvent(s, { type: 'user', text: 'kettle gone' }) // seq 8, rewound away below
  db.appendEvent(s, { type: 'rewound', to: 7 })
  db.appendEvent(s, { type: 'user', text: 'kettle after' }) // seq 10
  const all = find('kettle')
  expect(all.hits.map((h) => h.seq).sort((a, b) => a - b)).toEqual([1, 7, 10])
  const [top] = db.search({ q: 'kettle', mode: 'recent' }).hits
  expect(top!.seq).toBe(10)
  expect(find('kettle', top).hits.map((h) => h.seq)).toEqual([kept.seq, 1])

  db.remove(s)
  expect(find('kettle').total).toBe(0)
})
