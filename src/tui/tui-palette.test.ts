import { expect, test } from 'bun:test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

import { tuiHarness } from './tui-harness.ts'

const { home, tmux, screen, until, keys, fresh, toApproval, count, burst, burstFrom, launch, tuiCmd } = tuiHarness()

// The steps after (§3.4 steps 8-10).
test.skipIf(!Bun.which('tmux'))(
  '8: ^k is one palette, from the composer too: a chat, a workspace, an action, the activity log',
  async () => {
    await fresh()
    tmux('send-keys', '-t', 'tui', '-l', 'hi')
    await keys('C-k') // not the composer's kill-line
    await until(
      'the palette, the waiting chat first',
      (s) => s.includes('chats · workspaces · actions') && /│› ! app › clean build dir\s/.test(s),
    )
    await keys('Escape')
    await until('the draft kept', (s) => s.includes('› hi'))
    await keys('C-k')
    tmux('send-keys', '-t', 'tui', '-l', 'usage')
    await until('the usage action first', (s) => /│› context window and plan limits\s+\/usage│/.test(s))
    await keys('Enter')
    await until('the usage popup', (s) => s.includes('usage · claude · local'))
    await keys('Escape', 'Escape', 'C-k') // back to the palette, then closed
    tmux('send-keys', '-t', 'tui', '-l', 'long refactor')
    await until('the workspace row', (s) => /│› +app › Long refactor\s+workspace/.test(s))
    await keys('Escape', 'C-k')
    tmux('send-keys', '-t', 'tui', '-l', 'activity')
    await keys('Enter')
    await until('the activity log', (s) => /─palette › activity─/.test(s) && s.includes('local agent.usage'))
  },
  30_000,
)

test.skipIf(!Bun.which('tmux'))(
  'popups stack: palette → host shows its path, esc goes back with the query kept, esc on the first closes, esc esc all; the keys show once',
  async () => {
    await fresh()
    const toHost = async () => {
      await keys('C-k')
      tmux('send-keys', '-t', 'tui', '-l', '/host')
      await keys('Enter')
      return until(
        'the host popup from the palette',
        (s) => s.includes('palette › host · local') && /│› log in claude\s/.test(s) && s.includes('enter run'),
      )
    }
    const s = await toHost() // drawn whole: a capture under load can land between the popup's rows and its keys
    expect(count(s, 'enter run')).toBe(1) // the frame's, not the status line's too
    await keys('Escape')
    await until(
      'the palette again, its query kept',
      (s) => s.includes('chats · workspaces · actions') && s.includes('│/ /host') && !s.includes('host · local'),
    )
    await Bun.sleep(1100) // not an esc esc
    await keys('Escape')
    await until('closed', (s) => !s.includes('chats · workspaces · actions') && s.includes('› message (enter to send)'))
    await toHost()
    await keys('Escape', 'Escape')
    await until(
      'all closed',
      (s) =>
        !s.includes('chats · workspaces · actions')
        && !s.includes('host · local')
        && s.includes('› message (enter to send)'),
    )
  },
  30_000,
)

test.skipIf(!Bun.which('tmux'))(
  '10: panel digits, + _ q and the ctrl aliases are gone (^s freezes nothing); keys from the workspaces panel type',
  async () => {
    await fresh()
    await keys('Tab') // the workspaces panel
    await keys('C-q', 'C-p', 'C-x', '?') // ^p was trust, ^x remove
    await until(
      "the workspaces' keys, nothing else opened",
      (s) => s.includes('keys · workspaces') && !s.includes('confirm'),
    )
    await keys('Escape', 'q') // was quit
    await until('q typed', (s) => s.includes('› q'))
    for (const k of ['+', '2', '0']) await keys('Tab', k) // were enlarge, the changes panel, the chat
    await until('all typed', (s) => s.includes('› q+20') && s.includes('┌─workspaces'))
  },
  30_000,
)

test.skipIf(!Bun.which('tmux'))(
  '10: the host, usage and trust popups are lists: ↑↓ enter, typing filters',
  async () => {
    await fresh()
    tmux('send-keys', '-t', 'tui', '-l', '/host')
    await keys('Enter')
    await until(
      "the host's rows",
      (s) =>
        s.includes('host · local')
        && /│› log in claude\s/.test(s)
        && /│  log in GitHub\s/.test(s)
        && s.includes('hostd  '),
    )
    await keys('1') // was: log in claude
    await until('a filter', (s) => s.includes('│/ 1') && !s.includes('where should its page open'))
    await keys('Escape')
    tmux('send-keys', '-t', 'tui', '-l', '/usage')
    await keys('Enter')
    await until(
      'the usage rows',
      (s) => s.includes('usage · claude · local') && /│  compact the conversation\s+\/compact│/.test(s),
    )
    tmux('send-keys', '-t', 'tui', '-l', 'compact the') // not the context row's "until compact"
    await keys('Enter')
    await until(
      'the compact row run (the chat works: refused)',
      (s) => s.includes('The agent summarizes') || s.includes('Compact once the turn is over'),
    )
    await keys('Escape')
    tmux('send-keys', '-t', 'tui', '-l', '/trust')
    await keys('Enter')
    await until(
      'the trust rows',
      (s) => s.includes('trust · demo') && /│[› ] trusted\s/.test(s) && /│  approve file\s/.test(s),
    )
    tmux('send-keys', '-t', 'tui', '-l', 'unsafe')
    await keys('Enter')
    await until('the unsafe confirm', (s) => s.includes("ignore demo's project file entirely?"))
  },
  30_000,
)

test.skipIf(!Bun.which('tmux'))(
  "9: no command mode: the composer types the old verbs, one esc interrupts, esc esc clears, tab to a list's letters",
  async () => {
    await fresh('DUCKDOCK_MOCK_SPEED=1') // mid-turn: at 10× the open chat's turn ends 2 s in
    tmux('send-keys', '-t', 'tui', '-l', 'mudcovt?')
    await until('all typed', (s) => s.includes('› mudcovt?') && !s.includes('keys · ')) // u: no usage, ?: a draft
    await keys('Escape') // one esc: the turn, the draft and the focus stay
    await until('interrupted', (s) => s.includes('interrupted by user') && s.includes('› mudcovt?'))
    await keys('Escape', 'Escape')
    await until('the draft cleared', (s) => s.includes('› message (enter to send)'))
    await keys('?')
    await until(
      "the composer's keys",
      (s) =>
        s.includes('keys · chat view') && /│[› ] \^k {6}palette/.test(s) && /│[› ] esc esc clear the draft/.test(s),
    )
    await keys('Escape', 'Tab', 'n') // the workspaces list: n is a new workspace
    await until('its new-chat form', (s) => s.includes('─new chat─'))
    await keys('Escape', 'Up', 'Enter') // the form (the workspace left without a chat), then the chat's row: its composer
    await until(
      'the composer focused',
      (s) => s.includes('› message (enter to send)') && !s.includes('»workspaces') && !s.includes('» workspaces'),
    )
  },
  30_000,
)

test.skipIf(!Bun.which('tmux'))(
  'review: tab tab y in one burst leaves the prompt; the y answers nothing',
  async () => {
    await toApproval()
    burst('Tab', 'Tab', 'y')
    await Bun.sleep(1500)
    // Still waiting: its prompt (the y typed into the composer brings it back) or, from a list, the ask line.
    expect(screen()).toMatch(/1 yes|clean build dir: Claude wants to run: rm -rf build/) // a miss shows the screen
  },
  30_000,
)

test.skipIf(!Bun.which('tmux'))(
  'review: esc, typing, esc keeps the draft; only two esc in a row clear it',
  async () => {
    await fresh('DUCKDOCK_MOCK_SPEED=1') // mid-turn: at 10× the open chat's turn ends 2 s in
    await keys('Escape') // the running turn
    await until('interrupted', (s) => s.includes('interrupted by user'))
    tmux('send-keys', '-t', 'tui', '-l', 'draft')
    await keys('Escape')
    tmux('send-keys', '-t', 'tui', '-l', 'NEW')
    await keys('Escape')
    await Bun.sleep(300)
    expect(screen()).toContain('› draftNEW')
    await keys('Escape')
    await until('cleared by esc esc', (s) => s.includes('› message (enter to send)'))
  },
  30_000,
)

test.skipIf(!Bun.which('tmux'))(
  "review: the palette's top / latest move the transcript; it lists no composer key it cannot run",
  async () => {
    await fresh()
    await keys('C-k')
    tmux('send-keys', '-t', 'tui', '-l', 'send')
    const s = await until(
      'the filtered palette, its last row drawn',
      (s) => s.includes('│/ send') && /│[› ] reset \(rewind\).*\/reset│/.test(s),
    )
    expect(s).not.toMatch(/│[› ] send\s+enter│/)
    await keys('Escape', 'C-k')
    tmux('send-keys', '-t', 'tui', '-l', 'many turns')
    await keys('Enter')
    await until('the long chat', (s) => / 1\s+Long refactor, many turns │/.test(s))
    await keys('C-k')
    tmux('send-keys', '-t', 'tui', '-l', '/top')
    await keys('Enter')
    await until('its top', (s) => /─ top ─┤/.test(s))
    await keys('C-k')
    tmux('send-keys', '-t', 'tui', '-l', '/latest')
    await keys('Enter')
    await until('its end again', (s) => !/─ top ─┤/.test(s) && !/─ \d+% ─┤/.test(s))
  },
  30_000,
)

test.skipIf(!Bun.which('tmux'))(
  'review: a burst opening a chat, then /remote from the palette, turns on the chat it opened',
  async () => {
    await burstFrom('remote')
    await until(
      'Remote Control on the opened chat',
      (s) => / 1 \S? ?clean build dir │/.test(s) && s.includes('Remote Control:'),
    )
    await keys('C-k') // back to the chat the TUI opened on: its remote stayed off
    tmux('send-keys', '-t', 'tui', '-l', 'add request logging')
    await keys('Enter')
    expect(await until('the first chat', (s) => / 1 \S? ?add request logging │/.test(s))).not.toContain(
      'Remote Control:',
    )
  },
  30_000,
)

test.skipIf(!Bun.which('tmux'))(
  'review: the same burst with remove asks to remove the chat it opened',
  async () => {
    await burstFrom('remove chat')
    const s = await until('the remove confirm', (s) => s.includes('confirm') && /Remove chat \w+ \(/.test(s))
    expect(s).toMatch(/Remove chat \w+ \(clean build dir\)\?/)
  },
  30_000,
)

// Each key of a burst acts on the text the keys before it typed: OpenTUI reports an edit only on a microtask.
test.skipIf(!Bun.which('tmux'))(
  "a command typed and sent in one burst runs: not the menu's pick for its first character",
  async () => {
    launch()
    await until('the workspaces', (s) => s.includes('Fix the login redirect loop'))
    tmux('send-keys', '-t', 'tui', '-l', '/')
    await until('the menu', (s) => s.includes('/compact'))
    tmux('send-keys', '-t', 'tui', '-l', 'new\r')
    await until('the new-chat form', (s) => s.includes('─new chat─'))
  },
  30_000,
)

test.skipIf(!Bun.which('tmux'))(
  "review: during a turn the lists' hint says esc interrupts",
  async () => {
    await fresh('DUCKDOCK_MOCK_SPEED=1') // mid-turn: at 10× the open chat's turn ends 2 s in
    await keys('Tab')
    await until('the hint', (s) =>
      s.trimEnd().split('\n').at(-1)!.startsWith('esc interrupt  ! approve  R restart hostd  enter open'),
    )
  },
  30_000,
)

// Labs: /labs only once typed; /factory nowhere until its lab is on, then in the palette.
test.skipIf(!Bun.which('tmux'))(
  '/labs turns Factory on: /factory absent before, listed after',
  async () => {
    mkdirSync(join(home, 'labs'), { recursive: true })
    launch(tuiCmd(`TMPDIR=${join(home, 'labs')}`)) // a prefs file of its own, no lab on
    await until('the workspaces', (s) => s.includes('Request logging'))
    await keys('C-k')
    tmux('send-keys', '-t', 'tui', '-l', 'factory')
    await until('the palette without it', (s) => s.includes('│/ factory') && !s.includes('/factory'))
    await keys('Escape', 'C-k')
    tmux('send-keys', '-t', 'tui', '-l', 'devices') // the remote lab's, off too
    await until('the palette without /devices', (s) => s.includes('│/ devices') && !s.includes('/devices'))
    await keys('Escape', 'C-k')
    tmux('send-keys', '-t', 'tui', '-l', 'lab')
    await until('the palette without /labs', (s) => s.includes('│/ lab') && !s.includes('/labs'))
    tmux('send-keys', '-t', 'tui', '-l', 's')
    await until('the labs row', (s) => /│› Labs: features in testing\s+\/labs│/.test(s))
    await keys('Enter')
    await until('the lab, off', (s) => /Factory\s+off/.test(s))
    await keys('Enter')
    await until('the lab, on', (s) => /Factory\s+on/.test(s))
    await keys('Escape', 'Escape', 'C-k') // back to the palette, then closed
    tmux('send-keys', '-t', 'tui', '-l', 'factory')
    await until('the palette row', (s) => s.includes('/factory'))
  },
  30_000,
)
