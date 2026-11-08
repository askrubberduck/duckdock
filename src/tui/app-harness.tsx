import { setSystemTime } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { MockInput } from '@opentui/core/testing'
import { useState } from 'react'

import type { Client } from '../client/types.ts'

// The TUI's App in-process: OpenTUI's test renderer on the mock client, the boot main.tsx does without its terminal
// (no watchdog, no process handlers, no clipboard). Faster than tui-harness.ts's tmux, and keys are bytes on its stdin.
// One home per test file for the prefs (XDG_CONFIG_HOME, read when prefs.ts loads: so every app module below is
// imported only after it is set) and the mock tracker (DUCKDOCK_HOME); each mount opens its own state.db there.
const home = mkdtempSync(join(tmpdir(), 'dd-app-'))
process.env.XDG_CONFIG_HOME = home
process.env.DUCKDOCK_HOME = home
process.on('exit', () => rmSync(home, { recursive: true, force: true }))

// tmux's key names (tui-harness.ts keys) as mockInput presses: C-x, M-x, the named keys, else the key itself.
const NAMED: Record<string, (k: MockInput) => void> = {
  Enter: (k) => k.pressEnter(),
  Escape: (k) => k.pressEscape(),
  Tab: (k) => k.pressTab(),
  BSpace: (k) => k.pressBackspace(),
  Space: (k) => k.pressKey(' '),
  Up: (k) => k.pressArrow('up'),
  Down: (k) => k.pressArrow('down'),
  Left: (k) => k.pressArrow('left'),
  Right: (k) => k.pressArrow('right'),
}
const press = (k: MockInput, name: string) =>
  NAMED[name]
    ? NAMED[name](k)
    : /^[CM]-./u.test(name)
      ? k.pressKey(name.slice(2), name[0] === 'C' ? { ctrl: true } : { meta: true })
      : k.pressKey(name)

let mounts = 0
export async function appHarness(o: { width?: number; height?: number; speed?: number } = {}) {
  const [{ testRender }, { setLang }, mock, store, { openState }, { panel }, { synced }, { App }] = await Promise.all([
    import('@opentui/react/test-utils'),
    import('../i18n/index.ts'),
    import('../client/mock.ts'),
    import('../client/store.ts'),
    import('../client/state.ts'),
    import('../serve/panel.ts'),
    import('./synced.ts'),
    import('./app.tsx'),
  ])
  setLang('en')
  mock.mockLimits.speed = o.speed ?? 10
  const base = mock.createMockClient(),
    rpc = base.call.bind(base),
    offs: (() => void)[] = []
  // As main.tsx's: /log's activity, the client's calls logged there. Each call also lands in calls.
  const activity: string[] = []
  const logActivity = (line: string) => {
    activity.push(`${new Date().toTimeString().slice(0, 8)} ${line}`)
    if (activity.length > 500) activity.shift()
    store.changed()
  }
  const calls: [host: string, method: string, params: unknown][] = []
  const client: Client = {
    ...base,
    on: (fn) => (offs.push(base.on(fn)), offs.at(-1)!),
    call: ((host, m, p) => {
      calls.push([host, m, p])
      const x = rpc(host, m, p)
      x.then(
        () => logActivity(`${host} ${m}`),
        (e) => logActivity(`${host} ${m} ✕ ${e?.message ?? e}`),
      )
      return x
    }) as Client['call'],
  }
  const stateDb = openState(join(home, `state-${++mounts}`)),
    shared = synced(stateDb, logActivity)
  store.connect(client, shared.seen)
  const deps = {
    client,
    tickets: mock.mockTickets(),
    shared,
    lastStore: { load: () => undefined, save() {} },
    activity,
    logActivity,
    remotePanel: panel(),
    copyOut() {},
  }
  // App mounts once the renderer is patched: the test renderer refuses a terminal title (InvalidPhase), the title
  // hook's first effect would throw.
  let mount = () => {}
  function Later() {
    const [on, setOn] = useState(false)
    mount = () => setOn(true)
    return on ? <App deps={deps} /> : null
  }
  const t = await testRender(<Later />, { width: o.width ?? 160, height: o.height ?? 40, kittyKeyboard: true })
  t.renderer.setTerminalTitle = () => {}
  // The app runs on its own timers (the mock's events, OpenTUI's input), not inside act().
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false
  mount()
  let clock: number | undefined

  const frame = async () => (await t.renderOnce(), t.captureCharFrame())
  // By the clock, as tui-harness.ts's until: a miss throws with the frame rather than as the runner's timeout.
  async function until(what: string, ok: (s: string) => boolean, ms = 5000) {
    let s = ''
    for (const end = performance.now() + ms; performance.now() < end; await Bun.sleep(10))
      if (ok((s = await frame()))) return s
    throw new Error(`TUI never showed ${what}:\n${s}`)
  }
  // Each key its own stdin chunk, rendered before the next (as tmux's keys, apart).
  async function keys(...names: string[]) {
    for (const n of names) (press(t.mockInput, n), await Bun.sleep(1), await frame())
  }
  return {
    frame,
    until,
    keys,
    // Typed as tmux send-keys -l: a chunk per character.
    type: async (s: string) => (await t.mockInput.typeText(s), await frame()),
    // One stdin chunk: its keys run before the next render.
    burst: async (bytes: string) => (t.renderer.stdin.emit('data', Buffer.from(bytes)), await Bun.sleep(1), frame()),
    paste: async (s: string) => (await t.mockInput.pasteBracketedText(s), await frame()),
    mouse: t.mockMouse,
    // Date.now() ms on (CONFIRM_DELAY, ESC_AGAIN, QUIT_AGAIN), and held there until done().
    later: (ms: number) => setSystemTime(new Date((clock = (clock ?? Date.now()) + ms))),
    calls,
    async done() {
      offs.forEach((off) => off())
      await t.dispose()
      setSystemTime()
      shared.exit()
      stateDb.close()
      store.resetStore()
    },
  }
}
