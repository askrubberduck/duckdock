import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { MouseButton, type ScrollBoxRenderable, SyntaxStyle, rgbToHex } from '@opentui/core'
import { useRenderer } from '@opentui/react'
import { testRender } from '@opentui/react/test-utils'
import { act, Fragment, useMemo, useState } from 'react'

import { recordedEdits } from '../adapters/recorded-edits.ts'
import { useCleared } from '../client/cleared.ts'
import { fmtTime, TRUST_LOOK } from '../client/look.ts'
import { readTips } from '../client/prefs.ts'
import { report, state } from '../client/store.ts'
import { cardAt, duration, omittedIn, openKey, rowKey, type OpenKey } from '../client/transcript.ts'
import { capDiff } from '../diff.ts'
import { setLang, t, tn } from '../i18n/index.ts'
import { asProjectId, asSessionId, asWorkspaceId } from '../ids.ts'
import {
  CODEX_PLAN,
  VERSION,
  type AdapterEvent,
  type AgentEvent,
  type Project,
  type Session,
  type SessionEvent,
  type Workspace,
} from '../protocol.ts'
import { until } from '../test-hostd.ts'
import { useKeepTop } from './hooks/use-scroll.ts'
import { reveal, toggleRow, wsRows } from './panel.tsx'
import { Entry, Omitted, RemoteLine, type Shown, StepsLive, TurnFoot, turnsOf, useLinkClick } from './transcript.tsx'
import { C, Click } from './views.tsx'
import { Working } from './working.tsx'

import tokensCss from '../app/ui/tokens.css' with { type: 'text' }

// The entries the transcript shows, its footers aside (screen/chat.tsx renders them per turn).
// These tests pin the rows of steps: a fold's steps as they show open (its own test below pins the fold).
const unfold = (xs: Shown[]) => xs.flatMap((i) => (i.k === 'group' ? i.items : [i]))
const shown = (es: SessionEvent[]) => unfold(turnsOf(es).flatMap((x) => x.shown))

test("the palette is the app's dark tokens: every color a #rrggbb hex, text the dark --fg", () => {
  for (const [k, v] of Object.entries(C)) expect([k, v]).toEqual([k, expect.stringMatching(/^#[0-9a-f]{6}$/i)])
  const fg = tokensCss.split(':root[data-theme="dark"]')[1]?.match(/--fg:\s*(#[0-9a-f]{6})/i)?.[1]
  expect(C.text).toBe(fg!)
})

test('transcript: results under their own call, subagent steps under their Agent call, a background end apart', () => {
  const es = (
    [
      { type: 'tool_call', id: 'a', name: 'Grep', input: {} },
      { type: 'tool_call', id: 'b', name: 'Read', input: {} },
      { type: 'tool_result', id: 'b', output: 'B', isError: false },
      { type: 'tool_call', id: 'ag', name: 'Agent', input: {} },
      { type: 'tool_call', id: 's', name: 'Glob', input: {}, parent: 'ag' },
      { type: 'tool_result', id: 'a', output: 'A', isError: true },
      { type: 'tool_result', id: 's', output: 'S', isError: false, parent: 'ag' },
      { type: 'tool_result', id: 'ag', output: 'launched', isError: false },
      { type: 'tool_result', id: 'ag', output: 'finished', isError: false }, // a background agent's end: an entry of its own
      { type: 'tool_result', id: 'gone', output: '?', isError: false },
    ] as AgentEvent[]
  ).map((e, i): SessionEvent => ({ ...e, session: asSessionId('x'), seq: i + 1, ts: 0 }))
  const top = shown(es)
  const row = (i: (typeof top)[number]) =>
    i.k === 'tool' ? [i.seq, i.result?.output] : i.k === 'done' ? [i.seq, i.call?.seq] : [i.seq]
  expect(top.map(row)).toEqual([
    [1, 'A'],
    [2, 'B'],
    [4, 'launched'],
    [9, 4],
    [10, undefined],
  ])
  expect(top[2]!.k === 'tool' && top[2]!.sub?.map(row)).toEqual([[5, 'S']])
})

// The TUI renders the app's model (client/transcript.ts): the human chose its rules where the two differed.
test('the transcript follows the shared model: an approval on its call, a plan once, a late result apart, orphans dropped', async () => {
  const { f, s } = await frame([
    { type: 'approval_request', id: 'b', tool: 'Bash', input: { command: 'ls' } },
    { type: 'tool_call', id: 'b', name: 'Bash', input: { command: 'ls' } },
    { type: 'approval_resolved', id: 'b', decision: 'allow' },
    { type: 'tool_result', id: 'b', output: 'files', isError: false },
    { type: 'tool_call', id: 'p', name: 'ExitPlanMode', input: { plan: '1. do it' } },
    { type: 'approval_request', id: 'p', tool: 'ExitPlanMode', input: { plan: '1. do it' } },
    { type: 'approval_resolved', id: 'p', decision: 'allow' },
    { type: 'tool_call', id: 'w', name: 'Bash', input: { command: 'make', run_in_background: true } },
    { type: 'tool_result', id: 'w', output: 'started', isError: false },
    { type: 'tool_result', id: 'w', output: 'built', isError: false },
    { type: 'answered', id: 'q0', answers: null },
    { type: 'message_resolved', id: 'm0', delivered: false },
    { type: 'approval_resolved', id: 'a0', decision: 'deny' },
  ])
  s.renderer.destroy()
  const rows = f.split('\n')
  expect(rows[0]).toMatch(/^\$ Bash +ls/)
  expect(f).not.toContain(t('decision.allow')) // an allow: no line (steps.ts denied), and no row of its own
  expect(f).not.toContain(t('ev.approval'))
  expect(rows.filter((l) => l.includes('Plan'))).toHaveLength(1) // the plan once, not its call's row too
  expect(f).not.toContain('ExitPlanMode')
  expect(rows.at(-1)).toBe(`◑ ${t('step.bg')} make`) // the late result: its own step, the command once, quiet output
  expect(rows.filter((l) => l.includes('⎿'))).toHaveLength(0) // no orphan answer, resolution or decision
})

test("a codex call's id is its turn's: a later turn's result of that id does not overwrite it", async () => {
  const { f, s } = await frame([
    { type: 'turn_start', turn: 1 },
    { type: 'tool_call', id: '1', name: 'Bash', input: { command: 'one' } },
    { type: 'tool_result', id: '1', output: 'A', isError: false },
    { type: 'turn_end', turn: 1 },
    { type: 'turn_start', turn: 2 },
    { type: 'tool_result', id: '1', output: 'B', isError: false },
    { type: 'turn_end', turn: 2 },
  ])
  s.renderer.destroy()
  expect(f.split('\n').slice(1, 4)).toEqual([
    expect.stringMatching(/^── turn 1 done/),
    `◑ ${t('step.bg')} one`,
    expect.stringMatching(/^── turn 2 done/),
  ])
})

test("a discarded message keeps its state under its head, as the app's row", async () => {
  const { f, s } = await frame([
    { type: 'message', id: 'm', from: asSessionId('o'), fromTitle: 'other', workspace: 'w', text: 'hi' },
    { type: 'message_resolved', id: 'm', delivered: false },
  ])
  s.renderer.destroy()
  expect(f.split('\n')).toEqual([expect.stringMatching(/^✉ /), `  ⎿  ${t('msg.discarded')}`])
})

test('Agent hand-back frame is dropped, the report dedented', () => {
  expect(report('[Subagent hand-back] The text below … The report follows:\n  ## Done\n  \n  all good')).toBe(
    '## Done\n\nall good',
  )
  expect(report('plain output')).toBe('plain output')
})

async function pendingFrame(tool: string, input: unknown, hidden?: number) {
  const { f, s } = await frame([{ type: 'approval_request', id: '1', tool, input, hidden }], false, 60, undefined, true)
  s.renderer.destroy()
  return f
}

test("a pending approval's change with no diff still shows its path", async () => {
  const f = await pendingFrame('Edit', {
    changes: [
      { path: 'big.ts', kind: 'update', diff: '@@ -1 +1 @@\n-a\n+b' },
      { path: 'keys', kind: 'add', diff: '' },
    ],
  })
  expect(f).toContain('big.ts')
  expect(f).toContain('keys')
  expect(f).toContain('its diff is not shown')
  expect(await pendingFrame('Edit', { changes: [{ path: 'k2', kind: 'add', diff: '…' }] })).not.toContain(
    'its diff is not shown',
  ) // a file that is just "…"
})

test('a pending approval cut for transport says how much is hidden', async () => {
  expect(await pendingFrame('Bash', { command: 'ls' }, 1234)).toContain(
    '1234 more characters of this request are not shown',
  )
  expect(await pendingFrame('Bash', { command: 'ls' })).not.toContain('not shown')
})

test("a pending approval shows what it would do in full: every command line, an edit's diff, codex's diff and root", async () => {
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
})

test('codex approval extras: a rename shows both paths, a network ask its URL', async () => {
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

test("a turn's footer (DD-169): the model short and only when it changes, the cost in cents", async () => {
  const turn = (n: number, model: string, costUsd: number): AgentEvent[] => [
    { type: 'turn_start', turn: n },
    { type: 'turn_end', turn: n, model, costUsd },
  ]
  const { f, s } = await frame([
    ...turn(1, 'claude-opus-5-5', 2.323),
    ...turn(2, 'claude-opus-5-5', 0.004),
    ...turn(3, 'claude-sonnet-4-5', 0.44),
  ])
  s.renderer.destroy()
  expect(f.split('\n')).toEqual([
    `── turn 1 done · 1.0s · ${fmtTime(2000)} · opus 5.5 · $2.32`,
    `── turn 2 done · 1.0s · ${fmtTime(4000)} · <$0.01`,
    `── turn 3 done · 1.0s · ${fmtTime(6000)} · sonnet 4.5 · $0.44`,
  ])
})

test('the working line (DD-169): a stable phrase, then the tip and the turn clock', async () => {
  const line = async (tips: boolean, carded = false) => {
    const w = await testRender(
      <Working
        from={Date.now()}
        turn={3}
        step={carded ? { carded: true } : undefined}
        width={60}
        tips={tips}
      />,
      { width: 60, height: 5 },
    )
    await act(async () => {
      await w.renderOnce()
    })
    const f = w.captureCharFrame()
    w.renderer.destroy()
    return f
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
  }
  const tipped = await line(true)
  expect(tipped[0]).toEndWith('The duck is at work…')
  expect(tipped[1]).toStartWith(`⎿  ${t('work.tip')}: `)
  expect(tipped[2]).toMatch(/^\d+\.\ds$/)
  const off = await line(false)
  expect(off[0]).toEndWith('The duck is at work…')
  expect(off[1]).toMatch(/^\d+\.\ds$/)
  expect(off).toHaveLength(2)
  const carded = await line(true, true)
  expect(carded[0]).toEndWith('The duck is at work…')
  expect(carded[1]).toMatch(/^\d+\.\ds$/)
  expect(carded).toHaveLength(2)
  const dir = mkdtempSync(join(tmpdir(), 'dd-tips-')),
    file = join(dir, 'prefs.json')
  expect(readTips(file)).toBe(true) // no file
  writeFileSync(file, '{"bell": false}')
  expect(readTips(file)).toBe(true)
  writeFileSync(file, '{"tips": false}')
  expect(readTips(file)).toBe(false)
  rmSync(dir, { recursive: true })
})

test("a change of several files: each file's diff under its own path:line, open and closed; the row names each", async () => {
  const es: AgentEvent[] = [
    { type: 'turn_start', turn: 1 },
    {
      type: 'tool_call',
      id: 'c',
      name: 'Edit',
      input: {},
      kind: 'edit',
      locations: [{ path: '/p/a.ts' }, { path: '/p/b.ts' }],
    },
    {
      type: 'tool_result',
      id: 'c',
      output: '',
      isError: false,
      diff: [
        { path: '/p/a.ts', hunks: [{ oldStart: 2, newStart: 2, lines: [' k', '-x', '+y'] }] },
        { path: '/p/b.ts', hunks: [{ oldStart: 50, newStart: 50, lines: ['-q', '+r'] }] },
      ],
    },
    { type: 'turn_end', turn: 1 },
  ]
  const closed = await frame(es, false, 70)
  closed.s.renderer.destroy()
  expect(closed.f).toContain('✎ Update  /p/a.ts:3, /p/b.ts:50')
  const open = await frame(es, true, 90)
  open.s.renderer.destroy()
  expect(open.f).toMatch(
    /Updated \/p\/a\.ts:3 with 1 addition and 1 removal\n.*2 {3}k\n.*3 - x\n.*3 \+ y\n.*Updated \/p\/b\.ts:50 with 1 addition and 1 removal\n.*50 - q\n.*50 \+ r/,
  )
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

test("a diff cut short across files: the whole change's totals first, a cut file says so and claims no counts", async () => {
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
  const closed = await frame(es, false, 70)
  closed.s.renderer.destroy()
  expect(closed.f).toMatch(/\+501 −1$/)
  const open = await frame(es, true, 90)
  open.s.renderer.destroy()
  expect(open.f).toContain('Updated a, b with 501 additions and 1 removal · diff cut short\n')
  expect(open.f).toMatch(/Updated a:1 with 1 addition and 1 removal\n.*1 - x\n.*1 \+ y\n.*\bb\n.*… diff cut short/)
  expect(open.f).not.toContain('0 additions')
})

test("steps: one row each (kind, title, preview, +/- or the error), thinking one line; open shows today's full view; a turn's duration", async () => {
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
  const { f, s } = await frame(es, false, 70, (seq) => clicked.push(seq))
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
  expect(f.split('\n')).toEqual([
    '✻ Thought  I should check the rules.',
    '✕ Check gh-stack  gh stack --help                    ✕ exit 128 · 1.0s',
    '✎ Update  a.ts                                                   +2 −1',
    `── turn 1 done · 6.0s · ${fmtTime(7000)}`, // look.ts turnFoot: the app's footer fields
  ])
  const open = await frame(es, true)
  open.s.renderer.destroy()
  expect(open.f).toContain('Then more.')
  expect(open.f).toContain('✕ Check gh-stack(gh stack --help)') // its closed title and the failure's mark survive opening
  expect(open.f).toContain('Stacked PRs')
  expect(open.f).toMatch(/- x\n.*\+ y\n.*\+ z/)
})

test("an agent's head says it runs, was cut or is done, closed and open", async () => {
  const call = { type: 'tool_call', id: 'a', name: 'Agent', input: { description: 'look', prompt: 'p' } } as const
  for (const open of [false, true]) {
    const head = async (es: AgentEvent[], turn?: boolean) => {
      const x = await frame(es, open, 70, undefined, false, turn)
      x.s.renderer.destroy()
      return x.f
        .split('\n')
        .slice(0, open ? 1 : 2)
        .join('\n')
    }
    const run = await head([{ type: 'turn_start', turn: 1 }, call], true)
    const cut = await head([{ type: 'turn_start', turn: 1 }, call, { type: 'turn_end', turn: 1 }])
    const done = await head([call, { type: 'tool_result', id: 'a', output: 'found it', isError: false }])
    expect(run).toContain(t('ev.running'))
    expect(cut).toContain(t('chat.interrupted'))
    expect(done).not.toMatch(new RegExp(`${t('ev.running')}|${t('chat.interrupted')}`))
  }
})

test('a step done with no output and one an interrupt cut read apart, closed and open', async () => {
  const grep = { type: 'tool_call', id: 'g', name: 'Grep', input: { pattern: 'x' } } as const
  for (const open of [false, true]) {
    const done = await frame([grep, { type: 'tool_result', id: 'g', output: '', isError: false }], open)
    const cut = await frame([{ type: 'turn_start', turn: 1 }, grep, { type: 'turn_end', turn: 1 }], open)
    done.s.renderer.destroy()
    cut.s.renderer.destroy()
    expect(done.f).not.toContain(t('chat.interrupted'))
    expect(cut.f.split('\n')[0]).toMatch(new RegExp(`${t('chat.interrupted')}$`))
  }
})

test('a step opened in place lays out at its full height (no row left at one line)', async () => {
  const [n] = shown(
    (
      [
        { type: 'tool_call', id: 'b', name: 'Bash', input: { command: 'ls' } },
        { type: 'tool_result', id: 'b', output: 'a\nb\nc', isError: false },
      ] as AgentEvent[]
    ).map((e, i): SessionEvent => ({ ...e, session: asSessionId('x'), seq: i + 1, ts: 0 })),
  )
  let flip = () => {}
  const E = () => {
    const r = useRenderer()
    const st = useMemo(() => SyntaxStyle.fromStyles({ default: { fg: C.text } }, r.nativeScene), [r])
    const [open, setOpen] = useState(false)
    flip = () => setOpen(true)
    return (
      <box flexDirection="column">
        <Entry
          i={n!}
          pending={false}
          open={open}
          syntax={st}
          width={40}
        />
        <text>after</text>
      </box>
    )
  }
  const s = await testRender(<E />, { width: 40, height: 12 })
  await act(async () => {
    await s.renderOnce()
  })
  await act(async () => {
    flip()
  })
  await act(async () => {
    await s.renderOnce()
  })
  const f = s
    .captureCharFrame()
    .split('\n')
    .map((l) => l.trimEnd())
    .filter(Boolean)
  s.renderer.destroy()
  expect(f).toEqual(['● Bash(ls)                          0.0s', '  ⎿  a', '     b', '     c', 'after'])
})

test('a title or preview with \\r or control characters stays one row', async () => {
  const { f, s } = await frame([
    {
      type: 'tool_call',
      id: 'b',
      name: 'Bash',
      input: { command: 'ls\r-la\x1b[2J', description: 'List\rfiles\x07 here\r\nmore' },
    },
    { type: 'tool_result', id: 'b', output: 'ok', isError: false },
    { type: 'thinking', text: 'first\rsecond' },
  ])
  s.renderer.destroy()
  expect(f.split('\n')).toEqual([
    '$ List  ls                                                        1.0s',
    '✻ Thought  first',
  ])
})

test('a collapsed tool output of one long line takes one row: clipped by the width, then its line count', async () => {
  const json = JSON.stringify({ verdict: 'allow', acks: 'x'.repeat(2000) })
  const { f, s } = await frame([
    { type: 'tool_call', id: 'm', name: 'mcp__docs__batch', input: { container: { kind: 'project' } } },
    { type: 'tool_result', id: 'm', output: json, isError: false },
    { type: 'tool_call', id: 'ag', name: 'Agent', input: { description: 'look' } },
    { type: 'tool_result', id: 'ag', output: `${json}\nsecond`, isError: true }, // failed: a closed row shows it
    { type: 'tool_result', id: 'gone', output: json, isError: false },
    { type: 'tool_call', id: 'bg', name: 'Agent', input: { description: 'd'.repeat(60) } },
    { type: 'tool_result', id: 'bg', output: 'launched', isError: false },
    { type: 'tool_result', id: 'bg', output: json, isError: false }, // its end, an entry of its own
  ])
  s.renderer.destroy()
  const rows = f.split('\n')
  expect(rows.every((r) => r.length <= 70)).toBe(true)
  expect(rows.filter((r) => r.includes('{"verdict"'))).toEqual([
    expect.stringMatching(/^  ⎿  \{"verdict":"allow","acks":"x+ \(\+1 line\)$/),
    expect.stringMatching(/^  ⎿  \{"verdict":"allow","acks":"x+$/),
    expect.stringMatching(/^  ⎿  \{"verdict":"allow","acks":"x+$/),
  ])
  expect(rows).toContainEqual(expect.stringMatching(/^● Subagent "d+…"$/))
  // the MCP step; the Agent's header, count, result; the stray result; the background Agent's two (its launch quiet); its end's two
  expect(rows).toHaveLength(9)
})

// claude's Agent call names its agent (a teammate's name, else its subagent type): its rows say who runs.
test("an Agent call's rows name its agent", async () => {
  const { f, s } = await frame([
    {
      type: 'tool_call',
      id: 'ag',
      name: 'Agent',
      input: { name: 'freeze', subagent_type: 'oh-my-claudecode:executor', description: 'Fix app freeze', prompt: '…' },
    },
    {
      type: 'tool_call',
      id: 'ex',
      name: 'Agent',
      input: { subagent_type: 'Explore', description: 'Look around', prompt: '…' },
    },
    { type: 'tool_result', id: 'ex', output: 'launched', isError: false },
    { type: 'tool_result', id: 'ex', output: 'found it', isError: false },
  ])
  s.renderer.destroy()
  const rows = f.split('\n')
  expect(rows).toContain('● Subagent(freeze · Fix app freeze)')
  expect(rows).toContain('● Subagent(Explore · Look around)')
  expect(rows).toContain('● Subagent Explore · "Look around"') // its end: the icon says done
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
  expect(rows).toContainEqual(expect.stringMatching(/^✕ Run tests +test +3 tests failed · ✕ 1\.0s$/))
})

test('a narrow step row keeps its target; a closed agent shows its report only when it failed', async () => {
  const { f, s } = await frame(
    [
      {
        type: 'tool_call',
        id: 'b',
        name: 'Bash',
        input: { command: 'bun test', description: 'Run the whole test suite of the app' },
      },
      { type: 'tool_result', id: 'b', output: '3 tests failed in src/app/chat.test.ts', isError: true },
      { type: 'tool_call', id: 'ok', name: 'Agent', input: { description: 'look' } },
      { type: 'tool_result', id: 'ok', output: 'all fine', isError: false },
      { type: 'tool_call', id: 'no', name: 'Agent', input: { description: 'try' } },
      { type: 'tool_result', id: 'no', output: 'it broke', isError: true },
    ],
    false,
    40,
  )
  s.renderer.destroy()
  const rows = f.split('\n')
  expect(rows[0]).toContain('bun test')
  expect(rows[0]).toEndWith('✕ 1.0s')
  expect(f).not.toContain('all fine')
  expect(f).toContain('it broke')
})

test('a narrow failed command keeps its end mark whole: the reason is cut first, in en and ru', async () => {
  const es = [
    {
      type: 'tool_call',
      id: 'b',
      name: 'Bash',
      input: { command: 'bun test', description: 'Run the whole test suite of the app' },
    },
    { type: 'tool_result', id: 'b', output: '3 tests failed', isError: true, ts: 81300 }, // 80.3 s after its call
  ] as AgentEvent[]
  try {
    for (const [lang, mark] of [
      ['en', '✕ 1m 20.3s'],
      ['ru', '✕ 1м 20.3с'],
    ] as const) {
      setLang(lang)
      const { f, s } = await frame(es, false, 40)
      s.renderer.destroy()
      const [row] = f.split('\n')
      expect(row).toEndWith(mark)
      expect(row).toContain('bun test')
    }
  } finally {
    setLang('en')
  }
})

test("a click on a link opens its whole URL: a bare one wrapped over two rows, a markdown link's label; a drag does not", async () => {
  const url = 'https://claude.ai/code/artifact/78a016d7-236e-4f3f-9627-1974201f5dae'
  const [n] = shown([
    {
      type: 'assistant_text',
      text: `Outline is up: ${url}. See [the docs](https://example.com/a_b) now.`,
      session: asSessionId('x'),
      seq: 1,
      ts: 0,
    },
  ])
  const opened: string[] = []
  const E = () => {
    const r = useRenderer()
    const st = useMemo(() => SyntaxStyle.fromStyles({ default: { fg: C.text } }, r.nativeScene), [r])
    return (
      <box
        flexDirection="column"
        {...useLinkClick((u) => opened.push(u))}
      >
        <Entry
          i={n!}
          pending={false}
          open={false}
          syntax={st}
          width={40}
        />
      </box>
    )
  }
  const s = await testRender(<E />, { width: 40, height: 10 })
  let rows: string[] = []
  const at = (t: string) => {
    const y = rows.findIndex((l) => l.includes(t))
    return [rows[y]!.indexOf(t) + 1, y] as const
  }
  // The text is styled after its render (tree-sitter): wait until both links are live.
  const live = async () => {
    await s.renderOnce()
    rows = s.captureCharFrame().split('\n')
    return (
      ['docs', '4f3f'].every((t) => rows.some((l) => l.includes(t)))
      && s.renderer.getLinkAt(...at('4f3f')) === url
      && s.renderer.getLinkAt(...at('docs')) === 'https://example.com/a_b'
    )
  }
  await act(async () => void (await until(live, 5000, 'the links')))
  const [x2, y2] = at('4f3f'),
    [xd, yd] = at('docs')
  expect(y2).toBeGreaterThan(at('https')[1]) // the URL wraps
  await act(async () => {
    await s.mockMouse.click(x2, y2)
    await s.mockMouse.click(xd, yd)
    await s.mockMouse.click(xd, yd, MouseButton.RIGHT)
    await s.mockMouse.drag(x2, y2, x2 + 6, y2)
    await s.renderOnce()
  })
  s.renderer.destroy()
  expect(opened).toEqual([url, 'https://example.com/a_b'])
})

// A transcript with one markdown link whose target can change mid-press, as main.tsx's scrollbox.
async function linkFixture() {
  let change: (u: string) => void = () => {}
  const opened: string[] = []
  const App = () => {
    const r = useRenderer()
    const st = useMemo(() => SyntaxStyle.fromStyles({ default: { fg: C.text } }, r.nativeScene), [r])
    const [url, setUrl] = useState('https://example.com/old')
    change = setUrl
    const [n] = shown([
      { type: 'assistant_text', text: `[the docs](${url})`, session: asSessionId('x'), seq: 1, ts: 0 },
    ])
    return (
      <scrollbox
        height={8}
        {...useLinkClick((u) => opened.push(u))}
      >
        <Entry
          i={n!}
          pending={false}
          open={false}
          syntax={st}
          width={50}
        />
      </scrollbox>
    )
  }
  const s = await testRender(<App />, { width: 50, height: 12 })
  // The text is styled after its render (tree-sitter): the label's place once the link under it is u.
  const settle = async (u: string) => {
    let at: readonly [number, number] = [0, 0]
    await act(async () => {
      at = await until(
        async () => {
          await s.renderOnce()
          const rows = s.captureCharFrame().split('\n'),
            y = rows.findIndex((l) => l.includes('the docs')),
            x = (rows[y]?.indexOf('the docs') ?? -1) + 1
          return x > 0 && s.renderer.getLinkAt(x, y) === u ? ([x, y] as const) : undefined
        },
        5000,
        `the link to ${u}`,
      )
    })
    return at
  }
  const [x, y] = await settle('https://example.com/old')
  return { s, x, y, opened, change, settle }
}

test('a press that drags (away and back, or a later ctrl-selection) opens nothing', async () => {
  const { s, x, y, opened } = await linkFixture()
  await act(async () => {
    await s.mockMouse.pressDown(x, y)
    await s.mockMouse.moveTo(x + 5, y)
    await s.mockMouse.moveTo(x, y)
    await s.mockMouse.release(x, y)
    await s.mockMouse.click(x, y) // opens
    await s.mockMouse.pressDown(x + 4, y, MouseButton.LEFT, { modifiers: { ctrl: true } })
    await s.mockMouse.release(x, y)
  })
  s.renderer.destroy()
  expect(opened).toEqual(['https://example.com/old'])
})

test('a link that changes under a held press opens nothing', async () => {
  const { s, x, y, opened, change, settle } = await linkFixture()
  await act(async () => {
    await s.mockMouse.pressDown(x, y)
  })
  await act(async () => {
    change('https://example.com/new')
  })
  await settle('https://example.com/new')
  expect(s.renderer.getLinkAt(x, y)).toBe('https://example.com/new')
  await act(async () => {
    await s.mockMouse.release(x, y)
  })
  s.renderer.destroy()
  expect(opened).toEqual([])
})

test("a collapsed output's line count survives wide, emoji and tab first lines", async () => {
  for (const first of ['界'.repeat(80), '👩‍👩‍👧‍👦'.repeat(30), `${'\t'.repeat(16)}hello`]) {
    const { f, s } = await frame(
      [
        { type: 'tool_call', id: 'a', name: 'Agent', input: { description: 'test' } },
        { type: 'tool_result', id: 'a', output: `${first}\nSECOND`, isError: true }, // failed: a closed row shows it
      ],
      false,
      40,
    )
    s.renderer.destroy()
    const rows = f.split('\n')
    expect(rows).toHaveLength(3)
    expect(rows[2]).toEndWith('(+1 line)')
  }
})

test("the chat's Remote Control line shows the claude.ai link, and a click opens it", async () => {
  const url = 'https://claude.ai/code/cse_01abc'
  const opened: string[] = []
  const E = () => (
    <box
      flexDirection="column"
      {...useLinkClick((u) => opened.push(u))}
    >
      <RemoteLine url={url} />
    </box>
  )
  const s = await testRender(<E />, { width: 60, height: 3 })
  await act(async () => {
    await s.renderOnce()
  })
  const rows = s.captureCharFrame().split('\n')
  expect(rows[0]).toContain(`Remote Control: ${url}`)
  await act(async () => {
    await s.mockMouse.click(rows[0]!.indexOf('cse_') + 1, 0)
    await s.renderOnce()
  })
  s.renderer.destroy()
  expect(opened).toEqual([url])
})

test("workspace rows show only the label: no branch (a folder workspace's, a worktree's) and no folder word", async () => {
  const proj = (id: string, git: boolean): Project => ({
    id: asProjectId(id),
    path: `/x/${id}`,
    name: id,
    git,
    createdAt: 0,
    trustMode: 'ask',
    trustColor: 'grey',
    origin: null,
    approvedOrigin: null,
    layout: 'workspaces', // the rows under test: a workspaces-layout project's
  })
  const folder = (id: string, p: Project, branch: string | null): Workspace => ({
    id: asWorkspaceId(id),
    projectId: p.id,
    name: `${p.name}-ws`,
    repoPath: p.path,
    dir: p.path,
    mode: 'folder',
    branch,
    baseBranch: null,
  })
  const [g, n] = [proj('repo', true), proj('notes', false)]
  const was = state.hosts
  state.hosts = [
    {
      name: 'local',
      connected: true,
      projects: [g, n],
      workspaces: [
        folder('a', g, 'trunk'),
        folder('b', n, null),
        { ...folder('c', g, 'feat/x'), name: 'c', dir: '/x/repo/c', mode: 'worktree' },
      ],
      sessions: [],
    },
  ]
  const rows = wsRows('')
  const s = await testRender(
    <box flexDirection="column">
      {rows.map((r, i) => (
        <box key={i}>{r.node(false, false)}</box>
      ))}
    </box>,
    { width: 60, height: 10 },
  )
  await act(async () => {
    await s.renderOnce()
  })
  const f = s
    .captureCharFrame()
    .split('\n')
    .map((l) => l.trimEnd())
    .filter(Boolean)
  s.renderer.destroy()
  state.hosts = was
  expect(
    f.some((l) => l.endsWith('repo-ws')) && f.some((l) => l.endsWith('notes-ws')) && f.some((l) => l.endsWith(' c')),
  ).toBe(true)
  for (const x of ['trunk', 'feat/x', 'folder']) expect(f.join('\n')).not.toContain(x)
})

test('a workspace row is bold only while one of its chats has an unread reply, a working one too', async () => {
  const p: Project = {
    id: asProjectId('p'),
    path: '/x/p',
    name: 'proj',
    git: true,
    createdAt: 0,
    trustMode: 'ask',
    trustColor: 'grey',
    origin: null,
    approvedOrigin: null,
    layout: 'workspaces',
  }
  const ws = (id: string): Workspace => ({
    id: asWorkspaceId(id),
    projectId: asProjectId('p'),
    name: id,
    repoPath: '/x/p',
    dir: `/x/p/${id}`,
    mode: 'worktree',
    branch: id,
    baseBranch: null,
  })
  const chat = (id: string, w: string, status: Session['status']) =>
    ({ id, status, workspace: { id: w, projectId: 'p' } }) as Session
  const was = state.hosts
  state.hosts = [
    {
      name: 'local',
      connected: true,
      projects: [p],
      workspaces: [ws('readw'), ws('newsw')],
      sessions: [chat('bold-r', 'readw', 'idle'), { ...chat('bold-n', 'newsw', 'working'), replySeq: 1 }],
    },
  ]
  const rows = wsRows('')
  const s = await testRender(
    <box flexDirection="column">
      {rows.map((r, i) => (
        <box key={i}>{r.node(false, false)}</box>
      ))}
    </box>,
    { width: 60, height: 5 },
  )
  await act(async () => {
    await s.renderOnce()
  })
  const lines = s.captureSpans().lines.map((l) => l.spans)
  s.renderer.destroy()
  state.hosts = was
  const bold = (name: string) => lines.flat().find((x) => x.text.includes(name))!.attributes & 1 // TextAttributes.BOLD
  expect([bold('readw'), bold('newsw')]).toEqual([0, 1])
})

test("host rows: hostd's version dim, a warn badge when it differs (* if only the build does); ! an accent badge; no trust dot", async () => {
  const p: Project = {
    id: asProjectId('p'),
    path: '/x/p',
    name: 'proj',
    git: true,
    createdAt: 0,
    trustMode: 'ask',
    trustColor: 'green',
    origin: null,
    approvedOrigin: null,
    layout: 'workspaces',
  }
  const w: Workspace = {
    id: asWorkspaceId('w'),
    projectId: asProjectId('p'),
    name: 'wsx',
    repoPath: '/x/p',
    dir: '/x/p',
    mode: 'folder',
    branch: null,
    baseBranch: null,
  }
  const short = VERSION.split('+')[0]!
  const was = state.hosts
  state.hosts = [
    {
      name: 'same',
      connected: true,
      version: VERSION,
      projects: [p],
      workspaces: [w],
      sessions: [{ id: 's', status: 'needs-approval', workspace: { id: 'w', projectId: 'p' } } as Session],
    },
    { name: 'old', connected: true, version: '0.0.1+x', outdated: 'hostd', projects: [], workspaces: [], sessions: [] },
    {
      name: 'built',
      connected: false,
      version: `${short}+other`,
      outdated: 'client',
      projects: [],
      workspaces: [],
      sessions: [],
    },
  ]
  const rows = wsRows('')
  const s = await testRender(
    <box flexDirection="column">
      {rows.map((r, i) => (
        <box key={i}>{r.node(false, false)}</box>
      ))}
    </box>,
    { width: 60, height: 6 },
  )
  await act(async () => {
    await s.renderOnce()
  })
  const f = s
    .captureCharFrame()
    .split('\n')
    .map((l) => l.trimEnd())
  const spans = s.captureSpans().lines.map((l) => l.spans)
  s.renderer.destroy()
  state.hosts = was
  const bgOf = (c: string) => (y: number) =>
    spans[y]!.filter((x) => rgbToHex(x.bg) === c)
      .map((x) => x.text)
      .join('')
  const warnBg = bgOf(C.warn)
  expect(f[0]).toBe(`same ${short} !`) // the badge takes the space before it
  expect(bgOf(C.accent)(0)).toBe(' ! ') // needs-approval: accent (look.ts MARK_LOOK)
  expect(f[1]).toBe('  ▾ proj !') // open; no trust mark (green)
  expect(warnBg(3)).toBe(' hostd 0.0.1 outdated R ')
  expect(warnBg(4)).toBe(` hostd ${short}* newer `) // disconnected: no R
})

test('a step with a part not shown has a line under it; a click on the line opens that event', async () => {
  const nodes = shown(
    (
      [
        { type: 'tool_call', id: 'e', name: 'Edit', input: { file_path: 'a.ts' } },
        { type: 'tool_result', id: 'e', output: 'ok', isError: false, omitted: 'patch (6.0 MB)' },
        { type: 'assistant_text', text: 'done' },
      ] as SessionEvent[]
    ).map((e, i) => ({ ...e, session: asSessionId('x'), seq: i + 1, ts: 0 })),
  )
  const opened: number[] = []
  const E = () => {
    const r = useRenderer()
    const st = useMemo(() => SyntaxStyle.fromStyles({ default: { fg: C.text } }, r.nativeScene), [r])
    return (
      <box flexDirection="column">
        {nodes.map((n) => (
          <box
            key={openKey(n)}
            flexShrink={0}
          >
            <Entry
              i={n}
              pending={false}
              open={false}
              syntax={st}
              width={70}
            />
            <Omitted
              evs={n.k === 'thread' ? [] : omittedIn(n)}
              dump={(seq) => opened.push(seq)}
            />
          </box>
        ))}
      </box>
    )
  }
  const s = await testRender(<E />, { width: 70, height: 20 })
  await act(async () => {
    await s.renderOnce()
  })
  const lines = s.captureCharFrame().split('\n'),
    y = lines.findIndex((l) => l.includes('⋯ patch (6.0 MB) not shown — open'))
  expect(y).toBe(lines.findIndex((l) => l.startsWith('✎')) + 1) // right under its step
  await act(async () => {
    await s.mockMouse.click(20, y)
    await s.renderOnce()
  })
  s.renderer.destroy()
  expect(opened).toEqual([2])
})

test('/clear: what came before the last cleared marker folds into one line; a click on it shows it again', async () => {
  const es = (
    [
      { type: 'user', text: 'old ask' },
      { type: 'turn_start', turn: 1 },
      { type: 'assistant_text', text: 'old answer' },
      { type: 'turn_end', turn: 1 },
      { type: 'user', text: '/clear' },
      { type: 'turn_start', turn: 2 },
      { type: 'cleared' },
      { type: 'turn_end', turn: 2 },
      { type: 'user', text: 'new ask' },
    ] as AgentEvent[]
  ).map((e, i): SessionEvent => ({ ...e, session: asSessionId('x'), seq: i + 1, ts: (i + 1) * 1000 }))
  // As main.tsx's transcript.
  const E = () => {
    const r = useRenderer()
    const st = useMemo(() => SyntaxStyle.fromStyles({ default: { fg: C.text } }, r.nativeScene), [r])
    const cleared = useCleared(es)
    return (
      <box flexDirection="column">
        {cleared.hidden > 0 && (
          <Click
            flexShrink={0}
            click={cleared.show}
          >
            <text wrapMode="none">▸ {tn('chat.earlier', cleared.hidden)}</text>
          </Click>
        )}
        {shown(cleared.events).map((n) => (
          <Entry
            key={openKey(n)}
            i={n}
            pending={false}
            open={false}
            syntax={st}
            width={60}
          />
        ))}
      </box>
    )
  }
  const s = await testRender(<E />, { width: 60, height: 30 })
  await act(async () => {
    await s.renderOnce()
  })
  const before = s.captureCharFrame()
  expect(before).toContain('▸ 6 earlier events — show')
  expect(before).toContain('○ Context cleared')
  expect(before).toContain('new ask')
  expect(before).not.toContain('old ask')
  await act(async () => {
    await s.mockMouse.click(
      3,
      before.split('\n').findIndex((l) => l.startsWith('▸')),
    )
  })
  await act(async () => {
    await s.renderOnce()
  })
  const after = s.captureCharFrame()
  s.renderer.destroy()
  expect(after).not.toContain('earlier events')
  expect(after).toContain('old ask')
  expect(after).toContain('○ Context cleared')
})

// DD-168: a message not from the human, by its origin: ┃ down its head and text when it asks for work, one row when
// it reminds; its head names the source, the sender chat and the ticket; open: the framed text the agent got.
const fromEvents: AgentEvent[] = [
  {
    type: 'user',
    text: 'duckdock factory: do the task below.\n\n---\nENG-1: fix it\n---',
    origin: { kind: 'factory', note: 'task', ticket: 'ENG-1', body: 'do the task below.' },
  },
  {
    type: 'user',
    text: 'duckdock factory: the review failed: c3 does not retry.',
    origin: {
      kind: 'factory',
      note: 'rework',
      ticket: 'ENG-1',
      bad: true,
      body: 'the review failed: c3 does not retry.',
    },
  },
  {
    type: 'user',
    text: 'Post on the project feed by chat "Other" …\n\n<duckdock-message from="Other" post="p1">\n@s FYI orgPeople\n</duckdock-message>',
    origin: {
      kind: 'board',
      post: 'p1',
      why: 'tag',
      author: { kind: 'chat', id: asSessionId('o'), title: 'Other' },
      body: '@s FYI orgPeople',
    },
  },
  {
    type: 'user',
    text: 'duckdock factory: reminder: no answer yet.',
    origin: { kind: 'factory', note: 'remind', body: 'no answer yet' },
  },
  {
    type: 'user',
    text: 'Task from chat "Release" …\n\n<duckdock-message from="Release">\nbuild 0.2.118\n</duckdock-message>',
    origin: {
      kind: 'chat',
      from: asSessionId('o'),
      title: 'Release',
      workspace: 'main',
      task: true,
      body: 'build 0.2.118',
    },
  },
  {
    type: 'user',
    text: 'duckdock factory: the provider was out (claude). Carry on with the task.',
    origin: { kind: 'factory', note: 'notice', body: 'the provider was out (claude). Carry on with the task.' },
  },
]

test('from: a factory task, a failing rework, a board post tagging the chat, a task from another chat: ┃ strips; a reminder, a notice: one row', async () => {
  const { f, s } = await frame(fromEvents)
  s.renderer.destroy()
  const rows = f.split('\n')
  expect(rows.some((l) => l.startsWith('┃ ⚡ factory · task ENG-1'))).toBe(true)
  expect(rows).toContain('┃ do the task below.')
  expect(rows.some((l) => l.startsWith('┃ ⚡ factory · back to work ENG-1'))).toBe(true)
  expect(rows.some((l) => l.startsWith('┃ # feed · Other tagged you'))).toBe(true)
  expect(rows).toContain('┃ @s FYI orgPeople')
  expect(rows.some((l) => l.startsWith('⚡ factory · reminded: no answer yet: no answer yet'))).toBe(true) // one row
  expect(rows.some((l) => l.startsWith('┃ ✉ task from chat Release · main'))).toBe(true)
  expect(rows.some((l) => l.startsWith('⚡ factory · notice: the provider was out'))).toBe(true)
  expect(rows).toContain('┃ build 0.2.118')
  expect(f.match(/▸ as the agent got it/g)?.length).toBe(4)
  expect(f).not.toContain('❯') // none is the human's
  expect(f).not.toContain('duckdock factory:') // the frame stays shut
  expect(f).not.toContain('duckdock-message')
})

test('from: open, the text as the agent got it, frame and all', async () => {
  const { f, s } = await frame(fromEvents.slice(2, 4), true)
  s.renderer.destroy()
  expect(f).toContain('▾ as the agent got it')
  expect(f).toContain('<duckdock-message from="Other" post="p1">')
  expect(f).toContain('duckdock factory: reminder: no answer yet.')
})

test('a delivered message: its From alone once its agent took it (no message row, no resolution); till then its pending row', async () => {
  const msg: AgentEvent = {
    type: 'message',
    id: 'm1',
    from: asSessionId('o'),
    fromTitle: 'Other',
    workspace: 'app',
    text: 'rebase on main',
  }
  const relay: AgentEvent = {
    type: 'user',
    text: 'framed <duckdock-message>',
    relay: 'm1',
    origin: { kind: 'chat', from: asSessionId('o'), title: 'Other', workspace: 'app', body: 'rebase on main' },
  }
  const sent: AgentEvent = {
    type: 'message_sent',
    id: 'm2',
    to: asSessionId('o'),
    toTitle: 'Other',
    text: 'is build/ needed?',
  }
  const pending = await frame([msg, relay])
  pending.s.renderer.destroy()
  expect(pending.f).not.toContain('┃')
  expect(pending.f).not.toContain('as the agent got it')
  const { f, s } = await frame([msg, relay, { type: 'message_resolved', id: 'm1', delivered: true }, sent])
  s.renderer.destroy()
  expect(f).toContain('┃ ✉ from chat Other · app')
  expect(f).not.toContain('Message from chat Other')
  expect(f).not.toContain('⎿  delivered')
  expect(f.split('rebase on main').length - 1).toBe(1)
  expect(f).not.toContain('duckdock-message')
  expect(f).toContain('↗ to chat Other · waiting for you')
  expect(f).toContain('is build/ needed?')
  // its resolution goes on its row (the app's pill words), no line of its own
  const done = await frame([sent, { type: 'message_resolved', id: 'm2', delivered: true }])
  done.s.renderer.destroy()
  expect(done.f).toContain('↗ to chat Other · delivered')
  expect(done.f).not.toContain('⎿  delivered')
})

test('from: a board post by the human or the factory tagging this chat: one phrase, no sender', async () => {
  const board = (author: { kind: 'human' } | { kind: 'factory' }, post: string): AgentEvent => ({
    type: 'user',
    text: 'Post on the project feed …',
    origin: { kind: 'board', post, why: 'tag', author, body: '@s wait' },
  })
  const { f, s } = await frame([board({ kind: 'human' }, 'p1'), board({ kind: 'factory' }, 'p2')])
  s.renderer.destroy()
  const rows = f.split('\n')
  expect(rows.some((l) => l.startsWith('┃ # feed · you tagged this chat'))).toBe(true)
  expect(rows.some((l) => l.startsWith('┃ # feed · the factory tagged this chat'))).toBe(true)
})

test('duckdock calls read as acts: a board reply under its post, effects and reads as verb rows; no MCP row (DD-171)', async () => {
  const { f, s } = await frame([
    {
      type: 'user',
      text: 'Post on the project feed by chat "Other" …',
      origin: {
        kind: 'board',
        post: 'p1',
        author: { kind: 'chat', id: asSessionId('o'), title: 'Other' },
        why: 'tag',
        body: 'Is the schema free?',
      },
    },
    { type: 'tool_call', id: 'g', name: 'mcp__duckdock__ticket_get', input: { key: 'WKS-97' } },
    { type: 'tool_result', id: 'g', output: 'WKS-97: Schema', isError: false },
    { type: 'tool_call', id: 'p', name: 'mcp__duckdock__feed_post', input: { text: 'Yes, take it', parent: 'p1' } },
    { type: 'tool_result', id: 'p', output: 'Posted 3a42793f-94bd.', isError: false },
    {
      type: 'tool_call',
      id: 'c',
      name: 'mcp__duckdock__ticket_create',
      input: { items: [{ ref: 'a', title: 'Chat header', body: '' }] },
    },
    { type: 'tool_result', id: 'c', output: 'a: DD-170 https://x/DD-170', isError: false },
    { type: 'tool_call', id: 'm', name: 'mcp__duckdock__ticket_comment', input: { key: 'WKS-131', text: 'Noted.' } },
    { type: 'tool_result', id: 'm', output: 'Comment posted.', isError: false },
  ])
  s.renderer.destroy()
  expect(f).toContain('↗ # reply on the feed · Other')
  expect(f).toContain('⎿  re: “Is the schema free?”')
  expect(f).toContain('Yes, take it')
  expect(f).not.toContain('Posted')
  expect(f).toMatch(/≡ read +WKS-97/)
  expect(f).toMatch(/＋ created +DD-170 Chat header/)
  expect(f).toMatch(/✎ commented on +WKS-131 Noted\./)
  expect(f).not.toContain('MCP')
})

test('a line chat to the factory: ⚡ words with the result folded and the dispute dropped, an enqueue a verb row (DD-172)', async () => {
  const { f, s } = await frame([
    {
      type: 'user',
      text: 'duckdock factory: your task WKS-120',
      origin: { kind: 'factory', note: 'task', ticket: 'WKS-120', body: 'your task WKS-120' },
    },
    { type: 'turn_start', turn: 1 },
    {
      type: 'tool_call',
      id: 'r',
      name: 'mcp__duckdock__factory_result',
      input: { text: '# WKS-120: register screens\n\nArtefact one.\nTwo.\nThree.\nFour, folded.' },
    },
    { type: 'tool_result', id: 'r', output: 'Result recorded.', isError: false },
    {
      type: 'tool_call',
      id: 'd',
      name: 'mcp__duckdock__factory_dispute',
      input: { criterion: 'c2', why: 'An owner step.' },
    },
    { type: 'tool_result', id: 'd', output: 'ok', isError: false },
    {
      type: 'tool_call',
      id: 'a',
      name: 'mcp__duckdock__factory_answer',
      input: { text: 'Keep scopes on the key actor.' },
    },
    { type: 'tool_result', id: 'a', output: 'ok', isError: false },
    { type: 'tool_call', id: 'q', name: 'mcp__duckdock__factory_enqueue', input: { key: 'WKS-97' } },
    { type: 'tool_result', id: 'q', output: 'WKS-97 is proposed', isError: false },
    { type: 'turn_end', turn: 1 },
    {
      type: 'user',
      text: 'duckdock factory: the human dropped criterion c2',
      origin: {
        kind: 'factory',
        note: 'answer',
        ticket: 'WKS-120',
        dispute: { criterion: 'c2', verdict: 'drop' },
        body: 'dropped c2',
      },
    },
  ] as AgentEvent[])
  s.renderer.destroy()
  expect(f).toContain('↗ ⚡ to the factory · result WKS-120')
  expect(f).toContain('WKS-120: register screens')
  expect(f).toContain('Three.')
  expect(f).not.toContain('Four, folded.')
  expect(f).toContain('▸ document · 40 characters')
  expect(f).toContain('↗ ⚡ to the factory · disputes c2 WKS-120 dropped')
  expect(f).toContain('↗ ⚡ to the factory · answer to the builder WKS-120')
  expect(f).toMatch(/⚙ queued on the factory +WKS-97/)
  expect(f).not.toContain('MCP')
})

test("a lane card between a turn's opening message and its turn_start goes after the message (DD-78)", () => {
  const es = (
    [
      { type: 'user', text: 'go' },
      { type: 'turn_start', turn: 1 },
      { type: 'assistant_text', text: 'done' },
    ] as AgentEvent[]
  ).map((e, i) => ({ ...e, session: 's', seq: i + 1, ts: 1000 * (i + 1) }) as SessionEvent)
  const turns = turnsOf(es)
  expect(turns.map((x) => x.shown.map((i) => i.k))).toEqual([['user', 'text']])
  const at = (ts: number) =>
    cardAt(
      ts,
      turns.map((x) => x.turn),
      turns.map((x) => x.shown),
    )
  expect(at(1500)).toEqual({ n: 0, j: 1 }) // before the text: after the message
  expect(at(500)).toEqual({ n: -1, j: 0 })
  expect(at(Infinity)).toEqual({ n: 1, j: 0 })
})

test('workspaces panel: main first, enter folds a project, one folded archive row per host; board count, yellow trust only', async () => {
  const proj = (id: string, o: Partial<Project> = {}): Project => ({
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
    ...o,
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
  const [a, b] = [proj('web', { boardYou: 3 }), proj('lib', { trustColor: 'yellow' })]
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
  const frame = async () => {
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
      .map((l) => l.trimEnd())
      .filter(Boolean)
    s.renderer.destroy()
    return f
  }
  try {
    expect(await frame()).toEqual([
      'local',
      '  ▾ web ✉3',
      '  · main',
      '  · feat',
      `    lib ${TRUST_LOOK.yellow.glyph}`,
      `  ▸ ${t('side.archived', { n: 2 })}`,
    ])
    toggleRow('p:local/web')
    toggleRow('a:local/')
    expect(await frame()).toEqual([
      'local',
      '  ▸ web ✉3 2',
      `    lib ${TRUST_LOOK.yellow.glyph}`,
      `  ▾ ${t('side.archived', { n: 2 })}`,
      `  · gone${' '.repeat(29)}web`,
      `  · old${' '.repeat(30)}lib`,
    ])
    expect(toggleRow('p:local/lib')).toBe(false) // no rows: nothing to fold
    toggleRow('a:local/')
    reveal('w:local/feat') // picked elsewhere (search, a ticket): its folded project opens
    reveal('w:local/old') // an archived one: the archive opens
    expect((await frame()).slice(1, 4)).toEqual(['  ▾ web ✉3', '  · main', '  · feat'])
    expect((await frame()).at(-1)).toBe(`  · old${' '.repeat(30)}lib`)
  } finally {
    toggleRow('a:local/')
    state.hosts = was
  }
})

test("a plan's three outcomes in the transcript: approved, handed off naming the chat that runs it, denied with the reason; the new chat mirrors it", async () => {
  const was = state.hosts
  const ask: AgentEvent = { type: 'approval_request', id: 'p', tool: CODEX_PLAN, input: { plan: '1. do it' } }
  const frame = async (es: AgentEvent[]) => {
    const nodes = shown(es.map((e, i): SessionEvent => ({ ...e, session: asSessionId('s'), seq: i + 1, ts: 0 })))
    const E = () => {
      const r = useRenderer()
      const st = useMemo(() => SyntaxStyle.fromStyles({ default: { fg: C.text } }, r.nativeScene), [r])
      return (
        <box flexDirection="column">
          {nodes.map((n) => (
            <Entry
              key={openKey(n)}
              i={n}
              pending={false}
              open={false}
              syntax={st}
              width={60}
            />
          ))}
        </box>
      )
    }
    const s = await testRender(<E />, { width: 60, height: 12 })
    await act(async () => {
      await s.renderOnce()
    })
    const f = s
      .captureCharFrame()
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
    s.renderer.destroy()
    return f
  }
  try {
    state.hosts = [
      {
        name: 'local',
        connected: true,
        projects: [],
        workspaces: [],
        sessions: [
          { id: 's', title: 'Archive review', status: 'idle' } as Session,
          { id: 'n', title: 'Hosts archive', status: 'working' } as Session,
        ],
      },
    ]
    const n = asSessionId('n')
    const handed: AgentEvent[] = [
      ask,
      { type: 'handoff', to: n, agent: 'claude' },
      { type: 'approval_resolved', id: 'p', decision: 'deny', to: n },
    ]
    // one block, no "Continued in" row
    expect(await frame(handed)).toEqual(['▸ Plan · 1 step · handed off', 'run by Hosts archive · working'])
    expect(await frame([ask, { type: 'approval_resolved', id: 'p', decision: 'allow' }])).toEqual([
      '▸ Plan · 1 step · approved',
    ])
    expect(
      await frame([ask, { type: 'approval_resolved', id: 'p', decision: 'deny', message: 'ask about the hub first' }]),
    ).toEqual(['▸ Plan · 1 step · denied', '«ask about the hub first»'])
    expect(
      await frame([{ type: 'user', text: 'Implement this plan:\n\n1. do it', planFrom: asSessionId('s') }]),
    ).toEqual(['▸ plan from chat «Archive review»'])
  } finally {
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

test('a run of three board posts with one chat folds into one line; open, its posts (DD-178)', async () => {
  const { f, s } = await frame(THREAD, false, 150)
  s.renderer.destroy()
  expect(f).toContain(
    `▸ # feed · thread with Other · 3 posts · last: “Accepted, stage 1 started” ${fmtTime(1000)}–${fmtTime(7000)}`,
  )
  // the two texts to the human: entries of their own after it (markdown fills in after the first frame)
  expect(f.match(/^●$/gm)).toHaveLength(2)
  expect(f).not.toContain('Ours do not overlap')
  // at its last member: the first turn's text and footer read before it
  expect(f.indexOf('turn 1 done')).toBeLessThan(f.indexOf('thread with'))
  expect(f.indexOf('thread with')).toBeLessThan(f.indexOf('turn 2 done'))
  const o = await frame(THREAD, true, 110)
  o.s.renderer.destroy()
  expect(o.f).toContain('▾ # feed · thread with Other')
  expect(o.f).toContain('↗ # reply on the feed · Other')
  expect(o.f).toContain('Ours do not overlap')
})

test('two board posts with one chat stay unfolded; a message of the human ends a run (DD-178)', async () => {
  const { f, s } = await frame([...THREAD.slice(0, 6), { type: 'user', text: 'go on' }, ...THREAD.slice(6)], false, 110)
  s.renderer.destroy()
  expect(f).not.toContain('thread with')
  expect(f).toContain('↗ # reply on the feed · Other')
  expect(f).toContain('Ours do not overlap')
})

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

test('a closed group previews the latest message and tool during and after the turn', async () => {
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
      const y = (await lines()).findIndex((l) => l.includes('tool uses'))
      await act(async () => {
        await s.mockMouse.click(2, y)
      })
    }
    return { s, lines, click }
  }
  const done = await mount([
    ...steps,
    { type: 'tool_result', id: 'e', output: 'ok', isError: false },
    { type: 'turn_end', turn: 1 },
  ])
  const closed = (await done.lines()).filter(Boolean)
  expect(closed).toHaveLength(3)
  expect(closed[0]).toMatch(/^▸ 2 tool uses, 1 message {2}✻ \$ ✎ {2}1 ✕ +\+2 −1$/)
  expect(closed[1]).toContain('Checking the fix')
  expect(closed[2]).toContain('a.ts')
  await done.click()
  const open = (await done.lines()).filter(Boolean)
  expect(open[0]).toStartWith('▾ 2 tool uses')
  expect(open.slice(1).every((l) => l.startsWith('│'))).toBe(true)
  expect(open.join('\n')).toContain('make')
  await done.click()
  expect((await done.lines()).filter(Boolean)).toEqual(closed)
  done.s.renderer.destroy()

  const live = await mount(steps)
  const on = (await live.lines()).filter(Boolean)
  expect(on[0]).toStartWith('▸ 2 tool uses')
  expect(on[1]).toContain('Checking the fix')
  expect(on.join('\n')).toContain('a.ts')
  expect(on.join('\n')).not.toContain('make')
  await live.click()
  const all = (await live.lines()).filter(Boolean)
  expect(all[0]).toStartWith('▾ 2 tool uses')
  expect(all.join('\n')).toContain('make')
  await live.click()
  const again = (await live.lines()).filter(Boolean)
  expect(again.slice(0, 2)).toEqual(on.slice(0, 2))
  expect(again[2]).toContain('a.ts')
  live.s.renderer.destroy()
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

test('read steps in TUI: empty output hides the line count; skills and instructions render their own rows', async () => {
  setLang('en')
  const { f, s } = await frame(
    [
      {
        type: 'tool_call',
        id: 'r1',
        name: 'read_file',
        input: { Path: '/repo/a.ts' },
        locations: [{ path: '/repo/a.ts' }],
      },
      { type: 'tool_result', id: 'r1', output: '', isError: false },
      { type: 'assistant_text', text: 'between 1' },
      {
        type: 'tool_call',
        id: 'r2',
        name: 'read',
        input: { path: '/repo/b.ts' },
        locations: [{ path: '/repo/b.ts' }],
      },
      { type: 'tool_result', id: 'r2', output: '1→a\n2→b\n', isError: false },
      { type: 'assistant_text', text: 'between 2' },
      {
        type: 'tool_call',
        id: 's1',
        name: 'read_file',
        input: { Path: '/Users/vk/.agents/skills/caveman-help/SKILL.md' },
        locations: [{ path: '/Users/vk/.agents/skills/caveman-help/SKILL.md' }],
      },
      { type: 'tool_result', id: 's1', output: '', isError: false },
      { type: 'assistant_text', text: 'between 3' },
      {
        type: 'tool_call',
        id: 'i1',
        name: 'read_file',
        input: { Path: '/repo/.agents/rules/frontends.md' },
        locations: [{ path: '/repo/.agents/rules/frontends.md' }],
      },
      { type: 'tool_result', id: 'i1', output: '', isError: false },
    ],
    false,
    80,
  )
  s.renderer.destroy()
  expect(f).not.toContain('Read 0 lines')
  expect(f).toContain('Read 2 lines')
  expect(f).toContain('✦ caveman-help')
  expect(f).toContain('≡ Instruction')
  expect(f).toContain('frontends.md')
})
