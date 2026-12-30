import { expect, test } from 'bun:test'

import { MouseButton, type ScrollBoxRenderable, SyntaxStyle } from '@opentui/core'
import { useRenderer } from '@opentui/react'
import { testRender } from '@opentui/react/test-utils'
import { act, Fragment, useMemo, useState } from 'react'

import { recordedEdits } from '../adapters/recorded-edits.ts'
import { duration, openKey, rowKey, type OpenKey } from '../client/chat/transcript.ts'
import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { capDiff } from '../lib/diff.ts'
import { type AdapterEvent, type AgentEvent, type Project, type SessionEvent, type Workspace } from '../protocol.ts'
import { asProjectId, asSessionId, asWorkspaceId } from '../protocol/ids.ts'
import { useKeepTop } from './hooks/use-scroll.ts'
import { reveal, toggleRow, wsRows } from './panel/ws.tsx'
import { Entry, type Shown, StepsLive, TurnFoot, turnsOf } from './transcript/transcript.tsx'
import { C } from './views.tsx'

// The entries the transcript shows, its footers aside (screen/chat.tsx renders them per turn).
// These tests pin the rows of steps: a fold's steps as they show open (its own test below pins the fold).
const unfold = (xs: Shown[]) => xs.flatMap((i) => (i.k === 'group' ? i.items : [i]))

async function pendingFrame(tool: string, input: unknown, hidden?: number) {
  const { f, s } = await frame([{ type: 'approval_request', id: '1', tool, input, hidden }], false, 60, undefined, true)
  s.renderer.destroy()
  return f
}

test("a pending approval shows what it would do in full: every command line, an edit's diff, codex's diff and root, a rename's two paths, a network ask's URL", async () => {
  const bash = await pendingFrame('Bash', { command: 'npm test\nrm -rf ~/x', cwd: '/w' })
  expect(bash).toContain('npm test')
  expect(bash).toContain('rm -rf ~/x')
  expect(bash).toContain('/w')
  const edit = await pendingFrame('Edit', { file_path: 'a.ts', old_string: 'let a = 1', new_string: 'let a = 2' })
  expect(edit).toMatch(/- let a = 1/)
  expect(edit).toMatch(/\+ let a = 2/)
  const codex = await pendingFrame('Edit', {
    itemId: 'i',
    diff: '--- a/b.ts\n+++ b/b.ts\n@@ -1 +1 @@\n-old\n+new',
    grantRoot: '/srv',
  })
  expect(codex).toContain('b.ts')
  expect(codex).toMatch(/\+ new/)
  expect(codex).toContain('/srv')
  const changes = await pendingFrame('Edit', {
    changes: [
      { path: 'x.ts', kind: 'update', diff: '@@ -1 +1 @@\n-a\n+b' },
      { path: 'y.ts', kind: 'update', diff: '@@ -3 +3 @@\n-c\n+d' },
    ],
    grantRoot: '/repo',
    reason: 'tidy',
  })
  for (const x of ['x.ts', '+ b', 'y.ts', '+ d', '/repo', 'tidy']) expect(changes).toContain(x)
  const addDel = await pendingFrame('Edit', {
    changes: [
      { path: 'new.ts', kind: 'add', diff: 'one\ntwo\n' },
      { path: 'old.ts', kind: { type: 'delete' }, diff: 'gone\n' },
    ],
  })
  expect(addDel).toContain('new.ts with 2 additions')
  expect(addDel).toMatch(/1 \+ one/)
  expect(addDel).toMatch(/2 \+ two/)
  expect(addDel).toMatch(/1 - gone/)
  expect(addDel).not.toContain('+0 −0')
  const mv = await pendingFrame('Edit', {
    changes: [{ path: 'a.ts', kind: { type: 'update', move_path: 'b.ts' }, diff: '@@ -1 +1 @@\n-x\n+y' }],
  })
  expect(mv).toContain('a.ts → b.ts')
  const net = await pendingFrame('Bash', { command: 'curl x', network: { host: 'example.com', protocol: 'https' } })
  expect(net).toContain('Network access to https://example.com')
})

async function frame(
  es: AgentEvent[],
  open = false,
  width = 70,
  toggle?: (key: OpenKey) => void,
  pending = false,
  turn?: boolean,
  live?: string,
  bg?: boolean,
) {
  const turns = turnsOf(
    // an event's own ts (a test's long step) wins
    es.map(
      (e, i): SessionEvent => ({ session: asSessionId('x'), seq: i + 1, ts: (i + 1) * 1000, ...e }) as SessionEvent,
    ),
  )
  const E = () => {
    const r = useRenderer()
    const st = useMemo(() => SyntaxStyle.fromStyles({ default: { fg: C.text } }, r.nativeScene), [r])
    return (
      <box flexDirection="column">
        {turns.map(({ turn: x, shown, prev }) => (
          <Fragment key={x.seq}>
            {unfold(shown).map((i) => (
              <Entry
                key={openKey(i)}
                i={i}
                pending={pending}
                open={open}
                syntax={st}
                width={width}
                toggle={toggle}
                turn={turn}
                live={live}
                bg={bg}
              />
            ))}
            {x.end && (
              <TurnFoot
                e={x.end}
                ms={duration(x)}
                prev={prev}
              />
            )}
          </Fragment>
        ))}
      </box>
    )
  }
  const s = await testRender(<E />, { width, height: 30 })
  await act(async () => {
    await s.renderOnce()
  })
  const f = s
    .captureCharFrame()
    .split('\n')
    .map((l) => l.trimEnd())
    .filter(Boolean)
    .join('\n')
  return { f, s }
}

// An interrupted turn ends without its calls' results: they stop ticking, show no output tail and run no more.
test('a call without its result runs only in the live turn', async () => {
  const es: AgentEvent[] = [
    { type: 'tool_call', id: 'b', name: 'Bash', input: { command: 'make' } },
    { type: 'tool_call', id: 'a', name: 'Agent', input: { description: 'look' } },
  ]
  const on = (await frame(es, false, 70, undefined, false, true, 'building')).f
  expect(on).toMatch(/make\s+\S \d/)
  expect(on).toContain('building')
  expect(on).toContain(t('ev.running'))
  const cut = (await frame(es, false, 70, undefined, false, false, 'building')).f
  expect(cut).not.toMatch(/make\s+\S \d/)
  expect(cut).not.toContain('building')
  expect(cut).not.toContain(t('ev.running'))
  expect(cut).toContain(t('chat.interrupted'))
  // a running background task carries them on past their turn (a codex terminal, a codex sub-agent's spawn)
  const bg = (await frame(es, false, 70, undefined, false, false, 'building', true)).f
  expect(bg).toMatch(/make\s+\S \d/)
  expect(bg).toContain('building')
  expect(bg).toContain(t('ev.running'))
  expect(bg).not.toContain(t('chat.interrupted'))
})

test("every agent's recorded edit: its row names the file at its line with the counts; open, each file's diff under its header", async () => {
  const all = await recordedEdits()
  const one = (es: AdapterEvent[], path: string): AgentEvent[] => {
    const c = es.find((e) => e.type === 'tool_call' && e.kind === 'edit' && e.locations?.[0]?.path === path) as Extract<
      AgentEvent,
      { type: 'tool_call' }
    >
    return [c, es.find((e) => e.type === 'tool_result' && e.id === c.id) as AgentEvent]
  }
  for (const agent of ['claude', 'opencode', 'antigravity'] as const) {
    const es = one(all[agent], '/tmp/proj/a.txt')
    const closed = await frame(es, false, 70)
    closed.s.renderer.destroy()
    expect(closed.f, agent).toMatch(/^✎ Update {2}\/tmp\/proj\/a\.txt:3 +\+1 −1$/)
    const open = await frame(es, true, 90)
    open.s.renderer.destroy()
    expect(open.f, agent).toMatch(
      /Updated \/tmp\/proj\/a\.txt:3 with 1 addition and 1 removal\n.*1 {3}one\n.*2 {3}two\n.*3 - three\n.*3 \+ THREE/,
    )
  }
  const open = await frame(one(all.codex, '/tmp/proj/a.txt'), true, 90)
  open.s.renderer.destroy()
  expect(open.f.match(/(Updated|Wrote \d+ lines? to) \S+/g)).toEqual([
    'Updated /tmp/proj/a.txt:3',
    'Wrote 2 lines to /tmp/proj/b.txt:1',
    'Updated /tmp/proj/c.txt:1',
  ])
})

test('a diff cut short across files: the whole change says so, and the cut file too', async () => {
  const es: AgentEvent[] = [
    { type: 'tool_call', id: 'c', name: 'Edit', input: {}, kind: 'edit', locations: [{ path: 'a' }, { path: 'b' }] },
    {
      type: 'tool_result',
      id: 'c',
      output: '',
      isError: false,
      ...capDiff([
        { path: 'a', hunks: [{ oldStart: 1, newStart: 1, lines: ['-x', '+y'] }] },
        { path: 'b', hunks: [{ oldStart: 1, newStart: 1, lines: Array(500).fill('+z') }] },
      ]),
    },
  ]
  const open = await frame(es, true, 90)
  open.s.renderer.destroy()
  expect(open.f).toMatch(/Updated a, b .*diff cut short\n/)
  expect(open.f).toMatch(/\bb\n.*… diff cut short/)
})

test("steps: a click opens the row under it, other buttons none; an open step has its output, its diff and the failure's mark", async () => {
  const es: AgentEvent[] = [
    { type: 'turn_start', turn: 1 },
    { type: 'thinking', text: 'I should check the rules.\nThen more.' },
    { type: 'tool_call', id: 'b', name: 'Bash', input: { command: 'gh stack --help', description: 'Check gh-stack' } },
    { type: 'tool_result', id: 'b', output: 'Exit code 128\nStacked PRs', isError: true },
    { type: 'tool_call', id: 'e', name: 'Edit', input: { file_path: 'a.ts', old_string: 'x', new_string: 'y\nz' } },
    { type: 'tool_result', id: 'e', output: 'ok', isError: false },
    { type: 'turn_end', turn: 1 },
  ]
  const clicked: OpenKey[] = []
  const { s } = await frame(es, false, 70, (seq) => clicked.push(seq))
  const y = s
    .captureCharFrame()
    .split('\n')
    .findIndex((l) => l.startsWith('✕ Check'))
  await act(async () => {
    await s.mockMouse.click(30, y)
    await s.renderOnce()
  })
  const y2 = s
      .captureCharFrame()
      .split('\n')
      .findIndex((l) => l.startsWith('✎ Update')),
    y0 = s
      .captureCharFrame()
      .split('\n')
      .findIndex((l) => l.startsWith('✻'))
  await act(async () => {
    await s.mockMouse.click(30, y2, MouseButton.RIGHT)
    await s.mockMouse.click(5, y0, MouseButton.MIDDLE)
    await s.renderOnce()
  })
  s.renderer.destroy()
  expect(clicked).toEqual([rowKey(3)]) // the Bash call's row opens it alone; other buttons open nothing
  const open = await frame(es, true)
  open.s.renderer.destroy()
  expect(open.f).toContain('Then more.')
  expect(open.f).toContain('✕ Check gh-stack(gh stack --help)') // its closed title and the failure's mark survive opening
  expect(open.f).toContain('Stacked PRs')
  expect(open.f).toMatch(/- x\n.*\+ y\n.*\+ z/)
})

// The human's decision (design chat-quiet, section 2): a refusal shows, an allow does not; a failure's reason stays
// before its command's end; a message sent during a turn says so.
test('a step row: a refusal on its call, no allow; a failed command keeps its reason and its end', async () => {
  const { f, s } = await frame([
    { type: 'approval_request', id: 'n', tool: 'Bash', input: { command: 'rm' } },
    { type: 'approval_resolved', id: 'n', decision: 'never' },
    { type: 'turn_start', turn: 1 },
    { type: 'tool_call', id: 'b', name: 'Bash', input: { command: 'test', description: 'Run tests' } },
    { type: 'tool_result', id: 'b', output: '3 tests failed', isError: true },
    { type: 'user', text: 'stop' },
  ])
  s.renderer.destroy()
  const rows = f.split('\n')
  expect(rows).toContain(`  ⎿  ${t('decision.never')}`)
  expect(rows).toContainEqual(expect.stringMatching(/^✕ Run tests +3 tests failed · ✕ 1\.0s$/))
})

test('a closed agent shows its report only when it failed', async () => {
  const { f, s } = await frame([
    { type: 'tool_call', id: 'ok', name: 'Agent', input: { description: 'look' } },
    { type: 'tool_result', id: 'ok', output: 'all fine', isError: false },
    { type: 'tool_call', id: 'no', name: 'Agent', input: { description: 'try' } },
    { type: 'tool_result', id: 'no', output: 'it broke', isError: true },
  ])
  s.renderer.destroy()
  expect(f).not.toContain('all fine')
  expect(f).toContain('it broke')
})

test('workspaces panel: main first, enter folds a project, one folded archive row per host; a row picked elsewhere unfolds what hides it', async () => {
  const proj = (id: string): Project => ({
    id: asProjectId(id),
    path: `/x/${id}`,
    name: id,
    git: true,
    createdAt: 0,
    trustMode: 'ask',
    trustColor: 'green',
    origin: null,
    approvedOrigin: null,
    layout: 'workspaces',
  })
  const ws = (id: string, p: Project, o: Partial<Workspace> = {}): Workspace => ({
    id: asWorkspaceId(id),
    projectId: p.id,
    name: id,
    repoPath: p.path,
    dir: `${p.path}/${id}`,
    mode: 'worktree',
    branch: id,
    baseBranch: null,
    ...o,
  })
  const [a, b] = [proj('web'), proj('lib')]
  const was = state.hosts
  state.hosts = [
    {
      name: 'local',
      connected: true,
      projects: [a, b],
      workspaces: [
        ws('feat', a),
        ws('main', a, { mode: 'folder' }),
        ws('gone', a, { archivedAt: 1 }),
        ws('old', b, { archivedAt: 1 }),
      ],
      sessions: [],
    },
  ]
  // each row's own name: a project's or a workspace's, in the order on screen
  const names = async () => {
    const s = await testRender(
      <box flexDirection="column">
        {wsRows('').map((r, i) => (
          <box key={i}>{r.node(false, false)}</box>
        ))}
      </box>,
      { width: 40, height: 8 },
    )
    await act(async () => {
      await s.renderOnce()
    })
    const f = s
      .captureCharFrame()
      .split('\n')
      .flatMap((l) => /\b(web|lib|main|feat|gone|old)\b/.exec(l)?.[0] ?? [])
    s.renderer.destroy()
    return f
  }
  try {
    expect(await names()).toEqual(['web', 'main', 'feat', 'lib'])
    toggleRow('p:local/web')
    toggleRow('a:local/')
    expect(await names()).toEqual(['web', 'lib', 'gone', 'old'])
    expect(toggleRow('p:local/lib')).toBe(false) // no rows: nothing to fold
    toggleRow('a:local/')
    reveal('w:local/feat') // picked elsewhere (search, a ticket): its folded project opens
    reveal('w:local/old') // an archived one: the archive opens
    expect(await names()).toEqual(['web', 'main', 'feat', 'lib', 'gone', 'old'])
  } finally {
    toggleRow('a:local/')
    state.hosts = was
  }
})

// DD-178: three or more posts and wakes in a row with one chat fold into one line across turns, the texts to the
// human outside; open, the posts as they show alone; two stay as they are.
const wake = (post: string, body: string): AgentEvent => ({
  type: 'user',
  text: `Post on the project feed by chat "Other" … ${body}`,
  origin: { kind: 'board', post, author: { kind: 'chat', id: asSessionId('o'), title: 'Other' }, why: 'reply', body },
})
const THREAD: AgentEvent[] = [
  wake('p1', 'Does your plan touch hub.ts?'),
  { type: 'turn_start', turn: 1 },
  {
    type: 'tool_call',
    id: 'a',
    name: 'mcp__duckdock__feed_post',
    input: { text: 'Ours do not overlap', parent: 'p1' },
  },
  { type: 'tool_result', id: 'a', output: 'Posted x.', isError: false },
  { type: 'assistant_text', text: 'I replied to the other chat.' },
  { type: 'turn_end', turn: 1 },
  wake('p2', 'Accepted, stage 1 started'),
  { type: 'turn_start', turn: 2 },
  { type: 'assistant_text', text: 'Stage 1 has started.' },
  { type: 'turn_end', turn: 2 },
]

test("a thread and its first message's text as the agent got it open apart, as the chat screen keys them", async () => {
  const [x] = turnsOf(
    THREAD.map((e, i): SessionEvent => ({ ...e, session: asSessionId('x'), seq: i + 1, ts: (i + 1) * 1000 })),
  )
    .flatMap((t) => t.shown)
    .filter((i) => i.k === 'thread')
  if (!x) throw new Error('no thread')
  const E = () => {
    const r = useRenderer()
    const st = useMemo(() => SyntaxStyle.fromStyles({ default: { fg: C.text } }, r.nativeScene), [r])
    const [seqs, set] = useState(new Map<OpenKey, boolean>())
    return (
      <Entry
        i={x}
        pending={false}
        open={!!seqs.get(openKey(x))}
        syntax={st}
        width={110}
        toggle={(k, shown) => set((m) => new Map(m).set(k, !(shown ?? m.get(k) ?? false)))}
        opens={seqs}
      />
    )
  }
  const s = await testRender(<E />, { width: 110, height: 30 })
  const lines = async () => {
    await act(async () => void (await s.renderOnce()))
    return s.captureCharFrame().split('\n')
  }
  const click = async (text: string) => {
    const y = (await lines()).findIndex((l) => l.includes(text))
    await act(async () => void (await s.mockMouse.click(4, y)))
  }
  await click('thread with')
  let f = (await lines()).join('\n')
  expect(f).toContain('Ours do not overlap')
  expect(f).toContain('▸ as the agent got it')
  expect(f).not.toContain('Post on the project feed by chat')
  await click('▸ as the agent got it')
  f = (await lines()).join('\n')
  s.renderer.destroy()
  expect(f).toContain('▾ # feed · thread with Other')
  expect(f).toContain('Post on the project feed by chat')
})

test('a closed group shows the latest message and tool while its turn runs, its head alone after; a click opens and closes it', async () => {
  const steps: AgentEvent[] = [
    { type: 'turn_start', turn: 1 },
    { type: 'thinking', text: 'look first' },
    { type: 'tool_call', id: 'b', name: 'Bash', input: { command: 'make' } },
    { type: 'tool_result', id: 'b', output: 'Exit code 2', isError: true },
    { type: 'assistant_text', text: 'Checking the fix\nSecond line' },
    { type: 'tool_call', id: 'e', name: 'Edit', input: { file_path: 'a.ts', old_string: 'x', new_string: 'y\nz' } },
  ]
  const mount = async (es: AgentEvent[]) => {
    const [g] = turnsOf(
      es.map((e, i): SessionEvent => ({ ...e, session: asSessionId('x'), seq: i + 1, ts: (i + 1) * 1000 })),
    ).flatMap((x) => x.shown)
    if (g?.k !== 'group') throw new Error('no fold')
    const E = () => {
      const r = useRenderer()
      const st = useMemo(() => SyntaxStyle.fromStyles({ default: { fg: C.text } }, r.nativeScene), [r])
      const [seqs, set] = useState(new Map<OpenKey, boolean>())
      return (
        <Entry
          i={g}
          pending={false}
          open={seqs.get(openKey(g)) ?? false}
          syntax={st}
          width={60}
          turn={!es.some((e) => e.type === 'turn_end')}
          toggle={(k, shown) => set((m) => new Map(m).set(k, !shown))}
          opens={seqs}
        />
      )
    }
    const s = await testRender(<E />, { width: 60, height: 12 })
    const lines = async () => {
      await act(async () => {
        await s.renderOnce()
      })
      return s
        .captureCharFrame()
        .split('\n')
        .map((l) => l.trimEnd())
    }
    const click = async () => {
      const y = (await lines()).findIndex((l) => l.includes('1 edit'))
      await act(async () => {
        await s.mockMouse.click(2, y)
      })
    }
    return { s, lines, click }
  }
  const ended: AgentEvent[] = [
    ...steps,
    { type: 'tool_result', id: 'e', output: 'ok', isError: false },
    { type: 'turn_end', turn: 1 },
  ]
  for (const es of [steps, ended]) {
    const g = await mount(es)
    const closed = async () => {
      const f = (await g.lines()).join('\n')
      expect(f.includes('Checking the fix')).toBe(es === steps)
      expect(f.includes('a.ts')).toBe(es === steps)
      expect(f).not.toContain('make')
    }
    await closed()
    await g.click()
    expect((await g.lines()).join('\n')).toContain('make')
    await g.click()
    await closed()
    g.s.renderer.destroy()
  }
})

test("an open fold's steps get what the screen knows of each call by its id: output tails, a background task, a part not shown", async () => {
  const [g] = turnsOf(
    (
      [
        { type: 'turn_start', turn: 1 },
        { type: 'tool_call', id: 'a', name: 'Bash', input: { command: 'make a' } },
        { type: 'tool_call', id: 'b', name: 'Bash', input: { command: 'make b' } },
        { type: 'tool_call', id: 'ag', name: 'Agent', input: { description: 'look' } },
        { type: 'tool_call', id: 'e', name: 'Edit', input: { file_path: 'a.ts' } },
        { type: 'tool_result', id: 'e', output: 'ok', isError: false, omitted: 'patch (6.0 MB)' },
        { type: 'turn_end', turn: 1 },
      ] as AgentEvent[]
    ).map((e, i): SessionEvent => ({ ...e, session: asSessionId('x'), seq: i + 1, ts: (i + 1) * 1000 })),
  ).flatMap((x) => x.shown)
  if (g?.k !== 'group') throw new Error('no fold')
  const dumped: number[] = []
  const E = () => {
    const r = useRenderer()
    const st = useMemo(() => SyntaxStyle.fromStyles({ default: { fg: C.text } }, r.nativeScene), [r])
    return (
      <StepsLive.Provider
        value={{
          live: (id) => ({ a: 'out of a', b: 'out of b' })[id],
          bg: (id) => ['a', 'b', 'ag'].includes(id), // background tasks carry them past the turn
          sub: () => undefined,
          dump: (seq) => dumped.push(seq),
        }}
      >
        <Entry
          i={g}
          pending={false}
          open
          opens={new Map()} // its steps closed: one row each
          syntax={st}
          width={70}
        />
      </StepsLive.Provider>
    )
  }
  const s = await testRender(<E />, { width: 70, height: 30 })
  await act(async () => {
    await s.renderOnce()
  })
  const lines = s.captureCharFrame().split('\n')
  const f = lines.join('\n')
  expect(f).toContain('out of a')
  expect(f).toContain('out of b')
  expect(f).toContain(t('ev.running'))
  expect(f).not.toContain(t('chat.interrupted'))
  const y = lines.findIndex((l) => l.includes('⋯ patch (6.0 MB) not shown — open'))
  expect(y).toBeGreaterThan(0)
  await act(async () => {
    await s.mockMouse.click(20, y)
    await s.renderOnce()
  })
  s.renderer.destroy()
  expect(dumped).toEqual([6])
})

test('scrolled up, a fold above the view that closes as its turn ends keeps the top line in place; a scroll or another chat meanwhile wins', async () => {
  let fold: (on: boolean) => void = () => {},
    switchTo: (c: string) => void = () => {}
  const ref: { current: ScrollBoxRenderable | null } = { current: null }
  const App = () => {
    const [live, setLive] = useState(true),
      [chat, setChat] = useState('x')
    fold = setLive
    switchTo = setChat
    useKeepTop(ref, chat, live ? '-3' : '') // the live folds' keys
    return (
      <scrollbox
        ref={(b: ScrollBoxRenderable | null) => void (ref.current = b)}
        height={8}
      >
        <box
          id="ev-1"
          flexShrink={0}
          flexDirection="column"
        >
          {Array.from({ length: live ? 12 : 1 }, (_, i) => (
            <text key={i}>{`fold-${i}`}</text>
          ))}
        </box>
        {Array.from({ length: 30 }, (_, i) => (
          <box
            key={i}
            id={`ev-${i + 2}`}
            flexShrink={0}
          >
            <text>{`paragraph-${i}`}</text>
          </box>
        ))}
      </scrollbox>
    )
  }
  const s = await testRender(<App />, { width: 30, height: 10 })
  const top = async () => {
    await act(async () => {
      await s.renderOnce()
      await Bun.sleep(60)
      await s.renderOnce()
    })
    return s.captureCharFrame().split('\n')[0]!.split(/\s+/)[0]! // the scrollbar apart
  }
  await top()
  ref.current!.scrollTop = 16
  expect(await top()).toBe('paragraph-4')
  await act(async () => fold(false))
  expect(await top()).toBe('paragraph-4')
  // the human scrolls before the new layout: the scroll stays
  await act(async () => fold(true))
  ref.current!.scrollTop = 0
  expect(await top()).toBe('fold-0')
  // another chat before the new layout: its place is not this one's
  ref.current!.scrollTop = 16
  expect(await top()).toBe('paragraph-4')
  await act(async () => fold(false))
  await act(async () => switchTo('y'))
  expect(await top()).toBe('paragraph-15')
  s.renderer.destroy()
})

test("an open Agent in a fold shows its sub-agent's latest words as they come", async () => {
  const [g] = turnsOf(
    (
      [
        { type: 'turn_start', turn: 1 },
        { type: 'tool_call', id: 'b', name: 'Bash', input: { command: 'make' } },
        { type: 'tool_result', id: 'b', output: 'ok', isError: false },
        { type: 'tool_call', id: 'ag', name: 'Agent', input: { description: 'look' } },
      ] as AgentEvent[]
    ).map((e, i): SessionEvent => ({ ...e, session: asSessionId('x'), seq: i + 1, ts: (i + 1) * 1000 })),
  ).flatMap((x) => x.shown)
  if (g?.k !== 'group') throw new Error('no fold')
  let say: (s: string) => void = () => {}
  const E = () => {
    const r = useRenderer()
    const st = useMemo(() => SyntaxStyle.fromStyles({ default: { fg: C.text } }, r.nativeScene), [r])
    const [text, setText] = useState('first live words')
    say = setText
    return (
      <StepsLive.Provider
        value={{
          live: () => undefined,
          bg: () => false,
          sub: (i) =>
            i.k === 'tool' && i.id === 'ag' ? [{ parent: 'ag', kind: 'text', text, end: 0, line: text }] : undefined,
          dump: () => {},
        }}
      >
        <Entry
          i={g}
          pending={false}
          open
          opens={new Map([[rowKey(4), true]])} // the Agent's row opened
          syntax={st}
          width={70}
          turn
        />
      </StepsLive.Provider>
    )
  }
  const s = await testRender(<E />, { width: 70, height: 20 })
  const f = async () => {
    await act(async () => {
      await s.renderOnce()
    })
    return s.captureCharFrame()
  }
  expect(await f()).toContain('first live words')
  await act(async () => say('second live words'))
  const after = await f()
  s.renderer.destroy()
  expect(after).toContain('second live words')
  expect(after).not.toContain('first live words')
})
