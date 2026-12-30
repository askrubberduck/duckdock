import { afterEach, expect, test } from 'bun:test'

import { HIT_OFF, HIT_ON, type MessageHit, type Params, type Session, type Workspace } from '../protocol.ts'
import { asSessionId, asWorkspaceId } from '../protocol/ids.ts'
import { until } from '../test-hostd.ts'
import { hostState, project, session, workspace } from './factory/lane-fixture.ts'
import { messageSearch, rowsOf, type Raw } from './search.ts'
import { resetStore, state } from './store.ts'

afterEach(resetStore)

const p = project('p', '/p')
const ws = (id: string, o: Partial<Workspace> = {}) => workspace(id, p, o)
const chat = session
const host = (name: string, wss: Workspace[], ss: Session[]) => hostState(name, [{ ...p }], wss, ss)
const hit = (host: string, session: string, seq: number, ts: number): Raw => ({
  host,
  m: { session: asSessionId(session), seq, ts, role: 'user', snippet: `${HIT_ON}x${HIT_OFF}` },
})

test("a moved chat's hit opens its copy on the host it moved to, and the copy's own hit is the same row", () => {
  const src = ws('w1', { archivedAt: 1, movedTo: { host: 'b', workspace: asWorkspaceId('w9') } }),
    dst = ws('w9')
  const hosts = [
    host('a', [src], [chat('s1', src)]),
    host('b', [dst], [chat('c1', dst, { movedFrom: { host: 'a', session: asSessionId('s1') } })]),
  ]
  const rows = rowsOf([hit('a', 's1', 5, 10), hit('b', 'c1', 5, 10)], hosts)
  expect(rows.map((r) => [r.id, r.archived])).toEqual([['b/c1#5', false]])
  hosts[1]!.connected = false // the copy's host away: the archived source opens
  expect(rowsOf([hit('a', 's1', 5, 10)], hosts).map((r) => [r.id, r.archived])).toEqual([['a/s1#5', true]])
})

test('recent: pages per host merged by key; a row shows only once no page left can come above it', async () => {
  const w = ws('w')
  state.hosts = [host('a', [w], [chat('sa', w)]), host('b', [w], [chat('sb', w)])]
  // a: 100 hits at ts 200..101 in pages of 50; b: 50 at ts 150..101 then 1 more at ts 50.
  const all: Record<string, MessageHit[]> = {
    a: Array.from({ length: 100 }, (_, i) => hit('a', 'sa', 100 - i, 200 - i).m),
    b: [...Array.from({ length: 50 }, (_, i) => hit('b', 'sb', 51 - i, 150 - i).m), hit('b', 'sb', 1, 50).m],
  }
  const asked: string[] = []
  const client = {
    call: (h: string, _m: string, q: Params<'session.search'>) => {
      asked.push(`${h}${q.after ? `<${q.after.ts}` : ''}`)
      const rest = all[h]!.filter((m) => !q.after || m.ts < q.after.ts)
      return Promise.resolve({ hits: rest.slice(0, 50), total: all[h]!.length })
    },
  } as never
  let n = 0
  const s = messageSearch(client, 'recent', () => n++)
  s.set('kettle')
  await until(() => s.get().rows.length, 2000, 'the first pages') // past the typing wait
  let f = s.get()
  // a's last is ts 151, b's 101: only rows at 151 and above are final
  expect(f.rows.map((r) => r.m.ts)).toEqual(Array.from({ length: 50 }, (_, i) => 200 - i))
  expect(f.total).toBe(151)
  expect(f.more).toBe(true)
  await s.more() // a's next page: both end at ts 101, b's first by host; 149 rows final, 50 or more new
  expect(asked).toEqual(['a', 'b', 'a<151'])
  expect(s.get().rows.length).toBe(149)
  await s.more()
  f = s.get()
  expect(asked).toEqual(['a', 'b', 'a<151', 'b<101', 'a<101'])
  expect(f.rows.length).toBe(151)
  expect(f.rows.map((r) => r.m.ts)).toEqual([...f.rows.map((r) => r.m.ts)].sort((x, y) => y - x))
  expect(f.more).toBe(false)
  expect(n).toBeGreaterThan(0)
})
