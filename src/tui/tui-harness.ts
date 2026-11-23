import { afterAll } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { rm } from 'node:fs/promises'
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
    stalled,
  }
}

// The real TUI against a hostd of the test's own (fake agents), in tuiHarness's tmux; its client config (state.db,
// last.json) in a temp XDG_CONFIG_HOME. client: this test's own, on that hostd. start: a fresh TUI on it.
export async function onOwnHostd(prefix: string) {
  const [{ fake }, { createClient }, { startServer }, { stopHostd, testHome }] = await Promise.all([
    import('../adapters/fake.ts'),
    import('../client/conn.ts'),
    import('../hostd/server.ts'),
    import('../test-hostd.ts'),
  ])
  const home = await testHome(prefix)
  const cfg = join(home, 'cfg')
  const server = (await startServer(home, () => fake))!
  const was = process.env.DUCKDOCK_HOME
  process.env.DUCKDOCK_HOME = home // this client's local; put back after
  const client = createClient(['local'])
  const h = tuiHarness()
  afterAll(async () => {
    h.tmux('kill-server')
    await client.removeHost('local')
    if (was === undefined) delete process.env.DUCKDOCK_HOME
    else process.env.DUCKDOCK_HOME = was
    await server.stop()
    await stopHostd(home)
    await rm(home, { recursive: true, force: true })
  })
  // HOME too: not the mock, its prefs have no remote lab, and the TUI's followLabs would boot out the real LaunchAgent.
  const start = () =>
    h.launch(
      `DUCKDOCK_BUILD=${process.env.DUCKDOCK_BUILD} HOME=${home} DUCKDOCK_HOME=${home} XDG_CONFIG_HOME=${cfg} DUCKDOCK_LANG=en ${process.execPath} ${join(import.meta.dir, 'main.tsx')}`,
    )
  return { ...h, home, cfg, client, start }
}
