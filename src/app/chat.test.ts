import { afterEach, expect, test } from 'bun:test'

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'

import { state } from '../client/store.ts'
import { askChanges, ticketEditOf } from '../client/tools.ts'
import { groupTurns, type Item } from '../client/transcript.ts'
import type { HostState } from '../client/types.ts'
import { handoffText } from '../hostd/handoff.ts'
import { setLang } from '../i18n/index.ts'
import { asSessionId, asWorkspaceId } from '../ids.ts'
import { CODEX_PLAN, REFS_HEAD, type AgentEvent, type BgTask, type SessionEvent } from '../protocol.ts'
import { ApprovalStrip } from './chat-composer.tsx'
import { OpenEvent, Deliver, Omitted, Opens, PendingBubble } from './chat-rows.tsx'
import { Chat } from './chat.tsx'
import { ItemView } from './item-body.tsx'
import { syncLoadout } from './models.tsx'

afterEach(() => setLang('en'))

// Events one second apart from ts 1000.
const evs = (...es: AgentEvent[]) =>
  es.map((e, i) => ({ ...e, session: asSessionId('s'), seq: i + 1, ts: 1000 * (i + 1) }) as SessionEvent)
const call = (id: string, name = 'Bash'): AgentEvent => ({ type: 'tool_call', id, name, input: { command: id } })
const res = (id: string, isError = false): AgentEvent => ({ type: 'tool_result', id, output: 'ok', isError })

test("a fork's first message: its context is a folded card naming the source chat and its turns, the text a bubble below", () => {
  const ts = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      { type: 'turn_end', turn: 1 },
      { type: 'forked', from: asSessionId('src'), at: 2, agent: 'claude' },
      { type: 'user', text: 'check the plan', context: 'You continue a chat…' },
    ),
  )
  const u = ts.at(-1)!.items[0]!
  const html = renderToString(createElement(ItemView, { i: u, running: false, link: () => ({ title: 'schema move' }) }))
  expect(html).toContain('ctx-card')
  expect(html).toContain('Context from &quot;schema move&quot;')
  expect(html).toContain('1 turn · 1k characters')
  expect(html).toContain('check the plan')
})

// A fork's first message that names a chat: hostd appends its tags' snapshots to the hand-off (sessions-turns.ts send).
// Two folded cards: the hand-off by its source chat, then the snapshots by their own label (review r2).
test("a context with a hand-off and tags' snapshots: two cards, the snapshots' labelled apart", () => {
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
  expect(html.indexOf('Context from &quot;schema move&quot;')).toBeLessThan(html.indexOf('Context of the references'))
  expect(html).toContain('1 turn · ')
  expect(html.match(/1 turn/g)).toHaveLength(1) // the snapshots' card counts no turns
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

// A plan handed off from another host: the one send is the plan and the human's words. The plan's folded mirror names
// the source there (no link), then the words are a bubble. A comment the text lost (cut) still shows.
test("a plan from another host: the plan's mirror by the source's title, the human's words a bubble", () => {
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
  expect(whole).toMatch(/<span class="plan-head">plan from chat (<!-- -->)?«schema move»<\/span><\/summary>/)
  expect(whole).toContain('<strong>do</strong>') // the plan as markdown
  expect(whole.match(/use sqlite/g)).toHaveLength(1)
  expect(whole).toMatch(/class="user-msg">use sqlite</)
  expect(whole).not.toMatch(/class="user-msg">[^<]*Implement this plan/)
})

// DD-180: its call trimmed out of the loaded events: a done line from its own text, never a "?" row; loaded, the full row.
test('a late result whose call is not loaded is a done line from its own text', () => {
  const late: AgentEvent = {
    type: 'tool_result',
    id: 'b',
    output: 'Background command finished\nexit 0',
    isError: false,
  }
  const html = (...es: AgentEvent[]) =>
    renderToString(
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
        events: evs(...es),
      }),
    )
  const cut = html({ type: 'turn_start', turn: 1 }, late, { type: 'turn_end', turn: 1 })
  expect(cut).toContain('<span class="meta trunc out">Background command finished</span>')
  expect(cut).not.toContain('<b>?</b>')
  const full = html({ type: 'turn_start', turn: 1 }, call('b'), res('b'), late, { type: 'turn_end', turn: 1 })
  expect(full).toContain('<span class="flex-none">Bash</span>')
})

test("a chat's step groups follow serve's loadout (groupSteps)", () => {
  let emit: Parameters<Parameters<typeof syncLoadout>[0]['on']>[0] = () => {}
  const stop = syncLoadout({ on: (fn) => ((emit = fn), () => true), setLoadout: async () => {} })
  const html = () =>
    renderToString(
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
        events: evs({ type: 'turn_start', turn: 1 }, call('a'), res('a'), call('b'), res('b'), {
          type: 'turn_end',
          turn: 1,
        }),
      }),
    )
  try {
    expect(html()).toContain('2 tool uses')
    emit({ type: 'loadout', groupSteps: false })
    expect(html()).not.toContain('2 tool uses')
    expect(html().match(/<span class="flex-none">Bash<\/span>/g)).toHaveLength(2)
    emit({ type: 'loadout' }) // absent: on
    expect(html()).toContain('2 tool uses')
  } finally {
    emit({ type: 'loadout' })
    stop()
  }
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

test("a ticket_edit's approval: the question, the title before and after, the description's diff with unchanged ends folded", () => {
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
  for (const s of [
    'Edit DD-74? title · description · Jira +1 −0',
    'Title: Old → New',
    'DD-74 description · +1 −0',
    'Kind: code',
    'line 3',
    '… 17 unchanged lines',
  ])
    expect(html).toContain(s)
  expect(html).not.toContain('line 4<') // past the context: folded
  const same = renderToString(createElement(ApprovalStrip, { ask: { ...ask, input: { body } }, approve: () => {} }))
  expect(same).toContain('DD-74: no change to its title or description')
  expect(same).toContain('Edit DD-74?<') // no field changes: no tracker name alone
  expect(
    renderToString(createElement(ApprovalStrip, { ask: { ...ask, before: undefined }, approve: () => {} })),
  ).toContain('&quot;title&quot;: &quot;New&quot;') // no read: its input
  // changed at both ends of 100 lines: the 98 between fold to their first and last 3 and a count
  const long = Array.from({ length: 100 }, (_, i) => `row ${i + 1}`),
    ends = [`ROW 1`, ...long.slice(1, 99), `ROW 100`].join('\n')
  const ed = ticketEditOf({
    tool: 'mcp__duckdock__ticket_edit',
    input: { body: ends },
    before: { key: 'DD-74', title: 'T', body: long.join('\n') },
  })!
  expect(ed.body!.lines.map((l) => `${l.k}${l.s}`)).toEqual([
    '-row 1',
    '+ROW 1',
    ' row 2',
    ' row 3',
    ' row 4',
    ' … 92 unchanged lines',
    ' row 97',
    ' row 98',
    ' row 99',
    '-row 100',
    '+ROW 100',
  ])
  expect([ed.body!.add, ed.body!.del, ed.folded]).toEqual([2, 2, 0])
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

test("a plan's approval is a message, not JSON; its strip has approve, deny and a hand-off menu", () => {
  const ask = {
    type: 'approval_request',
    id: 'p',
    tool: CODEX_PLAN,
    input: { plan: '# Plan: Edit `it`\r\n\n## Steps\n\n1. **edit** it' },
  } as const
  const chat = (...more: AgentEvent[]) =>
    renderToString(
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
        events: evs(
          { type: 'user', text: 'plan it' },
          { type: 'turn_start', turn: 1 },
          ask,
          { type: 'turn_end', turn: 1 },
          ...more,
        ),
      }),
    )
  expect(chat()).toContain('<strong>edit</strong>')
  expect(chat()).not.toContain('&quot;plan&quot;')
  // its # heading is the head's title as plain text, not a second heading in the body; a ## section stays
  expect(chat()).toContain('Plan · Edit it · 1 step')
  expect(chat()).not.toContain('<h1')
  expect(chat()).toContain('<h2')
  expect(chat()).toMatch(/<div class="decision plan"><details open/)
  expect(chat({ type: 'approval_resolved', id: 'p', decision: 'deny' })).toContain('Plan · Edit it · 1 step · denied')
  expect(chat({ type: 'approval_resolved', id: 'p', decision: 'allow' })).toMatch(
    /<details><summary><span class="chev">.*?<\/span><span class="plan-head">Plan · Edit it · 1 step · approved</,
  )
  const html = renderToString(
    createElement(ApprovalStrip, {
      ask: { ...ask, session: asSessionId('s'), seq: 1, ts: 0 },
      approve: () => {},
      plan: { act: () => {}, handOff: () => {}, hosts: () => ({ hosts: [] }) },
    }),
  )
  expect(html).toContain('Approve the plan?')
  for (const b of ['>Approve<', '>Deny<', '>Hand off<svg']) expect(html).toContain(b) // Hand off's chevron is an icon
  expect(html).toContain('aria-haspopup="menu"')
  expect(html).not.toContain('Steps')
})

test("a plan's three outcomes: approved, handed off (one block naming the chat that runs it), denied with the reason; the new chat mirrors it", () => {
  const ask = { type: 'approval_request', id: 'p', tool: 'ExitPlanMode', input: { plan: '1. do it' } } as const
  const link = (id: string) =>
    id === 'n' ? { title: 'Hosts archive', status: 'working' as const, open: () => {} } : { title: 'Archive review' }
  const chat = (events: SessionEvent[], from?: string) =>
    renderToString(
      createElement(Chat, {
        k: 'h/s',
        agent: 'claude',
        status: 'idle',
        ws: 'w',
        dir: '/w',
        approve: () => {},
        changes: () => {},
        link,
        image: () => new Promise<never>(() => {}),
        events,
        ...(from && { from: asSessionId(from) }),
      }),
    )
  const plan = (...more: AgentEvent[]) =>
    chat(evs({ type: 'user', text: 'plan it' }, { type: 'turn_start', turn: 1 }, ask, ...more))
  const handOff: AgentEvent[] = [
    { type: 'handoff', to: asSessionId('n'), agent: 'claude' },
    { type: 'approval_resolved', id: 'p', decision: 'deny', to: asSessionId('n') },
  ]
  const handed = plan(...handOff)
  expect(handed).toContain('Plan · 1 step · handed off')
  expect(handed).toMatch(/run by <button class="link">Hosts archive<\/button><span class="muted"> · working/)
  expect(handed).not.toContain('Continued in') // no row of its own
  expect(handed).not.toContain('denied')
  expect(handed).toMatch(/<details><summary>/) // folded
  expect(plan({ type: 'approval_resolved', id: 'p', decision: 'allow' })).toContain('Plan · 1 step · approved')
  const denied = plan({ type: 'approval_resolved', id: 'p', decision: 'deny', message: 'ask about the hub first' })
  expect(denied).toContain('Plan · 1 step · denied')
  expect(denied).toContain('«ask about the hub first»')
  expect(plan({ type: 'handoff', to: asSessionId('n'), agent: 'codex' })).toContain('Continued in Hosts archive') // an agent's hand-off keeps its row

  const mirror = chat(
    evs({ type: 'user', text: 'Implement this plan:\n\n1. do it', planFrom: asSessionId('s0') }),
    's0',
  )
  expect(mirror).toMatch(
    /<details><summary><span class="chev">.*?<\/span><span class="plan-head">plan from chat (<!-- -->)?«Archive review»<\/span><\/summary>/,
  ) // folded
  expect(mirror).not.toContain('Continued from')
  expect(chat(evs({ type: 'user', text: 'go on' }), 's0')).toContain('Continued from Archive review')
  setLang('ru')
  expect(plan(...handOff)).toContain('План · 1 шаг · передан')
  expect(chat(evs({ type: 'user', text: 'x', planFrom: asSessionId('s0') }), 's0')).toContain('план из чата')
})

test("steps: one row each with its kind icon, the agent's description as title, the error line, an edit's +/-, no body until opened; thinking folds to its first line", () => {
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
      events: evs(
        { type: 'user', text: 'go' },
        { type: 'turn_start', turn: 1 },
        { type: 'thinking', text: 'I should check the rules first.\nThen edit.' },
        { type: 'turn_end', turn: 1 }, // a turn each: back-to-back steps would fold
        { type: 'turn_start', turn: 2 },
        {
          type: 'tool_call',
          id: 'b',
          name: 'Bash',
          input: { command: 'gh stack --help', description: 'Check gh-stack' },
        },
        { type: 'tool_result', id: 'b', output: 'Exit code 128\nStacked PRs let you', isError: true },
        { type: 'turn_end', turn: 2 },
        { type: 'turn_start', turn: 3 },
        { type: 'tool_call', id: 'e', name: 'Edit', input: { file_path: 'a.ts', old_string: 'x', new_string: 'y\nz' } },
        { type: 'tool_result', id: 'e', output: 'ok', isError: false },
        { type: 'assistant_text', text: 'done' },
        { type: 'turn_end', turn: 3 },
      ),
    }),
  )
  const rows = [
    ...html.matchAll(/<details class="tool-step[^"]*"><summary class="[^"]*"(?: title="[^"]*")?>(.*?)<\/summary>/g),
  ].map((m) =>
    m[1]!
      .replace(/<!-- -->/g, '')
      .replace(/^<span class="hstack mono">(<span class="hstack err flex-none"[^>]*>)?/, ''),
  )
  // icons by a path of theirs: the fold's chevron (thinking), x (a failed step), pencil
  const icon = (r: string, d: string) => r.includes('<svg') && r.slice(0, r.indexOf('</svg>')).includes(`d="${d}`)
  expect([icon(rows[0]!, 'm9 18 6-6-6-6'), icon(rows[1]!, 'M18 6 6 18'), icon(rows[2]!, 'M21.174')]).toEqual([
    true,
    true,
    true,
  ])
  const text = rows.map((r) => r.replace(/(<span class="chev">)?<svg.*?<\/svg>(<\/span>)?/, ''))
  expect(text).toEqual([
    '<span class="xs flex-none">Thought</span><span class="xs trunc">I should check the rules first.</span>',
    '<span class="trunc">Check gh-stack</span><b class="trunc"></b></span><span class="meta flex-none err">✕ exit 128 · 1.0s</span>',
    '<span class="flex-none">Update</span><b class="trunc">a.ts</b></span><span class="meta flex-none" title="a.ts"><span class="add">+2</span> <span class="del">−1</span></span>',
  ])
  expect(html).toContain('<summary class="tool-line" title="1.0s">') // a step's duration, call to result
  expect(html).toContain('<div class="think-body">')
  // A closed step holds no body: its input, output or diff render once it opens (a hundred closed edits: none of them).
  expect(html).not.toContain('<pre class="log')
})

test('a turn an error ended says failed, not interrupted; a cut turn still says interrupted', () => {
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
  expect(failed).toContain('>failed<!-- --> · ')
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
  expect(cut).toContain('<div class="meta hstack flex-wrap">interrupted<!-- --> · ') // muted, not red: the user stopped it
})

// The human's decision (design chat-quiet, section 2): the icon says how it ended, the row has no done or failed word.
test('a step done with no output and one an interrupt cut read apart', () => {
  const grep = { type: 'tool_call', id: 'g', name: 'Grep', input: { pattern: 'x' } } as const
  const row = (...more: AgentEvent[]) =>
    renderToString(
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
        events: evs({ type: 'user', text: 'go' }, { type: 'turn_start', turn: 1 }, grep, ...more, {
          type: 'turn_end',
          turn: 1,
        }),
      }),
    ).match(/<details class="tool-step[^"]*"><summary[^>]*>(.*?)<\/summary>/)![1]!
  expect(row({ type: 'tool_result', id: 'g', output: '', isError: false })).not.toContain('interrupted')
  expect(row()).toContain('<span class="meta trunc">interrupted</span>')
})

test("a background task's end: the chat's background mark or x, a title of its own, no done or failed word; never a dot", () => {
  const html = (isError: boolean) =>
    renderToString(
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
        events: evs(
          { type: 'user', text: 'go' },
          { type: 'turn_start', turn: 1 },
          call('b'),
          res('b'),
          { type: 'turn_end', turn: 1 },
          { type: 'tool_result', id: 'b', output: 'bye', isError },
        ),
      }),
    )
  const row = (h: string) =>
    h
      .match(/<details class="tool-step"[^>]*><summary class="tool-line">(.*?)<\/summary>/)![1]!
      .replace(/^<span class="hstack mono">/, '')
  expect(row(html(false))).toMatch(/^<span class="glyph">◑<\/span><span class="flex-none">Background task<\/span>/) // MARK_LOOK.bg
  expect(row(html(true))).toMatch(
    /^<span class="hstack err flex-none"[^>]*><svg[^>]*><path d="M18 6 6 18".*<span class="flex-none">Background task<\/span>/,
  )
  for (const h of [html(false), html(true)]) expect(row(h)).not.toMatch(/>(done|failed)</)
  expect(html(false)).not.toContain('class="dot')
})

// The human's decision (design chat-quiet, section 2): a step row stays quiet. A turn for each step: no fold.
test('a step row: a refusal says so, an allow goes to its tooltip; its output on hover only; an agent row has no done word', () => {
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
      events: evs(
        { type: 'user', text: 'go' },
        { type: 'turn_start', turn: 1 },
        { type: 'approval_request', id: 'a', tool: 'Bash', input: { command: 'a' } },
        call('a'),
        { type: 'approval_resolved', id: 'a', decision: 'allow' },
        res('a'),
        { type: 'turn_end', turn: 1 },
        { type: 'turn_start', turn: 2 },
        { type: 'approval_request', id: 'n', tool: 'Bash', input: { command: 'n' } },
        { type: 'approval_resolved', id: 'n', decision: 'never' },
        { type: 'turn_end', turn: 2 },
        { type: 'turn_start', turn: 3 },
        call('ag', 'Agent'),
        res('ag'),
        { type: 'turn_end', turn: 3 },
      ),
    }),
  )
  const rows = [
    ...html.matchAll(
      /<details class="tool-step[^"]*"[^>]*><summary class="tool-line"(?: title="([^"]*)")?>(.*?)<\/summary>/g,
    ),
  ].map((m) => [
    m[1],
    m[2]!
      .replace(/<!-- -->/g, '')
      .replace(/^<span class="hstack( mono)?">/, '')
      .replace(/<svg.*?<\/svg>/, ''),
  ])
  expect(rows[0]).toEqual([expect.stringMatching(/^allowed · /), expect.not.stringContaining('allowed')])
  expect(rows[0]![1]).toContain('<span class="meta trunc out">ok</span>') // the first output line: on hover or focus
  expect(rows[1]![1]).toContain('<span class="err flex-none">never allowed this session</span>')
  expect(rows[2]![1]).toMatch(/^<b class="flex-none">Subagent<\/b>/)
  expect(rows[2]![1]).not.toMatch(/\bdone\b/)
  expect(rows[2]![1]).toContain('<span class="out"> · ok</span>') // a success's report: on hover or focus
})

test("an opened step reads its allow; a background task's failure is in err; a late result keeps its title", () => {
  const [t1] = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      { type: 'approval_request', id: 'a', tool: 'Bash', input: { command: 'a' } },
      call('a'),
      { type: 'approval_resolved', id: 'a', decision: 'always' },
      res('a'),
      { type: 'tool_result', id: 'gone', output: 'connection refused', isError: true },
      { type: 'tool_result', id: 'late', output: 'finished', isError: false },
    ),
  )
  const html = (i: Item) =>
    renderToString(
      createElement(
        Opens.Provider,
        { value: { isOpen: () => true, toggle: () => {} } },
        createElement(ItemView, { i, running: false }),
      ),
    ).replace(/<!-- -->/g, '')
  const [step, failed, late] = t1!.items
  expect(html(step!)).toContain('<div class="decided">always allowed</div>')
  expect(html(failed!)).toContain('<span class="meta trunc err">connection refused</span>')
  expect(html(late!)).toContain('<b class="flex-none">Background task</b>')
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
  expect(html).toMatch(/<\/details><button class="link omitted">⋯ patch \(6\.0 MB\) not shown — open<\/button>/)
  expect(html).toContain('⋯ text (5.1 MB) not shown — open')
  // none (a paired device: no terminal to page it in): only that it is not shown
  expect(renderToString(chat).replace(/<!-- -->/g, '')).toContain(
    '<span class="muted omitted">⋯ patch (6.0 MB) not shown</span>',
  )
  const opened: number[] = []
  const [b] = Omitted({ evs: [events[2]!], open: (seq) => opened.push(seq) }) as { props: { onClick: () => void } }[]
  b!.props.onClick()
  expect(opened).toEqual([3])
})

test('/clear: what came before the last cleared marker folds behind one line; a later clear folds again', () => {
  const html = (events: SessionEvent[]) =>
    renderToString(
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
    )
  const clear: AgentEvent[] = [
    { type: 'user', text: '/clear' },
    { type: 'turn_start', turn: 9 },
    { type: 'cleared' },
    { type: 'turn_end', turn: 9 },
  ]
  const before: AgentEvent[] = [
    { type: 'user', text: 'old ask' },
    { type: 'turn_start', turn: 1 },
    { type: 'assistant_text', text: 'old answer' },
    { type: 'turn_end', turn: 1 },
  ]
  const out = html(evs(...before, ...clear, { type: 'user', text: 'new ask' }))
  expect(out).toContain('6 earlier events — show')
  expect(out).toContain('Context cleared')
  expect(out).toContain('new ask')
  expect(out).not.toContain('old ask')
  const again = html(evs(...before, ...clear, { type: 'user', text: 'mid ask' }, ...clear))
  expect(again).toContain('11 earlier events — show')
  expect(again).not.toContain('mid ask')
  expect(html(evs(...before))).toContain('old ask') // no clear: nothing folds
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

test('a running command: its age and live lines, named by its row alone; ended, its duration and exit code', () => {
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
    // the row names the running command; the turn line does not repeat it: its spinner and the turn's clock
    expect(run).not.toContain('npm test…')
    expect(run).toContain('class="turn-spin"')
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
    expect(done).toContain('<span class="meta flex-none err">✕ exit 2 · 1.0s</span>')
    expect(done).toContain('<span class="meta flex-none">1.0s</span>')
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

test("review: only the chat's latest card shows, its latest round in full and the ones before as a line", () => {
  const round = (n: number, pass: boolean | null, state: 'open' | 'fixed' = 'open') => ({
    round: n,
    sha: `${n}234567890`,
    reviewer: asSessionId(`r${n}`),
    agent: 'codex' as const,
    pass,
    notes: '',
    since: n > 1 ? '1 commit(s), 1 file(s)' : null,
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
    card(round(1, null)),
    { type: 'turn_end', turn: 1 },
    card(round(1, false, 'fixed'), round(2, true)),
  )
  const ts = groupTurns(events)
  expect(
    ts
      .flatMap((x) => x.items)
      .filter((i) => i.k === 'review')
      .map((i) => i.seq),
  ).toEqual([5])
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
  expect(html).toContain('1 commit(s), 1 file(s) since r1')
  expect(html).toContain('r1 · 1234567 · REJECT · 1 finding')
})

test('read steps: empty output hides the line count; skills and instructions show their own titles', () => {
  setLang('en')
  const render = (c: Extract<AgentEvent, { type: 'tool_call' }>, output = '') => {
    const [t1] = groupTurns(
      evs(
        { type: 'turn_start', turn: 1 },
        c,
        { type: 'tool_result', id: c.id, output, isError: false },
        { type: 'turn_end', turn: 1 },
      ),
    )
    return renderToString(createElement(ItemView, { i: t1!.items[0]!, running: false })).replace(/<!-- -->/g, '')
  }
  const emptyRead = render({
    type: 'tool_call',
    id: 'r1',
    name: 'read_file',
    input: { Path: '/repo/a.ts' },
    locations: [{ path: '/repo/a.ts' }],
  })
  expect(emptyRead).toContain('<span class="flex-none">Read</span>')
  expect(emptyRead).not.toContain('Read 0 lines')
  expect(emptyRead).not.toContain('class="meta') // no line count, no output line

  const fullRead = render(
    {
      type: 'tool_call',
      id: 'r2',
      name: 'Read',
      input: { file_path: '/repo/a.ts' },
      locations: [{ path: '/repo/a.ts' }],
    },
    '     1→one\n     2→two\n',
  )
  expect(fullRead).toContain('<span class="meta trunc">Read 2 lines</span>')

  const skill = render({
    type: 'tool_call',
    id: 's1',
    name: 'read_file',
    input: { Path: '/Users/vk/.agents/skills/caveman-help/SKILL.md' },
    locations: [{ path: '/Users/vk/.agents/skills/caveman-help/SKILL.md' }],
  })
  expect(skill).toContain('<span class="trunc">caveman-help</span>')
  expect(skill).not.toContain('Read 0 lines')

  const claudeSkillRead = render(
    {
      type: 'tool_call',
      id: 's2',
      name: 'Read',
      input: { file_path: '/Users/vk/.agents/skills/caveman-help/SKILL.md' },
      locations: [{ path: '/Users/vk/.agents/skills/caveman-help/SKILL.md' }],
    },
    '     1→---\n     2→name: caveman-help\n',
  )
  expect(claudeSkillRead).toContain('<span class="trunc">caveman-help</span>')
  expect(claudeSkillRead).toContain('<span class="meta trunc">Read 2 lines</span>')
  expect(claudeSkillRead).not.toContain('1→---')

  const inst = render({
    type: 'tool_call',
    id: 'i1',
    name: 'read_file',
    input: { Path: '/repo/.agents/rules/frontends.md' },
    locations: [{ path: '/repo/.agents/rules/frontends.md' }],
  })
  expect(inst).toContain('<span class="flex-none">Instruction</span>')
  expect(inst).toContain('frontends.md')
  expect(inst).not.toContain('Read 0 lines')
})

test('PendingBubble shows determinate upload progress and indeterminate sending state; Chat hides it once user arrives', () => {
  setLang('en')
  const uploading = renderToString(
    createElement(PendingBubble, {
      p: {
        text: 'check screenshot',
        atts: [
          { name: 'a.png', mime: 'image/png', bytes: 2048, data: 'AAAA', n: 1, url: 'data:image/png;base64,AAAA' },
        ],
        baseSeq: 2,
        progress: { done: 50, total: 100 },
      },
    }),
  ).replace(/<!-- -->/g, '')
  expect(uploading).toContain('user-wrap msg-in')
  expect(uploading).toContain('Uploading…')
  expect(uploading).toContain('50%')
  expect(uploading).toContain('width:50%')
  expect(uploading).not.toContain('send-prog indet')

  const sending = renderToString(
    createElement(PendingBubble, {
      p: { text: 'hello agy', atts: [], baseSeq: 2, progress: null },
    }),
  ).replace(/<!-- -->/g, '')
  expect(sending).toContain('send-prog indet')
  expect(sending).toContain('Sending…')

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
  expect(before).toContain('user-wrap msg-in')
  expect(before).toContain('hello agy')
  // Foreign user event (another client or board relay) never hides our pending bubble
  const foreign = renderToString(
    createElement(Chat, {
      ...baseProps,
      events: evs({ type: 'user', text: 'earlier' }, { type: 'user', text: 'from another client' }),
    }),
  ).replace(/<!-- -->/g, '')
  expect(foreign).toContain('user-wrap msg-in')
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
  expect(stillUploading).toContain('user-wrap msg-in')
  expect(stillUploading).toContain('50%')
  const after = renderToString(
    createElement(Chat, {
      ...baseProps,
      events: evs({ type: 'user', text: 'earlier' }, { type: 'user', text: 'hello agy' }),
    }),
  ).replace(/<!-- -->/g, '')
  expect(after).not.toContain('user-msg sending')
  expect(after.match(/hello agy/g)?.length).toBe(1)
})
