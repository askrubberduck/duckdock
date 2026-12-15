import { expect, jest, test } from 'bun:test'

import { asProjectId, asSessionId } from '../ids.ts'
import {
  ACTIVITY,
  type AgentEvent,
  HostError,
  REPLY,
  type Session,
  type SessionEvent,
  type SessionStatus,
} from '../protocol.ts'
import { until } from '../test-hostd.ts'
import type { TicketList } from '../tickets.ts'
import { checkTitle, withChecks, tabbed } from './children.ts'
import { peekPrs, peekTickets } from './scope.ts'
import {
  movesTree,
  returnable,
  subagentBrief,
  changed,
  chatMark,
  waitingAfter,
  waits,
  loadPrs,
  loadTickets,
  connect,
  dismiss,
  notify,
  notifyError,
  lastActive,
  pendingApproval,
  pendingQuestion,
  flushSeen,
  hasOlder,
  isUnread,
  lastLines,
  loadOlder,
  askOf,
  markOf,
  marksOf,
  pinned,
  see,
  select,
  state,
  subscribe,
  subscribeTo,
  versionOf,
  bump,
  getVersion,
  type Slice,
  taskList,
  ticketOf,
  type SeenStore,
  dockHub,
  noticeLine,
  shownEvents,
} from './store.ts'
import type { Client, ClientUpdate, HostState } from './types.ts'

test("background tasks: running count, running listed first, output's last lines", () => {
  const task = (id: string, status: 'running' | 'completed', startedAt: number) => ({
    id,
    kind: 'bash' as const,
    description: id,
    status,
    startedAt,
  })
  const s = { tasks: [task('a', 'completed', 3), task('b', 'running', 1), task('c', 'running', 2)] } as Session
  expect(taskList(s).map((x) => x.id)).toEqual(['c', 'b', 'a'])
  expect(lastLines('\x1b[31m1\x1b[0m\n2\n3\n\n', 2)).toBe('2\n3')
})

const marksOf1 = (host: string, sessions: Session[]) => marksOf([{ host, sessions }])

test('chat marks: one rule for the frontends: input over working over error over bg over unread, waits, subagents, pending messages, chats without a tab', () => {
  {
    // chat marks: input over working over error over bg over unread; aggregates take the most urgent, count unread and waiting
    expect(
      (['needs-approval', 'working', 'error', 'idle', 'released'] as SessionStatus[]).map((s) => markOf(s, true)),
    ).toEqual(['input', 'working', 'error', 'unread', 'unread'])
    expect(markOf('idle', true, true)).toBe('bg') // background tasks still run: in process, not just unread
    expect(markOf('working', true, true)).toBe('working')
    expect(markOf('idle', false)).toBeUndefined()
    expect(marksOf1('nohost', [])).toEqual({ mark: undefined, unread: 0, waiting: 0, ask: undefined })
    const ss = (['idle', 'working', 'needs-approval', 'needs-approval'] as SessionStatus[]).map(
      (status, i) => ({ id: `m${i}`, status }) as Session,
    )
    expect(marksOf1('nohost', ss)).toEqual({ mark: 'input', unread: 0, waiting: 2, ask: 'approval' })
    // a project on several hosts: one mark, and the glyph of its first waiting chat, wherever it runs
    const asks = { ...ss[2]!, id: 'q', question: { seq: 1 } } as Session
    expect(
      marksOf([
        { host: 'a', sessions: ss.slice(0, 2) },
        { host: 'b', sessions: [asks, ss[3]!] },
      ]),
    ).toEqual({
      mark: 'input',
      unread: 0,
      waiting: 2,
      ask: 'question',
    })
    // what a waiting chat asks: its newest ask; an approval that is its plan's; else its factory item's question
    const ev = (seq: number) => ({ seq }) as never
    expect(
      (
        [
          {},
          { approval: ev(2) },
          { approval: ev(2), planSeq: 2 },
          { approval: ev(3), planSeq: 2 },
          { approval: ev(2), question: ev(3) },
          { approval: ev(4), question: ev(3) },
          { asking: { to: 'human' } },
        ] as Partial<Session>[]
      ).map((x) => askOf({ status: 'needs-approval', ...x } as Session)),
    ).toEqual(['approval', 'approval', 'plan', 'approval', 'question', 'approval', 'question'])
  }
  {
    // waits: an approval or the item owing the human; chatMark and waitingAfter follow it; bg from Session.bg
    // One rule for "waiting for you": an approval of the chat's own, or hostd's Session.owes (its factory item waits for
    // the human: a question to the human, a park, a dispute…); bg: hostd's Session.bg, covering background work without
    // task events. A wait outranks bg: an idle builder whose item is parked shows "!", not a background mark (DD-73's).
    const ss = [
      { id: 'w0', status: 'needs-approval' },
      { id: 'w1', status: 'working', owes: true },
      { id: 'w2', status: 'working' },
      { id: 'w3', status: 'idle', bg: 1 },
      { id: 'w4', status: 'idle' },
      { id: 'w5', status: 'idle', bg: 1, owes: true },
    ].map((s) => ({ ...s, workspace: { id: 'w' } }) as Session)
    expect(ss.map(waits)).toEqual([true, true, false, false, false, true])
    expect(ss.map((s) => chatMark('wh', s))).toEqual(['input', 'input', 'working', 'bg', undefined, 'input'])
    expect(marksOf1('wh', ss.slice(3))).toMatchObject({ mark: 'input', waiting: 1 })
    state.hosts = [{ name: 'wh', connected: true, projects: [], workspaces: [], sessions: ss.slice(0, 5) }]
    expect(waitingAfter('wh/w0').map((r) => r.session.id)).toEqual([asSessionId('w1'), asSessionId('w0')])
    // the count of other waiting chats is the jump's rule: a chat that owes a reply counts
    expect(waitingAfter(null, 'wh/w0').map((r) => r.session.id)).toEqual([asSessionId('w1')])
    state.hosts = []
  }
  {
    // a running subagent marks its chat working; a background bash alone stays bg
    const task = (kind: 'bash' | 'agent') => ({
      id: kind,
      kind,
      description: '',
      status: 'running' as const,
      startedAt: 1,
    })
    const s = (kind: 'bash' | 'agent') =>
      ({ id: `t-${kind}`, status: 'idle', bg: 1, tasks: [task(kind)], workspace: { id: 'w' } }) as Session
    expect(chatMark('th', s('agent'))).toBe('working')
    expect(chatMark('th', s('bash'))).toBe('bg')
  }
  {
    // a chat with a message waiting (Session.pending) stays unread once seen, until it is resolved
    const s = { id: 'p0', status: 'idle', replySeq: 4, pending: 1, workspace: { id: 'w' } } as Session
    state.seen.set('ph/p0', 4)
    expect(chatMark('ph', s)).toBe('unread')
    expect(marksOf1('ph', [s]).unread).toBe(1)
    expect(chatMark('ph', { ...s, pending: undefined })).toBeUndefined()
    state.seen.delete('ph/p0')
  }
  {
    // marksOf: a chat without a tab (a checker, an archived chat) counts no unread; its other marks stay
    const ss = [
      { id: 'c0', status: 'idle' },
      { id: 'c1', status: 'idle', replySeq: 3, reviewOf: 'c0' },
      { id: 'c2', status: 'idle', replySeq: 3, itemReviewOf: 'c0' },
      { id: 'c3', status: 'idle', replySeq: 3, archivedAt: 1 },
    ].map((s) => ({ ...s, workspace: { id: 'w' } }) as Session)
    expect(marksOf1('ch', ss)).toEqual({ mark: undefined, unread: 0, waiting: 0, ask: undefined })
    expect(marksOf1('ch', [...ss, { ...ss[1]!, id: asSessionId('c4'), status: 'working' }]).mark).toBe('working')
  }
})

// A client whose chats have a backlog; emit() delivers a live event as conn.ts would, then the chat's row as hostd
// derives it (Session.replySeq, activeAt). reads: the chats session.events was called for.
function fake(host: string, logs: Record<string, AgentEvent[]>) {
  const fns = new Set<(u: ClientUpdate) => void>(),
    reads: string[] = []
  const ev = (session: string, e: AgentEvent, seq: number) => ({ ...e, session, seq, ts: seq * 10 }) as SessionEvent
  const derive = (s: Session, e: SessionEvent) => {
    if (REPLY.has(e.type)) s.replySeq = e.seq
    if (ACTIVITY.has(e.type)) s.activeAt = e.ts
  }
  const row = (id: string) => {
    const s = { id, status: 'idle', workspace: { id: 'w' }, replySeq: 0 } as Session
    logs[id]!.forEach((e, i) => derive(s, ev(id, e, i + 1)))
    return s
  }
  const sessions = Object.keys(logs).map(row)
  const client = {
    hosts: () => structuredClone([{ name: host, connected: true, projects: [], workspaces: [], sessions }]), // as the wire: a copy
    on: (fn: (u: ClientUpdate) => void) => (fns.add(fn), () => void fns.delete(fn)),
    call: async (_h: string, _m: string, p: { session: string }) => (
      reads.push(p.session),
      logs[p.session]!.map((e, i) => ev(p.session, e, i + 1))
    ),
  } as unknown as Client
  const emit = (session: string, e: AgentEvent, seq: number) => {
    fns.forEach((fn) => fn({ type: 'event', host, event: ev(session, e, seq) }))
    derive(
      sessions.find((s) => s.id === session)!,
      ev(session, e, seq),
    )
    fns.forEach((fn) => fn({ type: 'hosts' }))
  }
  // A chat made after the host first connected (another client's, say), and the hosts update announcing it.
  const add = (id: string, log: AgentEvent[]) => (
    (logs[id] = log),
    sessions.push(row(id)),
    fns.forEach((fn) => fn({ type: 'hosts' }))
  )
  const push = (u: ClientUpdate) => fns.forEach((fn) => fn(u))
  return { client, emit, add, push, reads, sessions }
}
const store = (saved?: Record<string, number>) => {
  const saves: Record<string, number>[] = []
  return { saves, s: { load: () => saved, save: (o) => saves.push(o) } satisfies SeenStore as SeenStore }
}
const reply: AgentEvent[] = [
  { type: 'user', text: 'hi' },
  { type: 'assistant_text', text: 'hello' },
  { type: 'turn_end', turn: 1 },
]

test("seen seqs: a first run counts old replies as seen; new replies are unread until viewed, the user's own messages never", async () => {
  const { client, emit, add } = fake('h', { a: reply, b: reply, c: [] })
  const { s, saves } = store(undefined)
  connect(client, s)
  await Bun.sleep(10)
  expect(['h/a', 'h/b', 'h/c'].map(isUnread)).toEqual([false, false, false])
  emit('b', { type: 'assistant_text', text: 'more' }, 4)
  emit('c', { type: 'user', text: 'typed elsewhere' }, 1)
  see('h/a')
  emit('a', { type: 'turn_end', turn: 2 }, 4) // a is on screen: seen as it arrives
  expect(['h/a', 'h/b', 'h/c'].map(isUnread)).toEqual([false, true, false])
  select('h/b')
  expect(isUnread('h/b')).toBe(true) // selected, not shown yet
  see('h/b')
  expect(isUnread('h/b')).toBe(false)
  flushSeen()
  expect(saves.at(-1)).toEqual({ 'h/a': 4, 'h/b': 4 })
  add('d', reply) // first run still, but new: not seeded
  await Bun.sleep(10)
  expect(isUnread('h/d')).toBe(true)
})

test('seen seqs: saved ones load; a chat missing from a saved store is unread', async () => {
  const { client } = fake('g', { x: [], y: reply, z: reply })
  connect(client, store({ 'g/y': 3 }).s)
  await Bun.sleep(10)
  expect(state.seen.get('g/y')).toBe(3)
  expect(['g/y', 'g/z'].map(isUnread)).toEqual([false, true])
})

test("activity: a chat's last send or turn end (hostd's Session.activeAt), else its creation", () => {
  expect(lastActive('act', { id: 'a', createdAt: 5 } as Session)).toBe(5)
  expect(lastActive('act', { id: 'a', createdAt: 5, activeAt: 40 } as Session)).toBe(40)
})

// The phone's case: a host with many chats reads only the open one's events; the rest show from their rows.
test("lazy chats: only the selected chat's events are read, another when selected; marks of the unread ones from their rows", async () => {
  const { client, emit, reads, sessions } = fake('lz', { a: reply, b: reply, c: reply })
  sessions[2]!.status = 'needs-approval'
  sessions[2]!.approval = {
    type: 'approval_request',
    id: 'p1',
    tool: 'Bash',
    input: { command: 'rm -rf build' },
    session: asSessionId('c'),
    seq: 4,
    ts: 40,
  }
  sessions[2]!.question = {
    type: 'question',
    id: 'q1',
    questions: [{ text: 'which?', options: [{ label: 'x' }] }],
    session: asSessionId('c'),
    seq: 5,
    ts: 50,
  }
  connect(client)
  await Bun.sleep(10)
  expect(state.selected).toBe('lz/a')
  expect(reads).toEqual(['a'])
  expect([...state.events.keys()].filter((k) => k.startsWith('lz/'))).toEqual(['lz/a'])
  emit('b', { type: 'assistant_text', text: 'more' }, 4) // another client's subscription (serve shares hostd's): not kept
  expect(state.events.has('lz/b')).toBe(false)
  expect(['lz/a', 'lz/b', 'lz/c'].map(isUnread)).toEqual([true, true, true]) // nothing seen: no SeenStore
  expect(lastActive('lz', sessions[1]!)).toBe(30) // b's turn_end (seq 3), from its row
  expect(pendingApproval('lz/c')).toMatchObject({ id: 'p1', tool: 'Bash', input: { command: 'rm -rf build' } })
  expect(pendingQuestion('lz/c')?.id).toBe('q1')
  expect(pendingApproval('lz/b')).toBeUndefined()
  select('lz/c')
  await Bun.sleep(10)
  expect(reads).toEqual(['a', 'c'])
  select('lz/a') // read before: subscribed, not read again
  await Bun.sleep(10)
  expect(reads).toEqual(['a', 'c'])
  emit('c', { type: 'approval_resolved', id: 'p1', decision: 'allow' }, 4) // c stays subscribed
  expect(state.events.get('lz/c')?.at(-1)?.seq).toBe(4)
})

test("a turn's end in a git project lists its PRs fresh (an agent may have merged one), open chat or not; none elsewhere", async () => {
  const fns = new Set<(u: ClientUpdate) => void>(),
    asked: unknown[] = []
  const s = (id: string, projectId: string) =>
    ({ id, status: 'working', workspace: { id: `w${id}`, projectId } }) as Session
  const ss = [s('a', 'g'), s('b', 'n'), s('c', 'g')]
  const client = {
    hosts: () => [
      {
        name: 'pr',
        connected: true,
        projects: [
          { id: 'g', git: true },
          { id: 'n', git: false },
        ],
        workspaces: [],
        sessions: [...ss], // as the wire: a list of its own
      },
    ],
    on: (fn: (u: ClientUpdate) => void) => (fns.add(fn), () => void fns.delete(fn)),
    call: async (_h: string, m: string, p: unknown) =>
      m === 'pr.list' ? (asked.push(p), { prs: [], fetchedAt: 0 }) : [],
  } as unknown as Client
  connect(client)
  await Bun.sleep(10)
  const status = (i: number, st: SessionStatus) => (
    (ss[i] = { ...ss[i]!, status: st }),
    fns.forEach((fn) => fn({ type: 'hosts' }))
  )
  status(0, 'needs-approval') // still mid-turn
  status(1, 'idle')
  expect(asked).toEqual([])
  status(0, 'idle')
  expect(asked).toEqual([{ project: 'g', refresh: true }])
  status(2, 'error') // not the open chat: its row says so
  expect(asked).toEqual([
    { project: 'g', refresh: true },
    { project: 'g', refresh: true },
  ])
})

// A host with one long chat; session.events honours since/limit/before like hostd.
function long(host: string, n: number) {
  const fns = new Set<(u: ClientUpdate) => void>()
  const all = Array.from(
    { length: n },
    (_, i) => ({ type: 'assistant_text', text: `#${i + 1}`, session: 'l', seq: i + 1, ts: i }) as SessionEvent,
  )
  const calls: unknown[] = []
  const client = {
    hosts: () => [
      {
        name: host,
        connected: true,
        projects: [],
        workspaces: [],
        sessions: [{ id: 'l', status: 'idle', workspace: { id: 'w' } } as Session],
      },
    ],
    on: (fn: (u: ClientUpdate) => void) => (fns.add(fn), () => void fns.delete(fn)),
    call: async (_h: string, _m: string, p: { since: number; limit?: number; before?: number }) => {
      calls.push(p)
      const evs = all.filter((e) => e.seq > p.since && (p.before == null || e.seq < p.before))
      return p.limit ? evs.slice(-p.limit) : evs
    },
  } as unknown as Client
  const emit = (seq: number, e: Partial<SessionEvent> = {}) =>
    fns.forEach((fn) =>
      fn({
        type: 'event',
        host,
        event: { type: 'assistant_text', text: 'live', session: 'l', seq, ts: seq, ...e } as SessionEvent,
      }),
    )
  return { client, emit, calls }
}

test('long chats: a bounded tail, older pages on demand, again when scrolled up; a page that comes back after a trim is dropped', async () => {
  {
    // long chats: a bounded tail, then older pages on demand
    const k = 'new/l'
    const { client, calls } = long('new', 1000)
    connect(client)
    await Bun.sleep(10)
    const seqs = () => state.events.get(k)!.map((e) => e.seq)
    expect(calls[0]).toEqual({ session: 'l', since: 0, limit: 300 })
    expect(seqs()).toEqual(Array.from({ length: 300 }, (_, i) => 701 + i))
    expect(hasOlder(k)).toBe(true)
    await Promise.all([loadOlder(k), loadOlder(k)]) // one request
    expect(calls.length).toBe(2)
    expect(calls[1]).toEqual({ session: 'l', since: 0, before: 701, limit: 300 })
    expect(seqs()[0]).toBe(401)
    await loadOlder(k)
    await loadOlder(k)
    expect(seqs()).toEqual(Array.from({ length: 1000 }, (_, i) => i + 1))
    expect(hasOlder(k)).toBe(false)
    await loadOlder(k) // nothing older: no call
    expect(calls.length).toBe(4)
  }
  {
    // a chat pinned at its bottom keeps a bounded tail as events come; scrolled up, older pages load again
    const { client, emit } = long('pin', 1000)
    connect(client)
    await Bun.sleep(10)
    const k = 'pin/l',
      seqs = () => state.events.get(k)!.map((e) => e.seq)
    for (let i = 0; i < 3; i++) await loadOlder(k)
    expect(seqs().length).toBe(1000)
    pinned(k, true)
    expect(seqs()).toEqual(Array.from({ length: 300 }, (_, i) => 701 + i))
    for (let s = 1001; s <= 1400; s++) emit(s)
    expect(seqs().length).toBeLessThanOrEqual(600)
    expect(seqs().at(-1)).toBe(1400)
    pinned(k, false)
    const first = seqs()[0]!
    await loadOlder(k)
    const older = seqs()[0]!
    expect(older).toBeLessThan(first)
    emit(1401)
    expect(seqs()[0]).toBe(older) // scrolled up: nothing cut
  }
  {
    // an older page that comes back after a trim is dropped, not merged with a gap
    const { client, emit } = long('gap', 1000)
    connect(client)
    await Bun.sleep(10)
    const k = 'gap/l',
      seqs = () => state.events.get(k)!.map((e) => e.seq)
    await loadOlder(k) // 401..1000
    const { promise: gate, resolve } = Promise.withResolvers<void>(),
      call = client.call
    client.call = (async (...a: Parameters<typeof call>) => (await gate, call(...a))) as typeof call
    const p = loadOlder(k)
    pinned(k, true)
    emit(1001) // 601 events: back to 702..1001
    resolve()
    await p
    pinned(k, false)
    expect(seqs()).toEqual(Array.from({ length: 300 }, (_, i) => 702 + i))
  }
})

test("live events: appended in seq order, blocks grow at their end, output tails kept while a call or background task runs, a sub-agent's block keeps its parent", async () => {
  {
    // live events: appended in seq order without duplicates, a new array per change; huge tool output capped
    const { client, emit } = long('ord', 3)
    connect(client)
    await Bun.sleep(10)
    const k = 'ord/l',
      before = state.events.get(k)
    for (const seq of [6, 4, 5, 4, 2, 7]) emit(seq)
    expect(state.events.get(k)!.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(state.events.get(k)).not.toBe(before)
    expect(before!.length).toBe(3) // what a render memoized on is never mutated
    emit(8, {
      type: 'tool_result',
      id: 't',
      isError: false,
      output: 'a'.repeat(100_000) + 'END',
    } as Partial<SessionEvent>)
    const out = (state.events.get(k)!.at(-1) as Extract<SessionEvent, { type: 'tool_result' }>).output
    expect(out.length).toBeLessThan(64_100)
    expect(out).toStartWith('aaa')
    expect(out).toEndWith('END')
    expect(out).toContain('36003 characters cut')
  }
  {
    // a live block grows by what it gained at its end; one past a gap waits for the next whole one
    const { client, push } = fake('lv', { l: [] })
    connect(client)
    await Bun.sleep(10)
    const live = (at: number, chunk: string, full?: true) =>
      push({
        type: 'live',
        host: 'lv',
        session: asSessionId('l'),
        id: 'b',
        kind: 'text',
        at,
        chunk,
        ...(full && { full }),
      })
    const text = () => state.live.get('lv/l')?.get('b')?.text
    live(5, 'late') // joined mid-block: nothing till a whole one
    expect(text()).toBeUndefined()
    live(0, 'hello', true)
    live(5, ' world')
    expect(text()).toBe('hello world')
    live(16, ' lost') // one at 11 was lost: kept as it was
    live(21, '!')
    expect(text()).toBe('hello world')
    live(4, 'ing on and on', true) // a whole tail: it ends at 4 plus its length
    live(17, '.')
    expect(text()).toBe('ing on and on.')
  }
  {
    // a turn's end drops its calls' output tails, not a running ! shell's
    // An interrupted turn ends without its calls' results: their tails go with it, a late one too; a ! shell's stays.
    const { client, push, emit } = fake('ot', { l: [] })
    connect(client)
    await Bun.sleep(10)
    const tail = (id: string) => push({ type: 'output', host: 'ot', session: asSessionId('l'), id, tail: 'x' })
    emit('l', { type: 'turn_start', turn: 1 }, 1)
    emit('l', { type: 'tool_call', id: 'c', name: 'Bash', input: { command: 'make' } }, 2)
    emit('l', { type: 'shell', id: 'sh', command: 'sleep 9' }, 3)
    ;(tail('c'), tail('sh'))
    expect([state.outputs.has('ot/l#c'), state.outputs.has('ot/l#sh')]).toEqual([true, true])
    emit('l', { type: 'turn_end', turn: 1 }, 4)
    tail('c') // late, past its turn's end
    expect([state.outputs.has('ot/l#c'), state.outputs.has('ot/l#sh')]).toEqual([false, true])
    // an older turn's end (a page loaded back) ends no call of a later turn
    emit('l', { type: 'turn_start', turn: 3 }, 8)
    emit('l', { type: 'tool_call', id: 'd', name: 'Bash', input: { command: 'make' } }, 9)
    tail('d')
    emit('l', { type: 'turn_end', turn: 2 }, 7)
    expect(state.outputs.has('ot/l#d')).toBe(true)
  }
  {
    // a call a running background task carries on keeps its output tail past its turn
    // A codex terminal runs on past its turn as a background task (BgTask.tool): its tail stays at the turn's end, and a
    // later one still shows, until its result.
    const { client, push, emit, sessions } = fake('ob', { l: [] })
    connect(client)
    await Bun.sleep(10)
    const tail = (t: string) => push({ type: 'output', host: 'ob', session: asSessionId('l'), id: 'c', tail: t })
    sessions[0]!.tasks = [{ id: 'c', kind: 'bash', description: 'dev', tool: 'c', status: 'running', startedAt: 1 }]
    push({ type: 'hosts' })
    emit('l', { type: 'turn_start', turn: 1 }, 1)
    emit('l', { type: 'tool_call', id: 'c', name: 'Bash', input: { command: 'npm run dev' } }, 2)
    tail('a')
    emit('l', { type: 'turn_end', turn: 1 }, 3)
    expect(state.outputs.get('ob/l#c')).toBe('a')
    tail('a\nb') // past its turn's end
    expect(state.outputs.get('ob/l#c')).toBe('a\nb')
    sessions[0]!.tasks[0]!.status = 'completed' // codex ends the task, then sends the result
    push({ type: 'hosts' })
    emit('l', { type: 'tool_result', id: 'c', output: 'a\nb', isError: false }, 4)
    expect(state.outputs.has('ob/l#c')).toBe(false)
  }
  {
    // a call's result keeps its tail, and a later one shows, while a background task carries the call on
    // opencode's background shell: its call's result comes at once, the task runs on, its output streams under the call.
    const { client, push, emit, sessions } = fake('os', { l: [] })
    connect(client)
    await Bun.sleep(10)
    const tail = (t: string) => push({ type: 'output', host: 'os', session: asSessionId('l'), id: 'c', tail: t })
    sessions[0]!.tasks = [{ id: 'sh', kind: 'bash', description: 'dev', tool: 'c', status: 'running', startedAt: 1 }]
    push({ type: 'hosts' })
    emit('l', { type: 'turn_start', turn: 1 }, 1)
    emit('l', { type: 'tool_call', id: 'c', name: 'shell', input: { command: 'npm run dev' } }, 2)
    tail('a')
    emit('l', { type: 'tool_result', id: 'c', output: 'moved to the background', isError: false }, 3)
    expect(state.outputs.get('os/l#c')).toBe('a')
    emit('l', { type: 'turn_end', turn: 1 }, 4)
    tail('a\nb')
    expect(state.outputs.get('os/l#c')).toBe('a\nb')
    sessions[0]!.tasks[0]!.status = 'completed'
    push({ type: 'hosts' })
    tail('a\nb\nc') // its task ended: no tail
    expect(state.outputs.get('os/l#c')).toBe('a\nb')
    emit('l', { type: 'turn_start', turn: 2 }, 5)
    emit('l', { type: 'turn_end', turn: 2 }, 6) // the turn its end woke: the tail goes
    expect(state.outputs.has('os/l#c')).toBe(false)
  }
  {
    // a sub-agent's live block keeps its parent; its own text or its call's result drops it, the main thread's text does not
    const { client, push, emit } = fake('lp', { l: [] })
    connect(client)
    await Bun.sleep(10)
    const live = (id: string, parent?: string) =>
      push({
        type: 'live',
        host: 'lp',
        session: asSessionId('l'),
        id,
        kind: 'text',
        at: 0,
        chunk: id,
        full: true,
        ...(parent && { parent }),
      })
    const ids = () => [...(state.live.get('lp/l')?.values() ?? [])].map((x) => [x.text, x.parent])
    ;(live('m'), live('s', 'call_s'))
    expect(ids()).toEqual([
      ['m', undefined],
      ['s', 'call_s'],
    ])
    emit('l', { type: 'assistant_text', text: 'main' }, 1)
    expect(ids()).toEqual([['s', 'call_s']])
    emit('l', { type: 'assistant_text', text: 'sub', parent: 'call_s' }, 2)
    expect(ids()).toEqual([])
    live('s2', 'call_s')
    emit('l', { type: 'tool_result', id: 'call_s', output: 'sub', isError: false }, 3)
    expect(ids()).toEqual([])
    live('toolu_w') // a call's input as text (claude's plan file): its tool_call ends it
    emit('l', { type: 'tool_call', id: 'toolu_w', name: 'Write', input: {} }, 4)
    expect(ids()).toEqual([])
  }
})

test('changes coalesce: a burst notifies subscribers once', async () => {
  let n = 0
  const off = subscribe(() => n++)
  for (let i = 0; i < 100; i++) changed()
  await Bun.sleep(30)
  off()
  expect(n).toBe(1)
})

// Slices (Design 2): one flush a frame; a slice subscriber hears only a frame with its slices; the global version and
// subscribers move on every bump, so a subscriber not yet on slices sees no change.
test('slices: one flush a frame, a subscriber hears only its slices, getVersion moves on every bump', async () => {
  const heard = { all: 0, chat: 0, tree: 0 },
    isChat = (s: Slice) => s === 'chat:h/a'
  const offs = [
    subscribe(() => heard.all++),
    subscribeTo(isChat, () => heard.chat++),
    subscribeTo(
      (s) => s === 'tree',
      () => heard.tree++,
    ),
  ]
  const v = getVersion(),
    c = versionOf(isChat)
  bump('chat:h/a')
  bump('chat:h/a', 'notices')
  changed()
  expect([getVersion() - v, versionOf(isChat) - c]).toEqual([3, 2])
  await until(() => heard.all)
  await Bun.sleep(30) // no second flush for the same frame
  expect(heard).toEqual({ all: 1, chat: 1, tree: 0 })
  bump('tree')
  await until(() => heard.tree)
  await Bun.sleep(30)
  expect(heard).toEqual({ all: 2, chat: 1, tree: 1 })
  offs.forEach((off) => off())
})

// Design 2: what each change moves. A row change of ROW_ONLY fields alone is its row's (and its chat's, for an event);
// a change of anything the sidebar shows (status, marks, unread) is the tree's too. A bump moves versions at once.
test('slices: a row change of its own fields moves its row, a change the sidebar shows the tree', async () => {
  const h = 'sl',
    fns = new Set<(u: ClientUpdate) => void>(),
    ss = ['a', 'b'].map((id) => ({ id, status: 'idle', workspace: { id: 'w' }, lastSeq: 2, replySeq: 2 }) as Session)
  let connected = true
  const client = {
    hosts: () => [{ name: h, connected, projects: [], workspaces: [], sessions: [...ss] }], // as the wire: a list of its own
    on: (fn: (u: ClientUpdate) => void) => (fns.add(fn), () => void fns.delete(fn)),
    call: async () => [],
  } as unknown as Client
  const send = (u: ClientUpdate) => fns.forEach((fn) => fn(u))
  const all: Slice[] = ['tree', 'notices', 'app', 'chat:sl/a', 'row:sl/a', 'chat:sl/b', 'row:sl/b', 'live:sl/a']
  const moved = (f: () => void) => {
    const was = all.map((s) => versionOf((x) => x === s))
    f()
    return all.filter((s, i) => versionOf((x) => x === s) !== was[i])
  }
  // as hostd: the row anew, its change naming it
  const row = (id: string, o: Partial<Session>) => () => {
    const i = ss.findIndex((x) => x.id === id),
      s = { ...ss[i]!, ...o }
    ss[i] = s
    send({ type: 'hosts', host: h, change: { session: s } })
  }
  state.seen.set('sl/b', 2) // b read
  connect(client)
  await Bun.sleep(10) // a, selected, read
  expect(moved(() => see('sl/a'))).toEqual(['tree']) // a's unread reply seen
  moved(row('a', {}))
  moved(row('b', {}))
  const reply = () => {
    send({ type: 'event', host: h, event: { type: 'assistant_text', text: 'x', session: 'a', seq: 3, ts: 3 } as never })
    row('a', { lastSeq: 3, replySeq: 3, said: 'x' })()
  }
  expect(moved(reply)).toEqual(['chat:sl/a', 'row:sl/a']) // on screen: seen as it comes
  expect(moved(row('b', { lastSeq: 3, replySeq: 3 }))).toEqual(['tree', 'row:sl/b']) // hidden: now unread
  expect(moved(row('a', { context: { used: 1, window: 2 } as never }))).toEqual(['row:sl/a'])
  // the sidebar's workspace line shows a todo list's done/total: the tree's, 0/2 to 1/2 too
  const todo = (status: string) => ({ text: 'x', status })
  expect(moved(row('a', { todos: [todo('pending'), todo('pending')] as never }))).toEqual(['tree', 'row:sl/a'])
  expect(moved(row('a', { todos: [todo('done'), todo('pending')] as never }))).toEqual(['tree', 'row:sl/a'])
  expect(moved(row('a', { status: 'working' }))).toEqual(['tree', 'row:sl/a'])
  // a hidden chat already working and read: its first reply leaves the mark working, yet it is now unread
  state.seen.set('sl/b', 3)
  moved(row('b', { status: 'working' }))
  expect(moved(row('b', { lastSeq: 4, replySeq: 4, said: 'x' }))).toEqual(['tree', 'row:sl/b'])
  for (const o of [
    { approval: { type: 'approval_request', id: 'p' } as never },
    { tasks: [{ id: 't', kind: 'agent', description: 'd', status: 'running', startedAt: 1 }] as never },
    { bg: 1 },
    { pending: 1 },
    { owes: true as const },
  ])
    expect(moved(row('b', o))).toEqual(['tree', 'row:sl/b'])
  expect(moved(() => see('sl/b'))).toEqual(['tree'])
  expect(moved(() => send({ type: 'output', host: h, session: 'a', id: 'x', tail: 'out' } as never))).toEqual([
    'live:sl/a',
  ])
  expect(moved(() => send({ type: 'pending', host: h, session: 'a', id: 'y', name: 'Bash' } as never))).toEqual([
    'chat:sl/a',
  ])
  connected = false
  expect(moved(() => send({ type: 'hosts', host: h }))).toEqual(['tree']) // a host drop: downSince
})

test('notices: levels, info and ok expire after 6 s, errors after 15 s, repeats count up, last 50', () => {
  jest.useFakeTimers()
  try {
    state.notices = []
    notify('✕ push failed')
    notify('✕ push failed')
    notify('copied', 'ok')
    notify('archived')
    notify('')
    expect(state.notices.map(({ text, level, count }) => [text, level, count])).toEqual([
      ['push failed', 'error', 2],
      ['copied', 'ok', 1],
      ['archived', 'info', 1],
    ])
    jest.advanceTimersByTime(6100)
    expect(state.notices.map((n) => n.text)).toEqual(['push failed'])
    jest.advanceTimersByTime(9000)
    expect(state.notices).toEqual([])
    for (let i = 0; i < 60; i++) notify(`✕ e${i}`)
    expect(state.notices.length).toBe(50)
    expect(state.notices[0]!.text).toBe('e10')
    state.notices = []
  } finally {
    jest.useRealTimers()
  }
})

test('a notice with an action of its own (Undo) keeps its own id: repeats do not count up into one', () => {
  const act = { label: 'Undo', run: () => {} }
  const a = notify('Archived w', 'ok', { act }),
    b = notify('Archived w', 'ok', { act })
  expect(a).not.toBe(b)
  ;[a, b].forEach(dismiss)
})

test('notices: serve down is one standing notice, gone when it is back', async () => {
  let online = true
  const fns = new Set<(u: ClientUpdate) => void>()
  const client = {
    hosts: () => [],
    on: (fn: (u: ClientUpdate) => void) => (fns.add(fn), () => void fns.delete(fn)),
    call: async () => [],
    connected: () => online,
  } as unknown as Client
  const hosts = () => fns.forEach((fn) => fn({ type: 'hosts' }))
  state.notices = []
  connect(client)
  online = false
  hosts()
  hosts()
  const down = new HostError('disconnected', 'serve is disconnected') // ws.ts offline()
  notifyError(down) // a call failing meanwhile
  expect(state.notices.map(({ level, count }) => [level, count])).toEqual([['error', 2]])
  dismiss(state.notices[0]!.id) // dismissed by hand while still down: repeats coalesce as usual
  notifyError(down)
  notifyError(down)
  expect(state.notices.map(({ text, count }) => [text, count])).toEqual([['serve is disconnected', 2]])
  online = true
  hosts()
  state.notices = []
  online = false
  hosts()
  fns.forEach((fn) =>
    fn({ type: 'notice', host: '', workspace: '', text: '✕ another duckdock window is connected to serve' }),
  )
  expect(state.notices.map((n) => n.text)).toEqual(['another duckdock window is connected to serve']) // replaces "reconnecting"
  online = true
  hosts()
  expect(state.notices).toEqual([]) // the refusal goes on reconnect too
  notifyError(new HostError('disconnected', 'box is disconnected')) // a host's, serve up: a toast of its own
  expect(state.notices.map(({ text, offline }) => [text, offline])).toEqual([['box is disconnected', undefined]])
})

test("seen: selecting a chat does not mark it seen; see() does, and follows that chat's live replies", async () => {
  const { client, emit } = fake('sh', { a: reply, b: reply })
  connect(client) // no SeenStore: nothing seeded, both unread
  await Bun.sleep(10)
  select('sh/a')
  expect(isUnread('sh/a')).toBe(true) // selected, not shown yet
  see('sh/a')
  expect(isUnread('sh/a')).toBe(false)
  emit('a', { type: 'assistant_text', text: 'more' }, 4)
  expect(isUnread('sh/a')).toBe(false) // on screen: seen as it arrives
  select('sh/b')
  emit('a', { type: 'turn_end', turn: 2 }, 5)
  expect(['sh/a', 'sh/b'].map(isUnread)).toEqual([true, true])
})

test('loadPrs: a listing answering after a newer request is dropped, so a refresh is never undone', async () => {
  const replies: ((r: unknown) => void)[] = []
  const client = { call: () => new Promise((r) => replies.push(r)) } as unknown as Client
  const list = (draft: boolean) => ({ prs: [{ number: 1, draft }], fetchedAt: 0 })
  const old = loadPrs(client, 'h', asProjectId('p'))
  const fresh = loadPrs(client, 'h', asProjectId('p'), true)
  replies[1]!(list(false)) // the refresh after pr.ready answers first
  await fresh
  replies[0]!(list(true)) // the poll begun before it, late
  await old
  expect((peekPrs('h', asProjectId('p'))!.prs[0] as { draft: boolean }).draft).toBe(false)
})

test('loadTickets: a listing answering after a newer request is dropped, so a filter change is never undone', async () => {
  const replies: ((r: TicketList) => void)[] = []
  const list = () => new Promise<TicketList>((r) => replies.push(r))
  const of = (key: string): TicketList => ({ tickets: [{ key } as TicketList['tickets'][number]], fetchedAt: 0 })
  const old = loadTickets(list, 'o')
  const fresh = loadTickets(list, 'o')
  replies[1]!(of('DD-1')) // the reload after saving the filter
  await fresh
  replies[0]!(of('OTHER-1')) // the poll begun before it, late
  await old
  expect(peekTickets('o')!.tickets.map((x) => x.key)).toEqual(['DD-1'])
})

test('ticketOf: keep the linked key across a missing listing or a different tracker', async () => {
  await loadTickets(
    async () => ({
      tickets: [{ key: 'DD-1', tracker: 'jira', title: 'one' } as TicketList['tickets'][number]],
      fetchedAt: 0,
    }),
    'o',
  )
  expect(ticketOf('o', { key: 'DD-1', tracker: 'jira' })).toMatchObject({ key: 'DD-1', tracker: 'jira', title: 'one' })
  expect(ticketOf('o', { key: 'DD-7', tracker: 'jira' })).toEqual({ key: 'DD-7' }) // the factory's, not listed
  expect(ticketOf('o', { key: 'DD-1', tracker: 'linear' })).toEqual({ key: 'DD-1' })
  expect(ticketOf('o', null)).toBeUndefined()
  expect(ticketOf('other', { key: 'DD-7', tracker: 'jira' })).toEqual({ key: 'DD-7' })
})

test("a host's drop time: set when it goes down after being up, kept while down, cleared on reconnect; none if never up", async () => {
  const fns = new Set<(u: ClientUpdate) => void>()
  const hs = [
    { name: 'up', connected: true },
    { name: 'never', connected: false },
  ].map((h) => ({ ...h, projects: [], workspaces: [], sessions: [] })) as HostState[]
  connect({
    hosts: () => hs,
    on: (fn: (u: ClientUpdate) => void) => (fns.add(fn), () => void fns.delete(fn)),
    call: async () => [],
  } as unknown as Client)
  const hosts = (set?: boolean) => (
    set !== undefined && (hs[0] = { ...hs[0]!, connected: set }),
    fns.forEach((fn) => fn({ type: 'hosts' })),
    state.hosts.map((h) => h.downSince)
  )
  jest.setSystemTime(new Date(1000))
  expect(hosts(false)).toEqual([1000, undefined])
  jest.setSystemTime(new Date(5000))
  expect(hosts()).toEqual([1000, undefined])
  expect(hosts(true)).toEqual([undefined, undefined])
  jest.setSystemTime()
})

test("withChecks: a chat's checkers right after it, in their order; an orphan checker keeps its place; checkTitle cuts the checked title", () => {
  const S = (id: string, x: Partial<Session> = {}) => ({ id, title: id, ...x }) as Session
  const a = S('a', { title: 'fix it' }),
    r1 = S('r1', { reviewOf: asSessionId('a'), title: 'review r1: fix it' }),
    b = S('b'),
    i = S('i', { itemReviewOf: asSessionId('b') }),
    o = S('o', { reviewOf: asSessionId('gone') }),
    r2 = S('r2', { reviewOf: asSessionId('a') })
  expect(withChecks([r1, b, o, a, i, r2], (x) => x).map((x) => x.id)).toEqual([
    asSessionId('b'),
    asSessionId('i'),
    asSessionId('o'),
    asSessionId('a'),
    asSessionId('r1'),
    asSessionId('r2'),
  ])
  expect(checkTitle(r1, a)).toBe('review r1')
  expect(checkTitle(r1)).toBe('review r1: fix it')
})

test('event reads: one per host at a time, the open chat next whatever its place in the queue', async () => {
  const read: string[] = []
  let release = () => {}
  const client = {
    hosts: () => [
      {
        name: 'q',
        connected: true,
        projects: [],
        workspaces: [],
        sessions: ['a', 'b', 'c'].map((id) => ({ id, status: 'idle', workspace: { id: 'w' } }) as Session),
      },
    ],
    on: () => () => {},
    call: async (_h: string, _m: string, p: { session: string }) => {
      read.push(p.session)
      if (read.length === 1) await new Promise<void>((r) => (release = r))
      return []
    },
  } as unknown as Client
  connect(client)
  await Bun.sleep(10)
  expect(read).toEqual(['a']) // the open one only
  select('q/b')
  select('q/c') // both wait for a's read
  release()
  await Bun.sleep(10)
  expect(read).toEqual(['a', 'c', 'b'])
})

test("tabbed: the human's chats have tabs; a child only while it is the open one, or pinned", () => {
  const S = (id: string, x: Partial<Session> = {}) => ({ id, title: id, ...x }) as Session
  expect(tabbed(S('a'), false)).toBe(true)
  expect(tabbed(S('r', { reviewOf: asSessionId('a') }), false)).toBe(false)
  expect(tabbed(S('i', { itemReviewOf: asSessionId('a') }), false)).toBe(false)
  expect(tabbed(S('i', { itemReviewOf: asSessionId('a') }), true)).toBe(true)
  expect(tabbed(S('s', { parent: asSessionId('a') }), false)).toBe(false)
  expect(tabbed(S('s', { parent: asSessionId('a') }), false, true)).toBe(true)
  expect(tabbed(S('s', { parent: asSessionId('a'), archivedAt: 1 }), false, true)).toBe(false)
})

test('dockHub: of two hosts that say they are the hub, the one whose members took the greater epoch', () => {
  const h = (name: string, x: object = {}) => ({ name, ...x })
  expect(
    dockHub([
      h('old', { hub: ['a'] }),
      h('new', { hub: ['b'] }),
      h('a', { member: { name: 'old-1', epoch: 1 } }),
      h('b', { member: { name: 'new-1', epoch: 2 } }),
    ]),
  ).toBe('new')
  expect(dockHub([h('one', { hub: ['a'] }), h('a')])).toBe('one')
})

test("a turn's retries show as one line, its latest; a warning and a moved turn as their own", () => {
  const ev = (seq: number, e: object) => ({ seq, ts: seq, ...e }) as SessionEvent
  const retry = (seq: number, n: number) => ev(seq, { type: 'notice', kind: 'retry', text: 'stream closed', n, of: 5 })
  const es = [
    ev(1, { type: 'turn_start', turn: 1 }),
    retry(2, 1),
    retry(3, 2),
    ev(4, { type: 'turn_start', turn: 2 }),
    retry(5, 1),
  ]
  expect(shownEvents(es).map((e) => e.seq)).toEqual([1, 3, 4, 5])
  expect(noticeLine({ type: 'notice', kind: 'retry', text: 'stream closed', n: 2, of: 5 })).toEqual({
    glyph: '↻',
    text: 'Retrying the request 2/5 · stream closed',
  })
  expect(noticeLine({ type: 'notice', kind: 'reroute', text: 'highRiskCyberActivity', model: 'gpt-6-luna' }).text).toBe(
    'The turn moved to gpt-6-luna · highRiskCyberActivity',
  )
  expect(noticeLine({ type: 'notice', kind: 'warning', text: 'config.toml: old key' })).toEqual({
    glyph: '!',
    text: 'config.toml: old key',
  })
  expect(noticeLine({ type: 'notice', kind: 'compact', text: '' })).toEqual({
    glyph: '⇣',
    text: 'Compacting the context',
  }) // never a bare !
})

// DD-228: a subchat returns its own finished answer: not a copied one, a subagent's, one rewound away or one mid-turn.
test('returnable: the subchat answer that /return and Return to chat send', () => {
  const evs = (...es: AgentEvent[]) =>
    es.map((e, i) => ({ ...e, session: asSessionId('s'), seq: i + 1, ts: i }) as SessionEvent)
  const copied: AgentEvent[] = [
    { type: 'assistant_text', text: 'parent' },
    { type: 'turn_end', turn: 1 },
    { type: 'forked', from: asSessionId('p'), at: 2, agent: 'claude' },
  ]
  const own: AgentEvent[] = [
    { type: 'user', text: 'why?' },
    { type: 'assistant_text', text: 'own' },
    { type: 'assistant_text', text: 'sub', parent: 'tool1' },
  ]
  expect(returnable(evs(...copied))).toBeUndefined()
  expect(returnable(evs(...copied, ...own))).toBeUndefined() // mid-turn
  expect(returnable(evs(...copied, ...own, { type: 'turn_end', turn: 2 }))?.text).toBe('own')
})

// DD-229: a subchat that continues a subagent quotes its report, never claude's launch note of a background one.
test('subagentBrief: the report once the task ended, its latest result', () => {
  const evs = [
    { type: 'tool_result', id: 'ag', output: 'Async agent launched successfully.', isError: false },
    { type: 'tool_result', id: 'ag', output: 'all 48 pass', isError: false },
  ].map((e, i) => ({ ...e, session: asSessionId('s'), seq: i + 1, ts: i }) as SessionEvent)
  const task = { id: 't', kind: 'agent', description: 'run tests', tool: 'ag', startedAt: 0 } as const
  expect(subagentBrief(evs.slice(0, 1), { ...task, status: 'running' })).toBe('Subagent task: run tests')
  expect(subagentBrief(evs, { ...task, status: 'completed' })).toBe('Subagent task: run tests\n\nall 48 pass')
})

// The tree or row:k decision (movesTree), over each ROW_ONLY field and the fields the sidebar shows: a change of a
// ROW_ONLY field alone moves its row only; any other field, a new or a gone row, or an unread that flips, the tree too.
test('movesTree: ROW_ONLY fields alone stay in the row; tree fields, a new or gone row and unread move the tree', () => {
  const base = {
    id: asSessionId('mt'),
    title: 't',
    status: 'idle',
    workspace: { id: 'w', label: 'w' },
    lastSeq: 2,
    replySeq: 2,
  } as unknown as Session
  state.seen.set('mh/mt', 2)
  const cases: [Partial<Session>, boolean][] = [
    [{ said: 'x' }, false],
    [{ lastSeq: 3 }, false],
    [{ context: { used: 1, window: 2 } as never }, false],
    [{ suggestion: 'next' } as never, false],
    [{ workspace: { id: 'w', label: 'w' } as never }, false], // a new object, the same value
    [{ replySeq: 3 }, true], // now unread
    [{ status: 'working' }, true],
    [{ title: 'u' }, true],
    [{ workspace: { id: 'w', label: 'v' } as never }, true],
    [{ todos: [{ text: 'x', status: 'pending' }] as never }, true],
    [{ bg: 1 }, true],
    [{ owes: true as const }, true],
    [{ pending: 1 }, true],
  ]
  expect(cases.map(([o]) => movesTree('mh', base, { ...base, ...o }))).toEqual(cases.map(([, t]) => t))
  expect([movesTree('mh', undefined, base), movesTree('mh', base, undefined)]).toEqual([true, true])
  state.seen.delete('mh/mt')
})
