import { afterAll, expect } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The real TUI (mock client) in a terminal of its own: a tmux server on a private socket, never the user's. One per
// test file (a factory: without --parallel the files share one module registry), so --parallel spreads the files.
export function tuiHarness() {
  const home = mkdtempSync(join(tmpdir(), 'dd-tw-'))
  const sock = `dd-tw-test-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  const tmux = (...a: string[]) => Bun.spawnSync(['tmux', '-L', sock, ...a], { stdout: 'pipe', stderr: 'pipe' })
  const screen = () => tmux('capture-pane', '-p', '-t', 'tui').stdout.toString()
  afterAll(() => (tmux('kill-server'), rmSync(home, { recursive: true, force: true })))
  // A killed run skips afterAll, and the tmux server (a daemon) and its TUI would outlive it.
  for (const [sig, code] of [
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ] as const)
    process.once(sig, () => (tmux('kill-server'), rmSync(home, { recursive: true, force: true }), process.exit(code)))
  // By the clock, not by tries: under a parallel run a capture alone can take a while. Under the runner's 15 s, so a
  // miss throws with the screen rather than as a timeout.
  async function until(what: string, ok: (s: string) => boolean, ms = 12_000) {
    for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(100)) {
      const s = screen()
      if (ok(s)) return s
    }
    throw new Error(`TUI never showed ${what}:\n${screen()}`)
  }
  const keys = async (...k: string[]) => {
    for (const x of k) (tmux('send-keys', '-t', 'tui', x), await Bun.sleep(x === 'Escape' ? 300 : 50)) // apart: an Esc and the next key are not one alt-key
  }

  // The mock TUI's command line; env: more of its environment, as VAR=value words (a later one wins). The demo's
  // script at 10× its pace: paced for a human, its approval alone came 2 s in.
  const tuiCmd = (env = '') =>
    `DUCKDOCK_MOCK_SPEED=10 ${env} DUCKDOCK_MOCK=1 DUCKDOCK_HOME=${home} DUCKDOCK_LANG=en ${process.execPath} ${join(import.meta.dir, 'main.tsx')}`
  // cmd in a fresh tmux session, in place of the last one.
  const launch = (cmd = tuiCmd(), width = 160) => (
    tmux('kill-session', '-t', 'tui'),
    tmux('-f', '/dev/null', 'new-session', '-d', '-s', 'tui', '-x', `${width}`, '-y', '40', cmd)
  )

  // The demo's workspace of #42 (a stack's middle PR) in a fresh TUI, the workspaces panel focused, then key.
  async function onPr42(key: string, env = '') {
    launch(tuiCmd(env))
    await until('the workspaces', (s) => s.includes('Request logging'))
    await keys('Tab', key)
  }

  // A fresh TUI on the demo: its server-1 chat "clean build dir" asks to run rm -rf build; the TUI opens on another chat.
  async function fresh(env = '') {
    launch(tuiCmd(env))
    return until("the other chat's approval", (s) =>
      s.includes('clean build dir: Claude wants to run: rm -rf build — M-! answers it'),
    )
  }
  // The waiting chat, opened as its ask line says; its prompt then takes the keys.
  async function toApproval() {
    await fresh()
    await keys('C-k', 'Enter')
    const s = await until('the approval prompt', (s) => / 1 ! clean build dir │/.test(s) && s.includes('1 yes'))
    await Bun.sleep(400) // a key right after the prompt shows is ignored (CONFIRM_DELAY)
    return s
  }
  const count = (s: string, x: string) => s.split(x).length - 1

  // The prompt's keys in one burst (one write: they run before the next render).
  const burst = (...k: string[]) => tmux('send-keys', '-t', 'tui', ...k)

  // Only a deliberate key answers: neither a bare or held enter nor a paste.
  const unanswered = async () => {
    await Bun.sleep(1000)
    const s = screen()
    expect(s).toContain('1 yes')
    expect(s).not.toMatch(/⎿  (always allowed|allowed|denied)/)
  }

  // One burst: open another chat from the palette, then run a chat action from it at once.
  async function burstFrom(action: string) {
    await fresh()
    await keys('C-k')
    tmux('send-keys', '-t', 'tui', '-l', 'clean build dir')
    await until('the waiting chat in the palette', (s) => /│› ! app › clean build dir/.test(s))
    burst('Enter', 'C-k', ...[...action].map((c) => (c === ' ' ? 'Space' : c)), 'Enter')
  }

  // A stalled TUI (DUCKDOCK_TEST_STALL, F12) still quits on ^c ^c; the shell after it shows the exit code and the tty.
  async function stalled(how: 'queue' | 'loop' | 'away') {
    launch(`sh -c '${tuiCmd(`DUCKDOCK_TEST_STALL=${how}`)}; echo EXIT=$?; stty -a; sleep 60'`)
    await until('the workspaces', (s) => s.includes('Request logging'))
    await keys('F12')
  }
  return {
    home,
    tmux,
    screen,
    until,
    keys,
    tuiCmd,
    launch,
    onPr42,
    fresh,
    toApproval,
    count,
    burst,
    unanswered,
    burstFrom,
    stalled,
  }
}
