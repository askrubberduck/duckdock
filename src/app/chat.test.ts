import { expect, test } from 'bun:test'

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'

import { state } from '../client/store.ts'
import { askChanges, ticketEditOf } from '../client/tools.ts'
import { groupTurns } from '../client/transcript.ts'
import type { HostState } from '../client/types.ts'
import { handoffText } from '../hostd/handoff.ts'
import { asSessionId, asWorkspaceId } from '../ids.ts'
import { CODEX_PLAN, REFS_HEAD, type AgentEvent, type BgTask, type SessionEvent } from '../protocol.ts'
import { ApprovalStrip } from './chat-composer.tsx'
import { OpenEvent, Deliver, Omitted } from './chat-rows.tsx'
import { Chat } from './chat.tsx'
import { ItemView } from './item-body.tsx'

// Events one second apart from ts 1000.
const evs = (...es: AgentEvent[]) =>
  es.map((e, i) => ({ ...e, session: asSessionId('s'), seq: i + 1, ts: 1000 * (i + 1) }) as SessionEvent)

// A fork's first message that names a chat: hostd appends its tags' snapshots to the hand-off (sessions-turns.ts send).
// Two folded cards: the hand-off and the snapshots, by their own label (review r2).
test("a context with a hand-off and tags' snapshots: two cards; a hand-off that quotes a snapshots' block: one", () => {
  const refs = `${REFS_HEAD}\n<duckdock-message>\nChat @pintail review [s3]\n</duckdock-message>`
  const ts = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      { type: 'turn_end', turn: 1 },
      { type: 'forked', from: asSessionId('src'), at: 2, agent: 'claude' },
      { type: 'user', text: 'ask @pintail', context: `You continue a chat…\n\n${refs}` },
    ),
  )
  const html = renderToString(
    createElement(ItemView, { i: ts.at(-1)!.items[0]!, running: false, link: () => ({ title: 'schema move' }) }),
  )
  expect(html.match(/class="[^"]*ctx-card/g)).toHaveLength(2)
  expect(html).toContain('Context of the references')
  // A hand-off that quotes a sent message's block (handoffText indents it after its speaker) is one card (review of
  // #903 tails: the first head found split it).
  const quoted = handoffText({
    agent: 'claude',
    events: [{ type: 'user', text: `see\n${refs}` }],
    status: null,
  })
  const one = groupTurns(
    evs(
      { type: 'forked', from: asSessionId('src'), at: 2, agent: 'claude' },
      { type: 'user', text: 'go on', context: quoted },
    ),
  )
  const plain = renderToString(
    createElement(ItemView, { i: one.at(-1)!.items[0]!, running: false, link: () => ({ title: 'schema move' }) }),
  )
  expect(plain.match(/class="[^"]*ctx-card/g)).toHaveLength(1)
  expect(plain).not.toContain('Context of the references')
})

// A plan handed off from another host: the one send is the plan and the human's words. The plan's folded mirror
// comes first, then the words are a bubble. A comment the text lost (cut) still shows.
test("a plan from another host: the plan, and the human's words one time, as a bubble", () => {
  const html = (text: string) => {
    const u = groupTurns(
      evs({ type: 'user', text, planFrom: asSessionId('src'), planTitle: 'schema move', planComment: 'use sqlite' }),
    )[0]!.items[0]!
    return renderToString(createElement(ItemView, { i: u, running: false, link: () => ({ title: 'src' }) }))
  }
  const cut = html('Implement this plan:\n\n# Plan…')
  expect(cut).toMatch(/class="user-msg">use sqlite</)
  expect(cut).toContain('decision plan')
  const whole = html('Implement this plan:\n\n# Plan\n\n1. **do** it\n\nuse sqlite')
  expect(whole.match(/use sqlite/g)).toHaveLength(1)
  expect(whole).toMatch(/class="user-msg">use sqlite</)
  expect(whole).not.toMatch(/class="user-msg">[^<]*Implement this plan/)
})

test("approval diffs: each codex change, input.diff as a fallback, claude's Edit input", () => {
  const diff = '@@ -1,2 +1,2 @@\n a\n-b\n+c'
  const cs = askChanges('Edit', {
    changes: [
      { path: 'x.ts', kind: { type: 'update' }, diff },
      { path: 'new.ts', kind: 'add', diff: 'one\ntwo\n' },
      { path: 'gone.ts', kind: 'delete', diff: 'old' },
    ],
    grantRoot: '/r',
  })
  expect(cs.map((c) => [c.path, c.add, c.del])).toEqual([
    ['x.ts', 1, 1],
    ['new.ts', 2, 0],
    ['gone.ts', 0, 1],
  ])
  expect(cs[0]!.lines.map((l) => `${l.k}${l.s}`)).toEqual([' a', '-b', '+c'])
  expect(askChanges('Edit', { changes: [{ path: 'x.ts' }], diff }).map((c) => [c.path, c.add, c.del])).toEqual([
    ['x.ts', 1, 1],
  ])
  expect(
    askChanges('Edit', { file_path: 'y.ts', old_string: 'a', new_string: 'b' }).map((c) => [c.path, c.add, c.del]),
  ).toEqual([['y.ts', 1, 1]])
  expect(askChanges('Bash', { command: 'ls' })).toEqual([])
})

test("a ticket_edit's approval: the title before and after, each changed line of the description; not read: its input", () => {
  const body = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n')
  const ask = {
    type: 'approval_request',
    id: 'a',
    tool: 'mcp__duckdock__ticket_edit',
    input: { title: 'New', body: `Kind: code\n${body}` },
    before: { key: 'DD-74', title: 'Old', body, tracker: 'jira' },
    session: asSessionId('s'),
    seq: 1,
    ts: 0,
  } as const
  const html = renderToString(createElement(ApprovalStrip, { ask, approve: () => {} }))
  for (const s of ['Title: Old → New', 'Kind: code']) expect(html).toContain(s)
  const same = renderToString(createElement(ApprovalStrip, { ask: { ...ask, input: { body } }, approve: () => {} }))
  expect(same).toContain('DD-74: no change to its title or description')
  expect(
    renderToString(createElement(ApprovalStrip, { ask: { ...ask, before: undefined }, approve: () => {} })),
  ).toContain('&quot;title&quot;: &quot;New&quot;') // no read: its input
  // changed at both ends of 100 lines: both changes show
  const long = Array.from({ length: 100 }, (_, i) => `row ${i + 1}`),
    ends = [`ROW 1`, ...long.slice(1, 99), `ROW 100`].join('\n')
  const ed = ticketEditOf({
    tool: 'mcp__duckdock__ticket_edit',
    input: { body: ends },
    before: { key: 'DD-74', title: 'T', body: long.join('\n') },
  })!
  expect(ed.body!.lines.filter((l) => l.k !== ' ').map((l) => `${l.k}${l.s}`)).toEqual([
    '-row 1',
    '+ROW 1',
    '-row 100',
    '+ROW 100',
  ])
})

test("an approval's change with no diff still shows its path", () => {
  const ask = {
    type: 'approval_request',
    id: 'a',
    tool: 'Edit',
    input: {
      changes: [
        { path: 'big.ts', kind: 'update', diff: '@@ -1 +1 @@\n-a\n+b' },
        { path: 'keys', kind: 'add', diff: '' },
      ],
    },
    session: asSessionId('s'),
    seq: 1,
    ts: 0,
  } as const
  expect(askChanges(ask.tool, ask.input).map((c) => c.path)).toEqual(['big.ts', 'keys'])
  expect(askChanges('Edit', { changes: [{ path: 'k2', kind: 'add', diff: '…' }] })[0]!.lines.length).toBe(1) // a file that is just "…"
  expect(renderToString(createElement(ApprovalStrip, { ask, approve: () => {} }))).toContain('its diff is not shown')
})

test('an approval cut for transport says how much is hidden', () => {
  const strip = (hidden?: number) =>
    renderToString(
      createElement(ApprovalStrip, {
        ask: {
          type: 'approval_request',
          id: 'a',
          tool: 'Bash',
          input: { command: 'ls' },
          hidden,
          session: asSessionId('s'),
          seq: 1,
          ts: 0,
        },
        approve: () => {},
      }),
    )
  expect(strip(1234)).toContain('1234 more characters of this request are not shown')
  expect(strip()).not.toContain('not shown')
})

test("a plan's approval is a message, not JSON; its strip has approve, deny and hand off", () => {
  const ask = {
    type: 'approval_request',
    id: 'p',
    tool: CODEX_PLAN,
    input: { plan: '# Plan: Edit `it`\r\n\n## Steps\n\n1. **edit** it' },
  } as const
  const chat = renderToString(
    createElement(Chat, {
      k: 'h/s',
      agent: 'codex',
      status: 'needs-approval',
      ws: 'w',
      dir: '/w',
      approve: () => {},
      changes: () => {},
      strip: 'p',
      link: () => ({ title: '' }),
      image: () => new Promise<never>(() => {}),
      events: evs({ type: 'user', text: 'plan it' }, { type: 'turn_start', turn: 1 }, ask, {
        type: 'turn_end',
        turn: 1,
      }),
    }),
  )
  expect(chat).toContain('<strong>edit</strong>')
  expect(chat).not.toContain('&quot;plan&quot;')
  const html = renderToString(
    createElement(ApprovalStrip, {
      ask: { ...ask, session: asSessionId('s'), seq: 1, ts: 0 },
      approve: () => {},
      plan: { act: () => {}, handOff: () => {}, hosts: () => ({ hosts: [] }) },
    }),
  )
  for (const b of ['>Approve<', '>Deny<', '>Hand off<']) expect(html).toContain(b)
  expect(html).not.toContain('Steps')
})

test('a turn an error ended says failed, not interrupted; a cut turn and its step without a result say interrupted', () => {
  const html = (events: SessionEvent[], status: 'idle' | 'error' = 'error') =>
    renderToString(
      createElement(Chat, {
        k: 'h/s',
        agent: 'claude',
        status,
        ws: 'w',
        dir: '/w',
        approve: () => {},
        changes: () => {},
        link: () => ({ title: '' }),
        image: () => new Promise<never>(() => {}),
        events,
      }),
    )
  const failed = html(
    evs(
      { type: 'user', text: 'go' },
      { type: 'error', message: 'agent start failed: claude executable not found on PATH' },
    ),
  )
  expect(failed).toContain('>failed<')
  expect(failed).not.toContain('interrupted')
  const cut = html(
    evs(
      { type: 'user', text: 'go' },
      { type: 'turn_start', turn: 1 },
      { type: 'assistant_text', text: 'a' },
      { type: 'user', text: 'next' },
      { type: 'turn_start', turn: 2 },
    ),
    'idle',
  )
  expect(cut).toContain('>interrupted<!-- --> · ')
  // a step the cut left without a result, not one done with no output
  const grep = { type: 'tool_call', id: 'g', name: 'Grep', input: { pattern: 'x' } } as const
  const step = (...more: AgentEvent[]) =>
    html(
      evs({ type: 'user', text: 'go' }, { type: 'turn_start', turn: 1 }, grep, ...more, { type: 'turn_end', turn: 1 }),
      'idle',
    )
  expect(step()).toContain('<span class="meta trunc">interrupted</span>')
  expect(step({ type: 'tool_result', id: 'g', output: '', isError: false })).not.toContain('interrupted')
})

test('a step or message with a part not shown has a line to open it, which opens that event', () => {
  const events = evs(
    { type: 'turn_start', turn: 1 },
    { type: 'tool_call', id: 'e', name: 'Edit', input: { file_path: 'a.ts' } },
    { type: 'tool_result', id: 'e', output: 'ok', isError: false },
    { type: 'assistant_text', text: '[text too large to show]' },
    { type: 'turn_end', turn: 1 },
  ).map((e) =>
    e.seq === 3 ? { ...e, omitted: 'patch (6.0 MB)' } : e.seq === 4 ? { ...e, omitted: 'text (5.1 MB)' } : e,
  )
  const chat = createElement(Chat, {
    k: 'h/s',
    agent: 'claude',
    status: 'idle',
    ws: 'w',
    dir: '/w',
    approve: () => {},
    changes: () => {},
    link: () => ({ title: '' }),
    image: () => new Promise<never>(() => {}),
    events,
  })
  const html = renderToString(createElement(OpenEvent.Provider, { value: () => {} }, chat)).replace(/<!-- -->/g, '') // main.tsx's: the host's pager
  for (const s of ['patch (6.0 MB)', 'text (5.1 MB)']) expect(html).toContain(`${s} not shown — open`)
  // none (a paired device: no terminal to page it in): only that it is not shown
  const plain = renderToString(chat).replace(/<!-- -->/g, '')
  expect(plain).toContain('patch (6.0 MB) not shown')
  expect(plain).not.toContain('not shown — open')
  const opened: number[] = []
  const [b] = Omitted({ evs: [events[2]!], open: (seq) => opened.push(seq) }) as { props: { onClick: () => void } }[]
  b!.props.onClick()
  expect(opened).toEqual([3])
})

test('held messages: only the one y / n answer shows the keys', () => {
  const msg = (id: string): AgentEvent => ({
    type: 'message',
    id,
    from: asSessionId('o'),
    fromTitle: 'Other',
    workspace: 'w',
    text: id,
  })
  const html = renderToString(
    createElement(
      Deliver.Provider,
      { value: { keyed: 'm2', act: async () => {} } },
      createElement(Chat, {
        k: 'h/s',
        agent: 'claude',
        status: 'idle',
        ws: 'w',
        dir: '/w',
        approve: () => {},
        changes: () => {},
        link: () => ({ title: '' }),
        image: () => new Promise<never>(() => {}),
        events: evs(msg('m1'), msg('m2')),
      }),
    ),
  )
  expect(html.match(/<kbd>y<\/kbd>/g)?.length).toBe(1)
  expect(html.indexOf('<kbd>y</kbd>')).toBeGreaterThan(html.indexOf('>m2<'))
})

test('a running command shows its live lines; ended, none of them, and its exit code', () => {
  const html = (events: SessionEvent[], status: 'working' | 'idle') =>
    renderToString(
      createElement(Chat, {
        k: 'h/s',
        agent: 'claude',
        status,
        ws: 'w',
        dir: '/w',
        approve: () => {},
        changes: () => {},
        link: () => ({ title: '' }),
        image: () => new Promise<never>(() => {}),
        events,
      }),
    )
  state.outputs.set('h/s#t', 'PASS a.test\nPASS b.test\n')
  state.outputs.set('h/s#sh', 'building\n')
  try {
    const run = html(
      evs(
        { type: 'shell', id: 'sh', command: 'make' },
        { type: 'user', text: 'go' },
        { type: 'turn_start', turn: 1 },
        { type: 'tool_call', id: 't', name: 'Bash', input: { command: 'npm test' } },
      ),
      'working',
    )
    expect(run).toContain('<pre class="log live">PASS a.test\nPASS b.test</pre>')
    expect(run).toContain('<pre class="log live">building</pre>')
    const done = html(
      evs(
        { type: 'shell', id: 'sh', command: 'make' },
        { type: 'shell_end', id: 'sh', output: 'boom', exitCode: 2 },
        { type: 'user', text: 'go' },
        { type: 'turn_start', turn: 1 },
        { type: 'tool_call', id: 't', name: 'Bash', input: { command: 'npm test' } },
        { type: 'tool_result', id: 't', output: 'PASS', isError: false },
        { type: 'turn_end', turn: 1 },
      ),
      'idle',
    )
    expect(done).not.toContain('log live')
    expect(done).toContain('✕ exit 2')
  } finally {
    state.outputs.clear()
  }
})

// A codex sub-agent's spawn and a codex terminal end after their turn: a running background task (BgTask.tool) keeps
// them running, with their age and output, not "interrupted".
test('a call a running background task carries on runs past its turn', () => {
  const html = () =>
    renderToString(
      createElement(Chat, {
        k: 'h/s',
        agent: 'codex',
        status: 'idle',
        ws: 'w',
        dir: '/w',
        approve: () => {},
        changes: () => {},
        link: () => ({ title: '' }),
        image: () => new Promise<never>(() => {}),
        events: evs(
          { type: 'user', text: 'go' },
          { type: 'turn_start', turn: 1 },
          { type: 'tool_call', id: 'a', name: 'Agent', input: { description: 'look' }, kind: 'agent' },
          { type: 'turn_end', turn: 1 }, // a turn each: two calls would fold
          { type: 'turn_start', turn: 2 },
          { type: 'tool_call', id: 't', name: 'Bash', input: { command: 'npm run dev' } },
          { type: 'turn_end', turn: 2 },
        ),
      }),
    )
  const task = (id: string, kind: BgTask['kind']): BgTask => ({
    id,
    kind,
    description: id,
    tool: id,
    status: 'running',
    startedAt: 1,
  })
  state.outputs.set('h/s#t', 'listening on 3000\n')
  try {
    expect(html()).not.toContain('listening on 3000') // no task: the turn's end ended them
    expect(html()).toContain('interrupted')
    state.hosts = [
      {
        name: 'h',
        sessions: [{ id: asSessionId('s'), tasks: [task('a', 'agent'), task('t', 'bash')] }],
      } as unknown as HostState,
    ]
    const on = html()
    expect(on).toContain('<pre class="log live">listening on 3000</pre>')
    expect(on).not.toContain('interrupted')
  } finally {
    state.outputs.clear()
    state.hosts = []
  }
})

test("review: a card's latest round shows its verdict, the findings their place and their fix", () => {
  const round = (n: number, pass: boolean | null, state: 'open' | 'fixed' = 'open') => ({
    round: n,
    sha: `${n}234567890`,
    reviewer: asSessionId(`r${n}`),
    agent: 'codex' as const,
    pass,
    notes: '',
    since: null,
    ts: 1,
    criteria: [{ id: 'c1', text: 'the task is done', pass: !!pass, evidence: 'read it' }],
    findings: [
      {
        id: `r${n}f1`,
        file: 'src/a.ts',
        line: 7,
        text: 'off by one',
        state,
        ...(state === 'fixed' && { sha: '9a0e3b1c' }),
      },
    ],
  })
  const card = (...rounds: ReturnType<typeof round>[]): AgentEvent => ({
    type: 'review',
    review: { session: asSessionId('s'), workspace: asWorkspaceId('w'), rounds },
  })
  const events = evs(
    { type: 'user', text: 'go' },
    { type: 'turn_start', turn: 1 },
    { type: 'turn_end', turn: 1 },
    card(round(1, false, 'fixed'), round(2, true)),
  )
  const html = renderToString(
    createElement(Chat, {
      k: 'h/s',
      agent: 'claude',
      status: 'idle',
      ws: 'w',
      dir: '/w',
      approve: () => {},
      changes: () => {},
      link: () => ({ title: '' }),
      image: () => new Promise<never>(() => {}),
      events,
    }),
  ).replaceAll('<!-- -->', '')
  expect(html).toContain('APPROVE')
  expect(html).toContain('src/a.ts:7')
  expect(html).toContain('fixed by 9a0e3b1')
})

test('Chat shows a pending message till its own event comes: a foreign event or an upload under way keeps it', () => {
  const baseProps = {
    k: 'h/s',
    agent: 'antigravity' as const,
    status: 'idle' as const,
    ws: 'w',
    dir: '/d',
    approve: () => {},
    changes: () => {},
    link: () => ({ title: '' }),
    image: async () => ({ mime: 'image/png', data: '' }),
    pendingSend: { text: 'hello agy', atts: [], baseSeq: 1, progress: null },
  }
  const before = renderToString(
    createElement(Chat, { ...baseProps, events: evs({ type: 'user', text: 'earlier' }) }),
  ).replace(/<!-- -->/g, '')
  expect(before).toContain('hello agy')
  // Foreign user event (another client or board relay) never hides our pending bubble
  const foreign = renderToString(
    createElement(Chat, {
      ...baseProps,
      events: evs({ type: 'user', text: 'earlier' }, { type: 'user', text: 'from another client' }),
    }),
  ).replace(/<!-- -->/g, '')
  expect(foreign).toContain('hello agy')
  // Even a matching text does not hide an attachment upload still in progress
  const stillUploading = renderToString(
    createElement(Chat, {
      ...baseProps,
      pendingSend: {
        text: 'hello agy',
        atts: [{ name: 'a.png', mime: 'image/png', bytes: 3, data: 'AAAA', n: 1, url: '' }],
        baseSeq: 1,
        progress: { done: 50, total: 100 },
      },
      events: evs({ type: 'user', text: 'earlier' }, { type: 'user', text: 'hello agy' }),
    }),
  ).replace(/<!-- -->/g, '')
  expect(stillUploading).toContain('50%')
  const after = renderToString(
    createElement(Chat, {
      ...baseProps,
      events: evs({ type: 'user', text: 'earlier' }, { type: 'user', text: 'hello agy' }),
    }),
  ).replace(/<!-- -->/g, '')
  expect(after.match(/hello agy/g)?.length).toBe(1)
})
