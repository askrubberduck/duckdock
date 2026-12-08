import { Database } from 'bun:sqlite'
import { afterAll, afterEach, beforeAll, expect, spyOn, test } from 'bun:test'
import * as fs from 'node:fs'
import { appendFileSync, mkdirSync, realpathSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'

import type { ProjectId, SessionId, UsageReport } from '../protocol.ts'
import { keyId } from './accounts.ts'
import { openDb } from './db.ts'
import {
  chat,
  claudeTranscript,
  cleanup,
  client,
  M1,
  manual,
  repo,
  said,
  start,
  temp,
  waitStatus,
  withClaudeDir,
} from './hostd-harness.ts'
import { vendorData } from './proc.ts'
import { agyDb, gen, ocBill, ocUser, opencodeDb, withVendorData } from './usage-fixtures.ts'
import { CHUNK, createScanner, pacing, parseClaude, parseCodex, STEP } from './usage-scan.ts'

afterEach(cleanup)
// A key in hostd's env: the scanner's claude account resolves without running `claude`.
const savedKey = process.env.ANTHROPIC_API_KEY
beforeAll(() => void (process.env.ANTHROPIC_API_KEY = 'test'))
afterAll(
  () =>
    void (savedKey === undefined ? delete process.env.ANTHROPIC_API_KEY : (process.env.ANTHROPIC_API_KEY = savedKey)),
)

const u = (i: number, o: number) => ({
  input_tokens: i,
  output_tokens: o,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
})
const line = (o: object) => JSON.stringify({ sessionId: 'S', cwd: '/r/duck', ...o })
const ev = (type: string, payload: object, ts = '2026-10-27T10:00:00Z') =>
  JSON.stringify({ timestamp: ts, type, payload })
const tok = (i: number, c: number, o: number) =>
  ev('event_msg', {
    type: 'token_count',
    info: {
      last_token_usage: {
        input_tokens: i,
        cached_input_tokens: c,
        cache_write_input_tokens: 0,
        output_tokens: o,
        reasoning_output_tokens: 0,
        total_tokens: i + o,
      },
    },
  })

test('claude: turns by real user prompts, repeated blocks once, tool results and compact summaries are not turns, subagents join their turn', () => {
  const lines = [
    line({ type: 'user', timestamp: '2026-10-27T10:00:00Z', gitBranch: 'feat/x', message: { content: 'hi' } }),
    line({
      type: 'assistant',
      timestamp: '2026-10-27T10:00:01Z',
      message: { id: 'm1', model: 'claude-opus-5-5', usage: u(1, 2) },
    }),
    line({
      type: 'assistant',
      timestamp: '2026-10-27T10:00:02Z',
      message: { id: 'm1', model: 'claude-opus-5-5', usage: u(1, 5) },
    }),
    line({
      type: 'user',
      timestamp: '2026-10-27T10:00:03Z',
      message: { content: [{ type: 'tool_result', content: 'x' }] },
    }),
    line({ type: 'user', isMeta: true, timestamp: '2026-10-27T10:00:04Z', message: { content: 'meta' } }),
    line({
      type: 'user',
      isCompactSummary: true,
      timestamp: '2026-10-27T10:00:05Z',
      message: { content: 'summary of the chat so far' },
    }),
    line({ type: 'user', timestamp: '2026-10-27T11:00:00Z', message: { content: [{ type: 'text', text: 'again' }] } }),
    line({
      type: 'assistant',
      timestamp: '2026-10-27T11:00:01Z',
      message: { id: 'm2', model: 'claude-opus-5-5', usage: u(3, 3) },
    }),
  ]
  const sub = [
    line({
      type: 'assistant',
      isSidechain: true,
      timestamp: '2026-10-27T10:00:02Z',
      message: { id: 's1', model: 'claude-haiku-5-5', usage: u(7, 7) },
    }),
  ]
  const p = parseClaude(lines, [sub])!
  expect([p.agentSession, p.cwd, p.turns.length]).toEqual(['S', '/r/duck', 2])
  expect(p.turns[0]!.usage.map((x) => [x.model, x.tokens.out]).sort()).toEqual([
    ['claude-haiku-5-5', 7],
    ['claude-opus-5-5', 5],
  ])
  expect([p.turns[0]!.ts, p.turns[0]!.branch, p.turns[1]!.branch]).toEqual([
    Date.parse('2026-10-27T10:00:00Z'),
    'feat/x',
    undefined,
  ])
})

test('codex: turns by task_started, model from settings, cached input apart, account from session_meta', () => {
  const p = parseCodex([
    ev('session_meta', { id: 'C', cwd: '/r/duck', creator_account_id: 'acc-1', git: { branch: 'main' } }),
    ev('event_msg', { type: 'task_started' }),
    ev('event_msg', { type: 'thread_settings_applied', thread_settings: { model: 'gpt-6.1-sol' } }),
    tok(100, 60, 10),
    tok(50, 50, 5),
    ev('event_msg', { type: 'token_count', info: null }),
    ev('event_msg', { type: 'task_started' }, '2026-10-28T10:00:00Z'),
    ev('turn_context', { model: 'gpt-6.1-terra' }),
    tok(10, 0, 1),
  ])!
  expect([p.agentSession, p.account, p.turns.length]).toEqual(['C', 'acc-1', 2])
  expect(p.turns[0]!.usage).toEqual([
    { model: 'gpt-6.1-sol', tokens: { in: 40, out: 15, cacheRead: 110, cacheWrite: 0 } },
  ])
  expect([p.turns[1]!.ts, p.turns[1]!.branch, p.turns[1]!.usage[0]!.model]).toEqual([
    Date.parse('2026-10-28T10:00:00Z'),
    'main',
    'gpt-6.1-terra',
  ])
})

test('codex: a repeated cumulative snapshot adds nothing; a smaller total is a reset', () => {
  const snap = (ti: number, to: number, li: number, lo: number) =>
    ev('event_msg', {
      type: 'token_count',
      info: {
        total_token_usage: { input_tokens: ti, cached_input_tokens: 0, output_tokens: to },
        last_token_usage: { input_tokens: li, cached_input_tokens: 0, output_tokens: lo },
      },
    })
  const p = parseCodex([
    ev('session_meta', { id: 'C', cwd: '/r' }),
    ev('turn_context', { model: 'gpt-6.1-sol' }),
    ev('event_msg', { type: 'task_started' }),
    snap(100, 10, 100, 10),
    snap(100, 10, 100, 10),
    ev('event_msg', { type: 'task_started' }),
    snap(150, 15, 50, 5),
    snap(30, 3, 30, 3), // reset: 30 new
  ])!
  expect(p.turns.map((t) => [t.usage[0]!.tokens.in, t.usage[0]!.tokens.out])).toEqual([
    [100, 10],
    [80, 8],
  ])
})

test('transcripts retain long-context requests when summing a turn', () => {
  const claude = parseClaude([
    line({ type: 'user', sessionId: 'S', message: { content: 'hi' } }),
    line({ type: 'assistant', message: { id: 'm', model: 'claude-haiku-5-5', usage: u(100_001, 10) } }),
  ])!
  expect(claude.turns[0]!.usage[0]!.long).toEqual({ in: 100_001, out: 10, cacheRead: 0, cacheWrite: 0 })
  const codex = parseCodex([
    ev('session_meta', { id: 'C', cwd: '/r' }),
    ev('turn_context', { model: 'gpt-6.1-sol' }),
    ev('event_msg', { type: 'task_started' }),
    tok(272_001, 0, 10),
  ])!
  expect(codex.turns[0]!.usage[0]!.long).toEqual({ in: 272_001, out: 10, cacheRead: 0, cacheWrite: 0 })
})

// The scanner in-process, over <home>/claude (claude's projects) and <home>/codex (codex's sessions).
function scanner(home: string) {
  const db = openDb(home)
  const s = createScanner({
    db: db.raw,
    dbApi: db,
    home,
    roots: () => ({
      claude: [join(home, 'claude')],
      codex: [join(home, 'codex')],
      grok: [],
      opencode: [vendorData.opencode({})],
      antigravity: [vendorData.antigravity({})],
    }),
    account: async (agent) => ({ id: 'acc', agent, kind: 'other' }),
  })
  const rows = () =>
    db.raw
      .query(`
        SELECT agent, agent_session, turn, model, tokens_in, tokens_out, cache_read, cache_write
        FROM usage
        ORDER BY agent, agent_session, turn, model
      `)
      .all()
  return { scan: s.run, rows, close: () => db.close() }
}
const ts = (s: number) => new Date(Date.UTC(2026, 9, 27, 10) + s * 1000).toISOString()
const pad = 'x'.repeat(300) // a line past the head's 1 KB soon
const prompt = (s: number) => line({ type: 'user', timestamp: ts(s), message: { content: `p${s} ${pad}` } })
const reply = (s: number, id: string | null, o: number, model = 'claude-opus-5-5') =>
  line({ type: 'assistant', timestamp: ts(s), message: { ...(id && { id }), model, usage: u(1, o), content: pad } })

test('a transcript appended in steps, its subagents and a codex rollout too, reports what one whole parse does', async () => {
  // Steps: [main lines, subagent lines, codex lines]; a message goes on across steps, a line is cut mid-way.
  const steps: [string[], string[], string[]][] = [
    [
      [prompt(0), reply(1, 'a', 1), reply(2, 'a', 3), reply(3, null, 2)],
      [reply(2, 's1', 7, 'claude-haiku-5-5')],
      [
        ev('session_meta', { id: 'C', cwd: '/r/duck', git: { branch: 'main' } }),
        ev('turn_context', { model: 'gpt-6.1-sol' }),
        ev('event_msg', { type: 'task_started' }, ts(0)),
      ],
    ],
    [
      [reply(4, 'a', 9), reply(5, null, 4), prompt(10), reply(11, 'b', 2)],
      [reply(12, 's2', 5, 'claude-haiku-5-5')],
      [
        ev('event_msg', {
          type: 'token_count',
          info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 20, output_tokens: 10 } },
        }),
      ],
    ],
    [
      [reply(12, 'b', 6), prompt(20), reply(21, 'c', 1)],
      [reply(22, 's3', 3, 'claude-haiku-5-5')],
      [
        ev('event_msg', {
          type: 'token_count',
          info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 20, output_tokens: 10 } },
        }),
        ev('event_msg', { type: 'task_started' }, ts(30)),
        ev('event_msg', {
          type: 'token_count',
          info: { total_token_usage: { input_tokens: 150, cached_input_tokens: 20, output_tokens: 18 } },
        }),
      ],
    ],
  ]
  const write = async (home: string, upTo: number, cut: boolean) => {
    const files = [
      join(home, 'claude/p/S.jsonl'),
      join(home, 'claude/p/S/subagents/agent-1.jsonl'),
      join(home, 'codex/2026/10/27/rollout-C.jsonl'),
    ]
    for (const [i, f] of files.entries()) {
      mkdirSync(join(f, '..'), { recursive: true })
      const text = steps
        .slice(0, upTo)
        .map((st) => st[i]!.map((l) => l + '\n').join(''))
        .join('')
      const next = steps[upTo]?.[i]?.[0]
      writeFileSync(f, cut && next ? text + next.slice(0, 40) : text) // the next line half-written
    }
  }
  const stepped = await temp(),
    whole = await temp()
  const a = scanner(stepped)
  for (let k = 1; k <= steps.length; k++) {
    await write(stepped, k, true)
    await a.scan()
  }
  await write(whole, steps.length, false)
  const b = scanner(whole)
  await b.scan()
  expect(a.rows().length).toBe(8)
  expect(a.rows()).toEqual(b.rows())
  a.close()
  b.close()
})

test('a grown transcript is read from its offset on; a truncated or replaced one is parsed whole once', async () => {
  const home = await temp(),
    f = join(home, 'claude/p/S.jsonl')
  mkdirSync(join(f, '..'), { recursive: true })
  const head = [prompt(0), reply(1, 'a', 1), prompt(10), reply(11, 'b', 2), prompt(20)]
  writeFileSync(f, head.map((l) => l + '\n').join(''))
  const s = scanner(home)
  await s.scan()
  const out = () =>
    (s.rows() as { agent_session: string; turn: number; tokens_out: number }[]).map((r) => [
      r.agent_session,
      r.turn,
      r.tokens_out,
    ])
  // Turn 3's prompt blanked in place, past the head: read again, its reply would join turn 2.
  const text = head.map((l) => l + '\n').join(''),
    at = text.indexOf(head[4]!)
  expect(at).toBeGreaterThan(1024)
  writeFileSync(f, text.slice(0, at) + ' '.repeat(head[4]!.length) + text.slice(at + head[4]!.length))
  appendFileSync(f, reply(21, 'c', 5) + '\n')
  await s.scan()
  expect(out()).toEqual([
    ['S', -3, 5],
    ['S', -2, 2],
    ['S', -1, 1],
  ])
  // Truncated: below the offset, parsed whole: a new turn after turn 1 is turn 2 again.
  const cut = [prompt(0), reply(1, 'a', 1), prompt(30), reply(31, 'd', 8)].map((l) => l + '\n').join('')
  writeFileSync(f, cut)
  await s.scan()
  expect(out()).toEqual([
    ['S', -3, 5],
    ['S', -2, 8],
    ['S', -1, 1],
  ])
  // Replaced: as long, its mtime kept, another head (another session).
  const { atimeMs, mtimeMs } = statSync(f)
  writeFileSync(f, cut.replaceAll('"sessionId":"S"', '"sessionId":"T"'))
  utimesSync(f, atimeMs / 1000, mtimeMs / 1000)
  expect(statSync(f).mtimeMs).toBe(mtimeMs)
  await s.scan()
  expect(out().filter((r) => r[0] === 'T')).toEqual([
    ['T', -2, 8],
    ['T', -1, 1],
  ])
  // Grown, its mtime kept: read all the same, a repeated message's usage updated.
  const kept = statSync(f)
  appendFileSync(f, reply(32, 'd', 9).replace('"sessionId":"S"', '"sessionId":"T"') + '\n')
  utimesSync(f, kept.atimeMs / 1000, kept.mtimeMs / 1000)
  await s.scan()
  expect(out().filter((r) => r[0] === 'T')).toEqual([
    ['T', -2, 9],
    ['T', -1, 1],
  ])
  s.close()
})

test('a scan of a 100 MB transcript yields after every chunk it reads and every STEP bytes it prunes', async () => {
  const home = await temp(),
    f = join(home, 'claude/p/S.jsonl')
  mkdirSync(join(f, '..'), { recursive: true })
  // 2 MB of 1 KB lines (100 turns), then a turn each with a line past a chunk: a long string, a long run of escaped
  // quotes, a tool call's input of a long array of numbers (2 MB each), a run of 94 MB of backslashes.
  const big = 'y'.repeat(1_000),
    ls: string[] = []
  for (let i = 0; i < 100; i++) {
    ls.push(prompt(i * 100))
    for (let k = 1; k < 20; k++)
      ls.push(
        line({
          type: 'assistant',
          timestamp: ts(i * 100 + k),
          message: { id: `m${i}-${k}`, model: 'claude-opus-5-5', usage: u(1, 1), content: big },
        }),
      )
  }
  const huge = (at: number, block: object, fill: string) => [
    prompt(at),
    line({
      type: 'assistant',
      timestamp: ts(at + 1),
      message: { id: `h${at}`, model: 'claude-opus-5-5', usage: u(1, 3), content: [block] },
    }).replace('"@"', fill),
  ]
  const text = { type: 'text', text: '@' }
  ls.push(
    ...huge(1e5, text, JSON.stringify('z'.repeat(2e6))),
    ...huge(2e5, text, JSON.stringify('"'.repeat(1e6))),
    ...huge(3e5, text, JSON.stringify('\\'.repeat(47e6))),
    ...huge(4e5, { type: 'tool_use', id: 't', name: 'x', input: { data: '@' } }, `[${'1,'.repeat(1e6)}1]`),
  )
  writeFileSync(f, ls.join('\n') + '\n')
  ls.length = 0
  expect(statSync(f).size).toBeGreaterThan(1e8)
  const s = scanner(home)
  // Every pace() yields; counted: the yields, and the bytes read between two of them. No clock: the code's own work.
  let yields = 0,
    read = 0,
    most = 0
  const realRead = fs.readSync,
    realSleep = Bun.sleep
  const spies = [
    spyOn(Bun, 'sleep').mockImplementation((ms) => (yields++, (read = 0), realSleep(ms))),
    spyOn(fs, 'readSync').mockImplementation(((...a: Parameters<typeof realRead>) => {
      const n = realRead(...a)
      most = Math.max(most, (read += n))
      return n
    }) as typeof realRead),
  ]
  pacing.ms = 0
  try {
    await s.scan()
    appendFileSync(f, prompt(5e5) + '\n' + reply(5e5 + 1, 'z', 7) + '\n')
    await s.scan()
  } finally {
    pacing.ms = 10
    for (const x of spies) x.mockRestore()
  }
  const rows = s.rows() as { turn: number; tokens_out: number }[]
  expect(rows.length).toBe(105)
  expect(rows.filter((r) => r.turn <= -101).map((r) => [r.turn, r.tokens_out])).toEqual([
    [-105, 7],
    [-104, 3],
    [-103, 3],
    [-102, 3],
    [-101, 3],
  ])
  // At most two chunks read between yields (a chunk of no newline, then the next, looking for its line's end), and a
  // yield every STEP bytes on average: prune walks the long lines' 99 MB without a read, a yield each STEP of them.
  expect(most).toBeLessThanOrEqual(2 * CHUNK)
  expect(yields).toBeGreaterThanOrEqual(statSync(f).size / STEP)
  s.close()
}, 60_000)

const all = { from: 0, to: Date.now() + 86_400_000, by: 'day' as const, tz: 'UTC' }
const report = (c: Awaited<ReturnType<typeof client>>) => c.call<UsageReport>('usage.report', all)
const said1 = said('hi'),
  said2 = said('more')
const replied = (id: string, i: number, o: number) => ({
  type: 'assistant',
  message: { id, model: 'claude-opus-5-5', usage: u(i, o), content: [] },
})
// claudeTranscript's entry i is at 1e12 + i s.
const transcript = (home: string, cwd: string, id = M1) =>
  claudeTranscript(home, id, cwd, [said1, replied('a', 10, 1), said2, replied('b', 20, 2)])

test("a transcript outside duckdock is reported as external, under its folder's name; a rescan adds nothing", async () => {
  const home = await temp()
  await withClaudeDir(home, async () => {
    const cwd = join(home, 'elsewhere')
    claudeTranscript(home, 'e0000000-0000-4000-8000-000000000001', cwd, [
      said1,
      replied('a', 10, 1),
      said2,
      replied('b', 20, 2),
    ])
    const c = await client((await start(home)).path)
    const r = await report(c)
    expect(r.rows.map((x) => [x.state, x.project.name, x.messages, x.tokens.in, x.estimated, x.assumed])).toEqual([
      ['external', 'elsewhere', 2, 30, true, false], // assumed only with two real accounts to choose from
    ])
    appendFileSync(
      join(home, '.claude/projects/-x/e0000000-0000-4000-8000-000000000001.jsonl'),
      '{"type":"last-prompt"}\n',
    )
    expect((await report(c)).rows).toEqual(r.rows)
    c.close()
  })
})

const T5 = { in: 5, out: 5, cacheRead: 0, cacheWrite: 0 }
const sum = (r: UsageReport) => [
  r.rows.reduce((n, x) => n + x.messages, 0),
  r.rows.reduce((n, x) => n + x.tokens.in, 0),
]

test('an outside turn read half-written gets its full tokens on the next scan', async () => {
  const home = await temp()
  await withClaudeDir(home, async () => {
    const id = 'e0000000-0000-4000-8000-000000000002',
      cwd = join(home, 'elsewhere')
    claudeTranscript(home, id, cwd, [said1, replied('a', 10, 1), said2, replied('b', 20, 2)])
    const c = await client((await start(home)).path)
    expect(sum(await report(c))).toEqual([2, 30])
    claudeTranscript(home, id, cwd, [said1, replied('a', 10, 1), said2, replied('b', 20, 2), replied('c', 7, 1)]) // turn 2 went on
    expect(sum(await report(c))).toEqual([2, 37])
    c.close()
  })
})

// A transcript entry written at ms.
const at = (e: object, ms: number) => ({ ...e, timestamp: new Date(ms).toISOString() })

async function liveTurn(c: Awaited<ReturnType<typeof client>>, m: ReturnType<typeof manual>, id: string, text = 'hi') {
  await c.call('session.send', { session: id, text })
  m.emit({ type: 'turn_complete', usage: [{ model: 'claude-opus-5-5', tokens: T5 }] })
  await waitStatus(c, id, 'idle')
}

test("a chat's live turn covers its transcript turns, removed and read again too", async () => {
  const home = await temp()
  await withClaudeDir(home, async () => {
    const m = manual()
    const c = await client((await start(home, m.factory)).path)
    const s = await chat(c, await temp(), 'folder', { agent: 'claude' })
    const t0 = Date.now()
    await liveTurn(c, m, s.id)
    const before = await report(c)
    // A prompt sent mid-turn joins it: both are the live turn's.
    claudeTranscript(home, M1, s.workspace.dir, [
      at(said1, t0),
      replied('a', 10, 1),
      at(said2, t0 + 100),
      replied('b', 20, 2),
    ])
    expect(await report(c)).toEqual(before)
    // The chat removed, its live rows stay: the transcript, read again, is still not counted twice.
    await c.call('project.remove', { id: s.workspace.projectId, force: true })
    appendFileSync(join(home, '.claude/projects/-x', `${M1}.jsonl`), '{"type":"last-prompt"}\n')
    expect(sum(await report(c))).toEqual(sum(before))
    c.close()
  })
})

test("a released chat's turns in the agent's own TUI, after its live turns, are taken under the chat", async () => {
  const home = await temp()
  await withClaudeDir(home, async () => {
    const m = manual()
    const c = await client((await start(home, m.factory)).path)
    const s = await chat(c, await temp(), 'folder', { agent: 'claude' })
    const t0 = Date.now()
    await liveTurn(c, m, s.id)
    claudeTranscript(home, M1, s.workspace.dir, [
      at(said1, t0),
      replied('a', 10, 1),
      at(said2, Date.now() + 60_000),
      replied('b', 20, 2),
    ])
    const r = await report(c)
    expect(sum(r)).toEqual([2, 25])
    expect(r.rows.map((x) => [x.state, x.project.id])).toEqual([['live', s.workspace.projectId]])
    c.close()
  })
})

test("a transcript turn of a chat's turn still running waits for its live row", async () => {
  const home = await temp()
  await withClaudeDir(home, async () => {
    const m = manual()
    const c = await client((await start(home, m.factory)).path)
    const s = await chat(c, await temp(), 'folder', { agent: 'claude' })
    const t0 = Date.now()
    await c.call('session.send', { session: s.id, text: 'hi' })
    await waitStatus(c, s.id, 'working')
    claudeTranscript(home, M1, s.workspace.dir, [at(said1, t0), replied('a', 10, 1)])
    expect(sum(await report(c))).toEqual([0, 0])
    // The file is read to its end all the same: the next scan goes on from there, its held turns in the state.
    const f = join(home, '.claude/projects/-x', `${M1}.jsonl`)
    const cur = () => {
      const db = new Database(join(home, 'state.db'), { readonly: true })
      const r = db.query('SELECT mtime, offset, state FROM usage_cursor WHERE path = ?').get(f) as {
        mtime: number
        offset: number
        state: string
      }
      db.close()
      return [r.mtime, r.offset, (JSON.parse(r.state) as { held: { turn: number }[] }).held.map((t) => t.turn)]
    }
    expect(cur()).toEqual([-1, statSync(f).size, []])
    claudeTranscript(home, M1, s.workspace.dir, [
      at(said1, t0),
      replied('a', 10, 1),
      at(said2, t0 + 100),
      replied('b', 20, 2),
    ])
    expect(sum(await report(c))).toEqual([0, 0])
    expect(cur()).toEqual([-1, statSync(f).size, [1]])
    m.emit({ type: 'turn_complete', usage: [{ model: 'claude-opus-5-5', tokens: T5 }] })
    await waitStatus(c, s.id, 'idle')
    expect(sum(await report(c))).toEqual([1, 5])
    c.close()
  })
})

test('a transcript turn left to a running turn is taken after a restart cut that turn short: its file was not marked read', async () => {
  const home = await temp()
  await withClaudeDir(home, async () => {
    const m = manual()
    const server = await start(home, m.factory)
    let c = await client(server.path)
    const s = await chat(c, await temp(), 'folder', { agent: 'claude' })
    const t0 = Date.now()
    await c.call('session.send', { session: s.id, text: 'hi' })
    await waitStatus(c, s.id, 'working')
    claudeTranscript(home, M1, s.workspace.dir, [at(said1, t0), replied('a', 10, 1)])
    expect(sum(await report(c))).toEqual([0, 0])
    c.close()
    await server.stop() // the turn never ends: no live row
    c = await client((await start(home, m.factory)).path)
    expect(sum(await report(c))).toEqual([1, 10])
    c.close()
  })
})

test("upgrade: a chat's turn that ended seconds ago with no live row is taken from its transcript at once", async () => {
  const home = await temp()
  await withClaudeDir(home, async () => {
    const m = manual()
    const server = await start(home, m.factory)
    let c = await client(server.path)
    const s = await chat(c, await temp(), 'folder', { agent: 'claude' })
    const t0 = Date.now()
    await liveTurn(c, m, s.id)
    c.close()
    await server.stop()
    const db = openDb(home)
    db.raw.run('DELETE FROM usage') // what the previous version left: no live rows
    db.close()
    claudeTranscript(home, M1, s.workspace.dir, [at(said1, t0), replied('a', 10, 1)])
    c = await client((await start(home, m.factory)).path)
    expect(sum(await report(c))).toEqual([1, 10])
    c.close()
  })
})

// A chat that ran one turn (so it has agent session M1 and a turn_end), then hostd restarted with the DB changed by
// edit, its usage rows gone: what a hostd upgraded over older chats sees.
async function oldChat(
  home: string,
  m: ReturnType<typeof manual>,
  agent: string,
  edit: (db: ReturnType<typeof openDb>, session: SessionId) => void = () => {},
) {
  const server = await start(home, m.factory)
  const c = await client(server.path)
  const s = await chat(c, await temp(), 'folder', { agent })
  await c.call('session.send', { session: s.id, text: 'hi' })
  m.emit({ type: 'turn_complete' })
  await waitStatus(c, s.id, 'idle')
  c.close()
  await server.stop()
  const db = openDb(home)
  db.raw.run('UPDATE events SET ts = ? WHERE session_id = ?', [1e12, s.id])
  db.raw.run('DELETE FROM usage')
  db.setSettings('host', { retentionDays: 'off' }) // events from 2001: the default retention would drop them at start
  edit(db, s.id)
  db.close()
  return { s, c: await client((await start(home, m.factory)).path) }
}

test("a duckdock chat's turns from before usage are backfilled under its project; missing until its transcript shows", async () => {
  const home = await temp()
  await withClaudeDir(home, async () => {
    const { s, c } = await oldChat(home, manual(), 'claude')
    expect(await report(c)).toMatchObject({ rows: [], missing: 1, scanning: false })
    transcript(home, s.workspace.dir)
    const r = await report(c)
    expect(r.rows.map((x) => [x.state, x.project.id, x.messages, x.tokens.in])).toEqual([
      ['live', s.workspace.projectId, 2, 30],
    ])
    expect(r.missing).toBe(0)
    c.close()
  })
})

test("a chat's turns under the agent session a /clear replaced are the chat's", async () => {
  const home = await temp()
  await withClaudeDir(home, async () => {
    const { s, c } = await oldChat(home, manual(), 'claude', (db, id) => db.setAgentSessionId(id, 'after-clear'))
    transcript(home, s.workspace.dir)
    const r = await report(c)
    expect(r.rows.map((x) => [x.state, x.project.id, x.messages, x.tokens.in])).toEqual([
      ['live', s.workspace.projectId, 2, 30],
    ])
    c.close()
  })
})

test("a claude --fork-session transcript's copies of its source's turns are counted once", async () => {
  // Real transcripts, trimmed to their turns' lines: `claude -p` (one turn), then `--resume <it> --fork-session` (one).
  const home = await temp()
  mkdirSync(join(home, 'claude/p'), { recursive: true })
  for (const f of ['source', 'fork']) {
    const text = await Bun.file(join(import.meta.dir, 'fixtures/claude-fork', `${f}.jsonl`)).text()
    writeFileSync(join(home, 'claude/p', `${JSON.parse(text.split('\n')[0]!).sessionId}.jsonl`), text)
  }
  const s = scanner(home)
  await s.scan()
  expect((s.rows() as { tokens_out: number }[]).map((r) => r.tokens_out).sort()).toEqual([3, 36])
  s.close()
})

test("a fork's copy of a chat's live turn, read before the chat's transcript, is dropped once that shows", async () => {
  const home = await temp()
  await withClaudeDir(home, async () => {
    const m = manual()
    const c = await client((await start(home, m.factory)).path)
    const s = await chat(c, await temp(), 'folder', { agent: 'claude' })
    const t0 = Date.now()
    await liveTurn(c, m, s.id)
    const src = [at(said1, t0), replied('a', 10, 1)]
    // The fork keeps the source's lines (uuids and times) under its own id, then runs a turn of its own.
    const copy = [0, 1].map((i) => ({
      ...src[i]!,
      uuid: `${M1.slice(-8)}-0000-4000-8000-${String(i).padStart(12, '0')}`,
    }))
    claudeTranscript(home, 'f0000000-0000-4000-8000-000000000001', join(home, 'elsewhere'), [
      ...copy,
      said2,
      replied('c', 7, 1),
    ])
    expect(sum(await report(c))).toEqual([3, 22])
    claudeTranscript(home, M1, s.workspace.dir, src)
    expect(sum(await report(c))).toEqual([2, 12])
    c.close()
  })
})

test('a chat whose session settings set its own CLAUDE_CONFIG_DIR has its transcript read there, under the chat', async () => {
  const home = await temp(),
    own = await temp()
  const { s, c } = await oldChat(home, manual(), 'claude', (db, id) =>
    db.setSessionOpts(id, { ...db.sessionOpts(id), env: { CLAUDE_CONFIG_DIR: join(own, '.claude') } }),
  )
  transcript(own, s.workspace.dir)
  const r = await report(c)
  expect(r.rows.map((x) => [x.state, x.project.id, x.messages, x.tokens.in])).toEqual([
    ['live', s.workspace.projectId, 2, 30],
  ])
  c.close()
})

test('an old chat with a new live turn keeps its earlier turns from the transcript', async () => {
  const home = await temp()
  await withClaudeDir(home, async () => {
    const m = manual()
    const { s, c } = await oldChat(home, m, 'claude')
    const t0 = Date.now()
    await liveTurn(c, m, s.id, 'again')
    expect(sum(await report(c))).toEqual([1, 5])
    // Its two old turns (in 30) and the live one (in 99 here, 5 live: the live row's).
    claudeTranscript(home, M1, s.workspace.dir, [
      said1,
      replied('a', 10, 1),
      said2,
      replied('b', 20, 2),
      at(said('again'), t0),
      replied('c', 99, 1),
    ])
    expect(sum(await report(c))).toEqual([3, 35])
    c.close()
  })
})

test("a removed chat's backfilled turns keep their chat and project when its transcript is read again", async () => {
  const home = await temp()
  await withClaudeDir(home, async () => {
    const { s, c } = await oldChat(home, manual(), 'claude')
    transcript(home, s.workspace.dir)
    const before = (await report(c)).rows[0]!
    await c.call('project.remove', { id: s.workspace.projectId, force: true })
    appendFileSync(join(home, '.claude/projects/-x', `${M1}.jsonl`), JSON.stringify(replied('c', 7, 1)) + '\n') // turn 2 went on
    const after = await report(c)
    expect(after.rows.map((x) => [x.state, x.project, x.tokens.in])).toEqual([['removed', before.project, 37]])
    c.close()
  })
})

test('a live turn 1 and a backfilled transcript turn 1 of one agent session and model are both kept', async () => {
  const home = await temp()
  await withClaudeDir(home, async () => {
    const m = manual()
    const c = await client((await start(home, m.factory)).path)
    const s = await chat(c, await temp(), 'folder', { agent: 'claude' })
    await liveTurn(c, m, s.id)
    claudeTranscript(home, M1, s.workspace.dir, [said1, replied('a', 10, 1)]) // long before the live turn
    expect(sum(await report(c))).toEqual([2, 15])
    c.close()
  })
})

test("a moved chat's turns from before its move are left to the source host", async () => {
  const home = await temp()
  await withClaudeDir(home, async () => {
    const { s, c } = await oldChat(home, manual(), 'claude', (db, id) => {
      db.raw.run("INSERT INTO events VALUES (?, 1000, ?, 'moved', ?)", [
        id,
        1e12 + 1500,
        JSON.stringify({ type: 'moved', fromHost: 'a' }),
      ])
    })
    transcript(home, s.workspace.dir)
    expect((await report(c)).rows.map((x) => [x.messages, x.tokens.in])).toEqual([[1, 20]])
    c.close()
  })
})

test("an opencode chat's old turns are backfilled from opencode's DB under the chat, with opencode's cost", async () => {
  const home = await temp()
  await withVendorData(home, async () => {
    const m = manual()
    const { s, c } = await oldChat(home, m, 'opencode')
    opencodeDb(home, [{ id: M1, directory: s.workspace.dir, msgs: [ocUser(1e12), ocBill(1e12 + 1, 10, 0.5)] }])
    const r = await report(c)
    expect(r.rows.map((x) => [x.state, x.project.id, x.model, x.costUsd, x.messages, x.tokens.in])).toEqual([
      ['live', s.workspace.projectId, 'openrouter/x', 0.5, 1, 10],
    ])
    expect((await report(c)).rows).toEqual(r.rows)
    c.close()
  })
})

test('opencode and agy sessions outside duckdock are external, under their folders', async () => {
  const home = await temp()
  await withVendorData(home, async () => {
    opencodeDb(home, [
      { id: 'ses_a', directory: join(home, 'oc-dir'), msgs: [ocUser(1e12), ocBill(1e12 + 1, 10, 0.25)] },
    ])
    agyDb(
      home,
      'c0ffee00-0000-4000-8000-000000000001',
      join(home, 'agy-dir'),
      [{ idx: 0, type: 14, at: 1e12 }],
      [gen(0, 'gemini-4-argon', 7, 3, 2)],
    )
    const c = await client((await start(home)).path)
    const r = await report(c)
    expect(
      r.rows
        .map((x) => [x.agent, x.state, x.project.name, x.model, x.messages, x.tokens.in, x.tokens.cacheRead])
        .sort(),
    ).toEqual([
      ['antigravity', 'external', 'agy-dir', 'gemini-4-argon', 1, 7, 2],
      ['opencode', 'external', 'oc-dir', 'openrouter/x', 1, 10, 0],
    ])
    expect((await report(c)).rows).toEqual(r.rows)
    c.close()
  })
})

// Catches: a grok turn's cached input counted twice, a cancelled turn or a fork's copy of a turn counted wrongly. The
// lines are 1.0.97's own, trimmed.
test('grok sessions outside duckdock are external; a fork copies no turn', async () => {
  const home = await temp()
  const was = process.env.GROK_HOME
  process.env.GROK_HOME = join(home, 'grok') // the settings' home is read beside it
  try {
    const end = (prompt_id: string, at: number, stop_reason: string, u: object) =>
      JSON.stringify({
        timestamp_us: at * 1000,
        method: '_x.ai/session/update',
        params: {
          update: {
            sessionUpdate: 'turn_completed',
            prompt_id,
            stop_reason,
            elapsed_ms: 100,
            usage: { modelUsage: u },
          },
        },
      })
    const u = (i: number, o: number, c: number, costUsdTicks = 0) => ({
      'grok-4.7': { inputTokens: i, outputTokens: o, cachedReadTokens: c, costUsdTicks },
    })
    const one = end('p1', 1e12, 'end_turn', u(112517, 509, 86272, 986800000)),
      two = end('p2', 1e12 + 9000, 'cancelled', u(29393, 634, 29184, 123400000))
    const put = async (id: string, ...ls: string[]) => {
      const dir = join(home, 'grok/sessions/enc', id)
      await Bun.write(join(dir, 'summary.json'), JSON.stringify({ info: { id, cwd: join(home, 'g-dir') } }))
      await Bun.write(join(dir, 'updates.jsonl'), [...ls, ''].join('\n'))
    }
    await put('a', one, two)
    await put('b', one, '{"half')
    const c = await client((await start(home)).path)
    const r = await report(c)
    expect(r.rows.map((x) => [x.agent, x.state, x.project.name, x.model, x.tokens, x.estimated, x.unpriced])).toEqual([
      [
        'grok',
        'external',
        'g-dir',
        'grok-4.7',
        { in: 112517 - 86272 + 29393 - 29184, out: 509 + 634, cacheRead: 86272 + 29184, cacheWrite: 0 },
        false,
        false,
      ],
    ])
    expect(r.rows[0]!.costUsd).toBeCloseTo(0.09868 + 0.01234, 10)
    expect((await report(c)).rows).toEqual(r.rows)
    const msgs = async () => (await report(c)).rows.reduce((n, x) => n + x.messages, 0)
    // a turn that grows the file adds its own alone
    appendFileSync(
      join(home, 'grok/sessions/enc/a/updates.jsonl'),
      end('p3', 1e12 + 20000, 'end_turn', u(10, 1, 4)) + '\n',
    )
    expect(await msgs()).toBe(3)
    expect((await report(c)).rows[0]!.tokens.in).toBe(r.rows[0]!.tokens.in + 6)
    // a home that the host settings name, beside a folder that cannot be read
    mkdirSync(join(home, 'alt/sessions/bad'), { recursive: true })
    fs.chmodSync(join(home, 'alt/sessions/bad'), 0)
    await put('c', end('p4', 1e12 + 30000, 'end_turn', u(5, 1, 0)))
    mkdirSync(join(home, 'alt/sessions/enc'), { recursive: true })
    fs.renameSync(join(home, 'grok/sessions/enc/c'), join(home, 'alt/sessions/enc/c'))
    await c.call('settings.setHost', { patch: { agents: { grok: { env: { GROK_HOME: join(home, 'alt') } } } } })
    expect(await msgs()).toBe(4)
    fs.chmodSync(join(home, 'alt/sessions/bad'), 0o755)
    c.close()
  } finally {
    process.env.GROK_HOME = was
  }
})

test("a subagent's file growing alone is read again", async () => {
  const home = await temp()
  await withClaudeDir(home, async () => {
    const id = 'e0000000-0000-4000-8000-000000000003'
    claudeTranscript(home, id, join(home, 'elsewhere'), [said1, replied('a', 10, 1)])
    const dir = join(home, '.claude/projects/-x', id, 'subagents'),
      f = join(dir, 'agent-1.jsonl')
    const sub = (n: string, i: number) =>
      JSON.stringify({
        type: 'assistant',
        isSidechain: true,
        timestamp: new Date(1e12 + 500).toISOString(),
        message: { id: n, model: 'claude-opus-5-5', usage: u(i, 1) },
      }) + '\n'
    mkdirSync(dir, { recursive: true })
    writeFileSync(f, sub('s1', 7))
    const c = await client((await start(home)).path)
    expect(sum(await report(c))).toEqual([1, 17])
    appendFileSync(f, sub('s2', 10))
    expect(sum(await report(c))).toEqual([1, 27])
    c.close()
  })
})

test("the scanner's account is resolved with the host settings' agent env", async () => {
  const home = await temp()
  await withClaudeDir(home, async () => {
    const db = openDb(home)
    db.setSettings('host', { agents: { claude: { env: { ANTHROPIC_API_KEY: 'host-key' } } } })
    db.close()
    claudeTranscript(home, 'e0000000-0000-4000-8000-000000000004', join(home, 'elsewhere'), [
      said1,
      replied('a', 10, 1),
    ])
    const c = await client((await start(home)).path)
    expect((await report(c)).rows.map((x) => x.account)).toEqual([keyId('host-key')])
    c.close()
  })
})

test("an outside folder beside a project or in a claude scratchpad of its sessions is that project's, rows taken before it was added too", async () => {
  const home = await temp(),
    src = realpathSync(await repo())
  await withClaudeDir(home, async () => {
    claudeTranscript(home, 'e0000000-0000-4000-8000-000000000003', `${src}-race/sub`, [said1, replied('a', 10, 1)])
    const c = await client((await start(home)).path)
    expect((await report(c)).rows.map((x) => [x.project.id, x.project.name])).toEqual([[null, 'sub']])
    const p = await c.call<{ id: ProjectId; name: string }>('project.add', { path: src })
    claudeTranscript(
      home,
      'e0000000-0000-4000-8000-000000000004',
      `/private/tmp/claude-501/${src.replace(/[^a-zA-Z0-9]/g, '-')}/s/scratchpad/run-1`,
      [said1, replied('b', 20, 2)],
    )
    expect((await report(c)).rows.map((x) => [x.state, x.project.id, x.messages])).toEqual([['external', p.id, 2]])
    // A factory gate's dir (views.gateDir) is its project's, and removed: no session row is ever its.
    claudeTranscript(
      home,
      'e0000000-0000-4000-8000-000000000005',
      join(home, 'views', `gate-${basename(src)}-aB3dE9`),
      [said1, replied('c', 30, 3)],
    )
    expect(
      (await report(c)).rows.map((x) => [x.state, x.project.id, x.projectState, x.messages, x.tokens.in]).sort(),
    ).toEqual([
      ['external', p.id, 'live', 2, 30],
      ['removed', p.id, 'live', 1, 30],
    ])
    c.close()
  })
})
