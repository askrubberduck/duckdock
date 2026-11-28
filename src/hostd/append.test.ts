import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { asProjectId, asWorkspaceId } from '../ids.ts'
import { ASK_CAP, askNote, type AdapterStart, type SessionEvent } from '../protocol.ts'
import { until } from '../test-hostd.ts'
import { openDb } from './db.ts'
import { createSessions } from './sessions.ts'
import { createSettings } from './settings.ts'

// What an agent's events become in hostd: a chat whose adapter is the test, its emit at hand.
const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
async function chat(secrets: Record<string, string>, mcp?: Parameters<typeof createSessions>[9]) {
  const home = mkdtempSync(join(tmpdir(), 'dd-append-')),
    dir = mkdtempSync(join(tmpdir(), 'dd-append-ws-'))
  dirs.push(home, dir)
  const db = openDb(home),
    live: SessionEvent[] = [],
    sent: [string, unknown][] = [], // broadcasts
    approved: unknown[] = []
  const settings = createSettings(db, home, () => {})
  settings.setHost({ patch: { stream: true } }) // live text, off by default
  for (const [name, value] of Object.entries(secrets)) settings.secretSet({ name, value })
  db.insertProject({ id: asProjectId('p'), path: dir, name: 'p', git: false, createdAt: Date.now() })
  db.insertWorkspace(
    {
      id: asWorkspaceId('w'),
      projectId: asProjectId('p'),
      repoPath: dir,
      dir,
      mode: 'folder',
      name: 'w',
      branch: null,
      baseBranch: null,
    },
    false,
  )
  let opts!: AdapterStart
  const sessions = createSessions(
    db,
    home,
    () => async (o) =>
      ((opts = o), { send() {}, approve: (...a: unknown[]) => void approved.push(a), stop: async () => {} }) as any,
    (e) => live.push(e),
    (m: string, p: unknown) => void sent.push([m, p]),
    settings,
    { withRuns: (w: unknown) => w } as any,
    {} as any,
    undefined,
    mcp,
  )
  const s = await sessions.create({ workspace: asWorkspaceId('w'), agent: 'opencode', permission: 'ask' })
  await sessions.send({ session: s.id, text: 'go' })
  const events = () => ({
    stored: db.events(s.id, 0),
    read: sessions.events({ session: s.id, since: 0 }) as SessionEvent[],
    live,
  })
  return {
    opts,
    settings,
    events,
    sent,
    approved,
    approve: (id: string, decision: 'allow' | 'deny' | 'always') => sessions.approve({ session: s.id, id, decision }),
    stop: () => sessions.stopAll(), // its adapter stopped, the db open
    close: async () => (await sessions.stopAll(), db.close()),
  }
}

test("a multi-line secret's line as a tool or approval input key is redacted; the protocol's own keys never are", async () => {
  const line = 'PRIVATE-LINE-0123456789'
  const c = await chat({ PEM: `header-value\n${line}\nfooter-value`, T: 'aaaa\ntype\nbbbb' }) // T's line "type" is a key too
  try {
    c.opts.emit({ type: 'tool_call', id: 'c', name: 'MCP', input: { records: [{ [line]: 'safe' }], type: 'x' } })
    c.opts.emit({ type: 'approval_request', id: 'a', tool: 'MCP', input: { [line]: 'safe' } })
    for (const [where, es] of Object.entries(c.events())) {
      expect([where, JSON.stringify(es).includes(line)]).toEqual([where, false])
      const call = es.find((e) => e.type === 'tool_call')!,
        ask = es.find((e) => e.type === 'approval_request')!
      expect(Object.keys(call).sort()).toEqual(['id', 'input', 'name', 'seq', 'session', 'ts', 'type'])
      expect(Object.keys(ask).sort()).toEqual(['id', 'input', 'seq', 'session', 'tool', 'ts', 'type'])
      expect(call.input).toEqual({ records: [{ '${secret:PEM:2}': 'safe' }], '${secret:T:2}': 'x' })
    }
  } finally {
    await c.close()
  }
})

test("a subagent's progress report is redacted like every event: stored, read back and sent live", async () => {
  const c = await chat({ TOKEN: 'sk-progress-0123456789' })
  try {
    c.opts.emit({ type: 'progress', text: 'curl -H sk-progress-0123456789', tools: 2, parent: 'toolu_a' })
    for (const [where, es] of Object.entries(c.events()))
      expect([where, (es.at(-1) as any).text]).toEqual([where, 'curl -H ${secret:TOKEN}'])
  } finally {
    await c.close()
  }
})

test("an approval's input is redacted once: hostd's placeholders are never matched again", async () => {
  const c = await chat({ K: 'abcdefghij\ncret\nsecr' }) // its lines "cret" and "secr" are in "${secret:K:1}"
  try {
    c.opts.emit({
      type: 'approval_request',
      id: 'a',
      tool: 'write',
      input: { patterns: [], metadata: { content: 'abcdefghij' } },
    })
    expect((c.events().stored.at(-1) as any).input.metadata.content).toBe('${secret:K:1}')
  } finally {
    await c.close()
  }
})

test("an approval's input is fitted to ASK_CAP once redacted: 300 of them fit one answer, whatever a secret grows to", async () => {
  const c = await chat({ TOKEN: 'abcdefgh' }) // 8 characters whose placeholder takes 15
  try {
    const raw = 'abcdefgh'.repeat(ASK_CAP / 8) // ASK_CAP raw, 93,750 redacted
    c.opts.emit({
      type: 'approval_request',
      id: 'a',
      tool: 'write',
      input: { patterns: [], metadata: { content: raw } },
    })
    const e = c.events().stored.at(-1) as any,
      content: string = e.input.metadata.content
    expect(content.length).toBe(ASK_CAP + 2 + askNote(e.hidden).length)
    expect(e.hidden).toBe((ASK_CAP / 8) * 15 - ASK_CAP)
    expect(JSON.stringify({ id: 1, result: Array(300).fill(e) }).length).toBeLessThan(16 << 20)
  } finally {
    await c.close()
  }
})

test("an approval's input cut anywhere around ASK_CAP shows no part of a secret: redacted first", async () => {
  const K = 'Zq7w-0123456789-mnbvcxlkjh'
  const c = await chat({ K, P: K.slice(1, 9) }) // P: a piece of K
  const leak = (x: string) =>
    Array.from({ length: K.length - 5 }, (_, i) => K.slice(i, i + 6)).find((f) => x.includes(f)) ?? null
  try {
    for (let d = -K.length - 2; d <= 2; d++) {
      // K ends d characters after ASK_CAP raw
      c.opts.emit({
        type: 'approval_request',
        id: `a${d}`,
        tool: 'write',
        input: { patterns: [], metadata: { diff: `${'x'.repeat(ASK_CAP - K.length + d)}${K} after` } },
      })
      expect([d, leak(JSON.stringify(c.events().stored.at(-1)))]).toEqual([d, null])
    }
  } finally {
    await c.close()
  }
})

test('a 16 MiB tool output is redacted only as far as it is kept, in bounded memory', async () => {
  const c = await chat({ K: '01234567' })
  try {
    const raw = '01234567'.repeat((16 << 20) / 8) // all secret
    const rss = process.memoryUsage().rss,
      t = process.threadCpuUsage() // CPU, not the wall: under load the wall counts the waits for a core
    c.opts.emit({ type: 'tool_result', id: 'huge', output: raw, isError: false })
    const cpu = process.threadCpuUsage(t),
      ms = (cpu.user + cpu.system) / 1000,
      grew = (process.memoryUsage().rss - rss) / (1 << 20)
    const e = c.events().stored.at(-1) as any
    expect([e.output.length, e.output.includes('0123'), e.output.endsWith('…')]).toEqual([4001, false, true])
    expect(grew).toBeLessThan(64) // was 338 MiB redacting it all
    expect(ms).toBeLessThan(150) // was 174 ms
  } finally {
    await c.close()
  }
})

test("a ticket_edit's approval waits for its ticket's read and carries it (before); the events after it stay after; a failed read asks without", async () => {
  const reads: unknown[] = [],
    decided: unknown[] = []
  let fail = false
  const c = await chat(
    {},
    {
      spec: () => undefined,
      drop() {},
      who: () => undefined,
      decided: (...a) => void decided.push(a),
      before: async (_s, input, ask) => {
        reads.push([input, ask])
        await Bun.sleep(20)
        if (fail) throw new Error('jira: 503')
        if ((input as { body?: string }).body === 'busy') return 'busy'
        return { key: 'DD-74', title: 'Old', body: 'old' }
      },
    },
  )
  try {
    c.opts.emit({
      type: 'approval_request',
      id: 'a',
      tool: 'mcp__duckdock__ticket_edit',
      input: { key: 'DD-74', body: 'new' },
      always: "duckdock's ticket_edit for the rest of this chat",
    })
    c.opts.emit({ type: 'assistant_text', text: 'after' })
    const asks = (n: number) => until(() => c.events().stored.filter((e) => e.type === 'approval_request').length >= n)
    await asks(1)
    await until(() => c.events().stored.some((e) => e.type === 'assistant_text')) // the text emitted after the ask
    const es = c.events().stored.filter((e) => e.type === 'approval_request' || e.type === 'assistant_text')
    expect(es.map((e) => e.type)).toEqual(['approval_request', 'assistant_text'])
    expect(es[0]).toMatchObject({
      tool: 'mcp__duckdock__ticket_edit',
      before: { key: 'DD-74', title: 'Old', body: 'old' },
    })
    expect(es[0]).not.toHaveProperty('always') // every edit is asked: no wider grant offered
    expect(reads).toEqual([[{ key: 'DD-74', body: 'new' }, 'a']])
    await c.approve('a', 'always') // a client sending it anyway: this one only
    expect(decided).toEqual([[expect.any(String), 'a', true]]) // its call may now run on that read
    expect(c.approved.at(-1)).toEqual(['a', 'allow', undefined])
    expect(c.events().stored.findLast((e) => e.type === 'approval_resolved')).toMatchObject({
      id: 'a',
      decision: 'allow',
    })
    fail = true
    c.opts.emit({ type: 'approval_request', id: 'b', tool: 'duckdock.ticket_edit', input: { body: 'x' } })
    await asks(2)
    expect(c.events().stored.findLast((e) => e.type === 'approval_request')).not.toHaveProperty('before')
    c.opts.emit({ type: 'approval_request', id: 'c', tool: 'write', input: {} }) // any other ask: no read
    await asks(3)
    expect(reads).toHaveLength(2)
    fail = false
    c.opts.emit({ type: 'approval_request', id: 'd', tool: 'mcp__duckdock__ticket_edit', input: { body: 'busy' } }) // another open on that ticket
    await until(() => c.events().stored.some((e) => e.type === 'error' && /ticket_edit refused/.test(e.message)))
    expect(c.events().stored.some((e) => e.type === 'approval_request' && e.id === 'd')).toBe(false) // never asked
    expect(c.events().stored.findLast((e) => e.type === 'error')).toMatchObject({
      message: expect.stringContaining('another ticket_edit of this ticket waits'),
    })
  } finally {
    await c.close()
  }
})

test("an open ask the agent closes closes at once, past a ticket_edit's read; a queued one goes in the log with its close, never open", async () => {
  const read = Promise.withResolvers<void>(),
    decided: unknown[] = [],
    reads: string[] = []
  const c = await chat(
    {},
    {
      spec: () => undefined,
      drop() {},
      who: () => undefined,
      decided: (...a) => void decided.push(a),
      before: async (_s, _i, ask) => (reads.push(ask), await read.promise, { key: 'DD-74', title: 'Old', body: 'old' }),
    },
  )
  const stored = () => c.events().stored
  const resolved = () => stored().filter((e) => e.type === 'approval_resolved')
  try {
    c.opts.emit({ type: 'approval_request', id: 'w', tool: 'write', input: {} })
    await until(() => stored().some((e) => e.type === 'approval_request'))
    c.opts.emit({ type: 'approval_request', id: 'e', tool: 'mcp__duckdock__ticket_edit', input: { key: 'DD-74' } })
    await until(() => reads.length === 1) // e's read runs
    c.opts.emit({ type: 'turn_complete' }) // a turn end queued between: the closes after it still count
    c.opts.emit({ type: 'approval_request', id: 'b', tool: 'write', input: { sub: true } }) // a background sub-agent's
    c.opts.emit({ type: 'question', id: 'q', questions: [{ text: 'Go on?', options: [{ label: 'yes' }] }] })
    c.opts.emit({ type: 'approval_request', id: 'f', tool: 'mcp__duckdock__ticket_edit', input: { key: 'DD-75' } })
    c.opts.emit({ type: 'ask_closed', id: 'w', allowed: true }) // opencode's TUI allowed it while the read runs
    c.opts.emit({ type: 'ask_closed', id: 'e', allowed: true }) // allowed on the agent's side while queued
    c.opts.emit({ type: 'ask_closed', id: 'b' }) // withdrawn while queued, f's read after it
    c.opts.emit({ type: 'ask_closed', id: 'q' }) // a question withdrawn while queued: it decided nothing
    c.opts.emit({ type: 'ask_closed', id: 'z' }) // one whose ask never comes (closed as a turn's end dropped it)
    c.opts.emit({ type: 'ask_closed', id: 'f', allowed: true }) // its read not begun: none runs, its call is unasked
    // two queued asks under one id, each closed: each keeps its own close
    c.opts.emit({ type: 'approval_request', id: 'd', tool: 'write', input: { n: 1 } })
    c.opts.emit({ type: 'ask_closed', id: 'd' })
    c.opts.emit({ type: 'approval_request', id: 'd', tool: 'write', input: { n: 2 } })
    c.opts.emit({ type: 'ask_closed', id: 'd', allowed: true })
    await until(() => resolved().length === 1)
    expect(resolved()[0]).toMatchObject({ id: 'w', decision: 'allow', by: 'agent' })
    await expect(c.approve('w', 'deny')).rejects.toThrow(/no pending approval/) // the human's answer cannot overwrite it
    // e's call, which the agent runs now, may pass while its read still runs
    expect(decided).toEqual([
      [expect.any(String), 'e', true],
      [expect.any(String), 'f', true],
    ])
    read.resolve()
    await until(() => stored().some((e) => e.type === 'approval_request' && e.id === 'f'))
    // each queued one closed: its ask, then at once its close, so no client could answer it
    for (const [x, decision] of [
      ['e', 'allow'],
      ['b', 'deny'],
    ] as const) {
      const at = stored().findIndex((e) => e.type === 'approval_request' && e.id === x)
      expect(stored()[at + 1]).toMatchObject({ type: 'approval_resolved', id: x, decision, by: 'agent' })
      await expect(c.approve(x, 'deny')).rejects.toThrow(/no pending approval/)
    }
    expect(decided).toEqual([
      [expect.any(String), 'e', true],
      [expect.any(String), 'f', true], // at the close, before f's read held anything
      [expect.any(String), 'e', true], // after e's read: harmless again
      [expect.any(String), 'f', true], // after f's read: what releases it
    ])
    expect(stored().some((e) => e.type === 'question' || e.type === 'answered')).toBe(false) // q goes nowhere
    expect(reads).toEqual(['e']) // f, closed before its turn, needs no read
    await until(() => resolved().filter((e) => e.id === 'd').length === 2)
    expect(
      resolved()
        .filter((e) => e.id === 'd')
        .map((e) => e.decision),
    ).toEqual(['deny', 'allow'])
    // the queue drained: a later request under z's id (codex's item id again) is open, not hidden and never answered
    await until(() => resolved().some((e) => e.id === 'f'))
    await Bun.sleep(20)
    c.opts.emit({ type: 'approval_request', id: 'z', tool: 'write', input: {} })
    await until(() => stored().some((e) => e.type === 'approval_request' && e.id === 'z'))
    expect(resolved().some((e) => e.id === 'z')).toBe(false)
    await c.approve('z', 'allow')
  } finally {
    await c.close()
  }
})

test("a ticket_edit the agent's side allowed during its read is logged as allowed, its adapter stopped meanwhile", async () => {
  const read = Promise.withResolvers<void>(),
    decided: unknown[] = [],
    reads: string[] = []
  const c = await chat(
    {},
    {
      spec: () => undefined,
      drop() {},
      who: () => undefined,
      decided: (...a) => void decided.push(a),
      before: async (_s, _i, ask) => (reads.push(ask), await read.promise, { key: 'DD-74', title: 'Old', body: 'old' }),
    },
  )
  try {
    c.opts.emit({ type: 'approval_request', id: 'e', tool: 'mcp__duckdock__ticket_edit', input: { key: 'DD-74' } })
    await until(() => reads.length === 1)
    c.opts.emit({ type: 'ask_closed', id: 'e', allowed: true }) // opencode's TUI allowed it: its call may run now
    expect(decided).toEqual([[expect.any(String), 'e', true]])
    const stopped = c.stop() // the human's Stop while the read runs (it clears the adapter's state, then waits for it)
    await Bun.sleep(50) // the stop has cleared the adapter's state
    read.resolve()
    await stopped
    await until(() => c.events().stored.some((e) => e.type === 'approval_resolved'))
    expect(c.events().stored.filter((e) => e.type === 'approval_request' || e.type === 'approval_resolved')).toEqual([
      expect.objectContaining({ type: 'approval_request', id: 'e' }),
      expect.objectContaining({ type: 'approval_resolved', id: 'e', decision: 'allow', by: 'agent' }),
    ])
  } finally {
    await c.close()
  }
})

test("a sub-agent's block goes out with its parent; its own text ends it, the main thread's does not, and so does its call's result", async () => {
  const c = await chat({})
  try {
    const lives = () => c.sent.filter(([m]) => m === 'live').map(([, p]) => p as { id: string; parent?: string })
    c.opts.emit({ type: 'delta', kind: 'text', id: 's1', chunk: 'sub says\n', parent: 'call_s' })
    await until(() => lives().length > 0, 2000)
    expect(lives().at(-1)).toMatchObject({ id: 's1', parent: 'call_s', full: true })
    c.opts.emit({ type: 'assistant_text', text: 'main says' }) // the main thread's: the sub-agent's block stays
    c.opts.emit({ type: 'delta', kind: 'text', id: 's1', chunk: 'more of it\n', parent: 'call_s' })
    await until(() => lives().length > 1, 2000)
    expect(lives().at(-1)).toMatchObject({ id: 's1', parent: 'call_s', chunk: 'more of it\n' })
    c.opts.emit({ type: 'assistant_text', text: 'sub says', parent: 'call_s' })
    c.opts.emit({ type: 'delta', kind: 'text', id: 's1', chunk: 'late\n', parent: 'call_s' }) // ended: starts none
    c.opts.emit({ type: 'delta', kind: 'thinking', id: 's2', chunk: 'hm\n', parent: 'call_s' })
    c.opts.emit({ type: 'tool_result', id: 'call_s', output: 'sub says', isError: false }) // its call's end ends it
    const n = lives().length
    await Bun.sleep(150) // past a flush (LIVE_MS 100)
    expect(lives().length).toBe(n)
  } finally {
    await c.close()
  }
})

test("a block streamed from a call's input (claude's plan file) ends at that call", async () => {
  const c = await chat({})
  try {
    const lives = () => c.sent.filter(([m]) => m === 'live')
    c.opts.emit({ type: 'delta', kind: 'text', id: 'toolu_w', chunk: '# Plan\n' })
    await until(() => lives().length > 0, 2000)
    c.opts.emit({ type: 'delta', kind: 'text', id: 'toolu_w', chunk: '1. Read\n' })
    c.opts.emit({
      type: 'tool_call',
      id: 'toolu_w',
      name: 'Write',
      input: { file_path: 'p.md', content: '# Plan\n1. Read\n' },
    })
    const n = lives().length
    await Bun.sleep(150) // past a flush (LIVE_MS 100)
    expect(lives().length).toBe(n)
  } finally {
    await c.close()
  }
})

test("an agent's warning shows once a chat, redacted; a retry each time it comes", async () => {
  const c = await chat({ TOKEN: 'warn-word-warn-word' })
  try {
    const warn = { type: 'notice', kind: 'warning', text: 'config.toml: key warn-word-warn-word is old' } as const
    c.opts.emit(warn)
    c.opts.emit(warn) // a later agent start says it again
    c.opts.emit({ type: 'notice', kind: 'retry', text: '', n: 1, of: 5 })
    c.opts.emit({ type: 'notice', kind: 'retry', text: '', n: 2, of: 5 })
    const notices = c.events().stored.filter((e) => e.type === 'notice')
    expect(notices.map((e) => (e.type === 'notice' ? [e.kind, e.text] : []))).toEqual([
      ['warning', 'config.toml: key ${secret:TOKEN} is old'],
      ['retry', ''],
      ['retry', ''],
    ])
  } finally {
    await c.close()
  }
})

test("live text: the host's own setting, else every host's, else off; off, a delta goes nowhere", async () => {
  const c = await chat({})
  try {
    const lives = () => c.sent.filter(([m]) => m === 'live').map(([, p]) => (p as { id: string }).id)
    c.settings.setDock({ dock: { stream: true } })
    c.settings.setHost({ patch: { stream: false } })
    c.opts.emit({ type: 'delta', kind: 'text', id: 'off', chunk: 'not shown' })
    c.settings.setHost({ patch: { stream: null } })
    c.opts.emit({ type: 'delta', kind: 'text', id: 'off', chunk: 'its middle' }) // stays off: never from its middle
    c.opts.emit({ type: 'delta', kind: 'text', id: 'on', chunk: 'shown' })
    await until(() => lives().length > 0, 2000)
    c.settings.setHost({ patch: { stream: false } }) // off mid-block: it ends
    c.opts.emit({ type: 'delta', kind: 'text', id: 'on', chunk: ' and more' })
    c.settings.setHost({ patch: { stream: null } })
    c.opts.emit({ type: 'delta', kind: 'text', id: 'on', chunk: ' later' })
    c.opts.emit({ type: 'delta', kind: 'text', id: 'next', chunk: 'next' })
    await until(() => lives().includes('next'), 2000)
    await Bun.sleep(150) // past a flush: nothing more of 'on'
    expect(lives()).toEqual(['on', 'next'])
    c.settings.setDock({ dock: {} })
    expect(c.settings.stream()).toBe(false)
  } finally {
    await c.close()
  }
})

test('a block the agent is still writing goes out redacted, as its text so far, and is never stored; its text ends it', async () => {
  const c = await chat({ TOKEN: 'live-word-live-word' })
  try {
    const lives = () => c.sent.filter(([m]) => m === 'live').map(([, p]) => p)
    c.opts.emit({ type: 'delta', kind: 'text', id: 'm1', chunk: 'The key is live-word-' })
    c.opts.emit({ type: 'delta', kind: 'text', id: 'm1', chunk: 'live-word and more\n' })
    await until(() => lives().length > 0, 2000)
    expect(lives().at(-1)).toMatchObject({
      id: 'm1',
      kind: 'text',
      at: 0,
      chunk: 'The key is ${secret:TOKEN} and more\n',
      full: true,
    })
    // within 2 s: what it gained alone, past the longest secret's length held back
    c.opts.emit({ type: 'delta', kind: 'text', id: 'm1', chunk: 'next, and more past the hold' })
    await until(() => lives().length > 1, 2000)
    expect(lives().at(-1)).toEqual({ session: expect.any(String), id: 'm1', kind: 'text', at: 36, chunk: 'next, and ' })
    c.opts.emit({ type: 'notice', kind: 'retry', text: '', n: 1, of: 5 }) // it starts over: whole again
    c.opts.emit({ type: 'delta', kind: 'text', id: 'm1', chunk: 'again\n' })
    await until(() => lives().length > 2, 2000)
    expect(lives().at(-1)).toMatchObject({ at: 0, chunk: 'again\n', full: true })
    c.opts.emit({ type: 'delta', kind: 'text', id: 'm1', chunk: 'late' })
    c.opts.emit({ type: 'assistant_text', text: 'The key is hidden.' })
    const n = lives().length
    await Bun.sleep(150) // its timer (LIVE_MS 100) went with it: nothing more goes out
    expect(lives().length).toBe(n)
    expect(c.events().stored.some((e) => (e as { type: string }).type === 'delta')).toBe(false)
  } finally {
    await c.close()
  }
})
