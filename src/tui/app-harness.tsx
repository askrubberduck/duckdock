import { afterAll, onTestFinished, setSystemTime } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { MockInput } from '@opentui/core/testing'
import { useState } from 'react'

import type { LastOpen } from '../client/last.ts'
import { clockSec } from '../client/time.ts'
import type { Client } from '../client/types.ts'
import type { RemoteStatus } from '../serve/remote/cli.ts'

// The TUI's App in-process: OpenTUI's test renderer on the mock client, the boot main.tsx does without its terminal
// (no watchdog, no process handlers, no clipboard). Faster than tui-harness.ts's tmux, and keys are bytes on its stdin.
// One home per test file, as tui-harness.ts's: the mock's (DUCKDOCK_MOCK) prefs in TMPDIR's duckdock-mock (PREFS_DIR), its
// tracker in DUCKDOCK_HOME, the client config (hosts) in XDG_CONFIG_HOME. prefs.ts reads them when it loads, so every app
// module below is imported only after they are set. Each mount opens its own state.db there.
export const home = mkdtempSync(join(tmpdir(), 'dd-app-'))
export const PREFS_DIR = join(home, 'duckdock-mock')
Object.assign(process.env, { DUCKDOCK_MOCK: '1', TMPDIR: home, DUCKDOCK_HOME: home, XDG_CONFIG_HOME: home })
// bun test runs no exit handlers. afterAll runs first registered first, so a file whose own afterAll still uses home
// (a hostd there, TMPDIR too) takes keepHome's drop and calls it last.
let keep = false
const drop = () => rmSync(home, { recursive: true, force: true })
export const keepHome = () => ((keep = true), drop)
afterAll(() => keep || drop())

// tmux's key names (tui-harness.ts keys) as mockInput presses: C-, M- and S- prefixes on a named key or a character.
const NAMED: Record<string, string> = {
  Enter: '\r',
  Escape: '\x1b',
  Tab: '\t',
  BTab: '\t',
  BSpace: '\b',
  Space: ' ',
  Up: '\x1b[A',
  Down: '\x1b[B',
  Left: '\x1b[D',
  Right: '\x1b[C',
}
function press(k: MockInput, name: string) {
  const mods: { ctrl?: boolean; meta?: boolean; shift?: boolean } = { shift: name === 'BTab' || undefined }
  for (; /^[CMS]-./u.test(name); name = name.slice(2))
    mods[name[0] === 'C' ? 'ctrl' : name[0] === 'M' ? 'meta' : 'shift'] = true
  k.pressKey(NAMED[name] ?? name, mods)
}

let mounts = 0
// prefs: the mock's prefs.json for this mount (labs, remote); last: the chat the last-open store remembers; client: a
// real one (a hostd of the test's own) in the mock's place.
export async function appHarness(
  o: {
    width?: number
    height?: number
    speed?: number
    prefs?: object
    last?: LastOpen
    client?: Client
    archiveHome?: string // the home /archive's status says of server-1
    remoteStatus?: () => Promise<RemoteStatus> // /devices' remote access, in place of the mock panel's
  } = {},
) {
  const [
    { testRender },
    { setLang },
    mock,
    store,
    { openState },
    { panel },
    { synced },
    { App },
    { followPrefs },
    { logged },
    { PREFS },
    { CONFIG },
  ] = await Promise.all([
    import('@opentui/react/test-utils'),
    import('../i18n/index.ts'),
    import('../client/mock.ts'),
    import('../client/store.ts'),
    import('../client/state.ts'),
    import('../serve/remote/panel.ts'),
    import('./synced.ts'),
    import('./app.tsx'),
    import('./prefs-feed.ts'),
    import('./activity.ts'),
    import('../client/prefs.ts'),
    import('../client/hosts/hosts.ts'),
  ])
  // A static import of a module that reads them, loaded before this file set the env, would read the human's config.
  for (const [name, path] of [
    ['PREFS', PREFS],
    ['CONFIG', CONFIG],
  ] as const)
    if (!path.startsWith(home))
      throw new Error(`app-harness: ${name} is ${path}, not under ${home}: import it after app-harness.tsx`)
  setLang('en')
  mkdirSync(PREFS_DIR, { recursive: true })
  if (o.prefs) writeFileSync(join(PREFS_DIR, 'prefs.json'), JSON.stringify(o.prefs))
  mock.mockLimits.speed = o.speed ?? 10
  const base = o.client ?? mock.createMockClient(),
    offs: (() => void)[] = []
  // As main.tsx's: /log's activity, the client's calls logged there. Each call also lands in calls.
  const activity: string[] = []
  const logActivity = (line: string) => {
    activity.push(`${clockSec(Date.now())} ${line}`)
    if (activity.length > 500) activity.shift()
    store.changed()
  }
  const rpc = logged(base.call.bind(base), logActivity)
  const calls: [host: string, method: string, params: unknown][] = []
  const archived: string[] = [] // /archive's runs asked (its now), by host
  const inflight = new Set<Promise<unknown>>()
  const client: Client = {
    ...base,
    on: (fn) => (offs.push(base.on(fn)), offs.at(-1)!),
    call: ((host, m, p) => {
      calls.push([host, m, p])
      const x = rpc(host, m, p)
      inflight.add(x)
      void x.catch(() => {}).finally(() => inflight.delete(x))
      return x
    }) as Client['call'],
  }
  let undone = false
  // Undone after its test whatever got set up: a failure past this point still resets the store.
  let t: Awaited<ReturnType<typeof testRender>> | undefined, unwatch: (() => void) | undefined
  const stateDir = join(home, `state-${++mounts}`),
    stateDb = openState(stateDir),
    shared = synced(stateDb, logActivity)
  // Not an afterEach of this module: that holds for the first file alone of those that one process runs.
  onTestFinished(done)
  store.connect(client, shared.seen)
  unwatch = stateDb.watch(shared.remote)
  offs.push(followPrefs(logActivity, store.changed)) // as main.tsx's
  const deps = {
    client,
    tickets: mock.mockTickets(),
    shared,
    lastStore: { load: () => o.last, save() {} },
    activity,
    remotePanel: o.remoteStatus ? { ...panel(), status: o.remoteStatus } : panel(),
    copyOut() {},
    archive: {
      now: async (host: string) => void archived.push(host),
      status: () => ({
        hosts: Object.fromEntries(o.archiveHome ? [['server-1', { at: 1, home: o.archiveHome }]] : []),
        root: '',
      }),
      restore: async () => {},
    },
  }
  // App mounts once the renderer is patched: the test renderer refuses a terminal title (InvalidPhase), the title
  // hook's first effect would throw.
  let mount = () => {}
  function Later() {
    const [on, setOn] = useState(false)
    mount = () => setOn(true)
    return on ? <App deps={deps} /> : null
  }
  // exitOnCtrlC off, as main.tsx: ^c is the app's (clear, then quit on a second); autoFocus off too: a click or a drag
  // leaves the focus where the app put it.
  const r = (t = await testRender(<Later />, {
    width: o.width ?? 160,
    height: o.height ?? 40,
    kittyKeyboard: true,
    exitOnCtrlC: false,
    autoFocus: false,
  }))
  r.renderer.setTerminalTitle = () => {}
  // It refuses a suspend too (no terminal set up): here an editor runs beside the frame, and away records each
  // hand-over. tmux tests the real one (tui-ticket-edit.test.ts).
  const away: ('suspended' | 'resumed')[] = []
  r.renderer.suspend = async () => void away.push('suspended')
  r.renderer.resume = async () => void away.push('resumed')
  // The app runs on its own timers (the mock's events, OpenTUI's input), not inside act().
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false
  mount()
  r.renderer.start() // its frame loop live, as the real TUI: a layout (a scroll to the end) settles between keys
  let clock: number | undefined

  const frame = async () => (await r.renderOnce(), r.captureCharFrame())
  // By the clock, as tui-harness.ts's until: a miss throws with the frame rather than as the runner's timeout.
  async function until(what: string, ok: (s: string) => boolean, ms = 5000) {
    let s = ''
    for (const end = performance.now() + ms; performance.now() < end; await Bun.sleep(10))
      if (ok((s = await frame()))) return s
    throw new Error(`TUI never showed ${what}:\n${s}`)
  }
  // Each key its own stdin chunk, rendered before the next (as tmux's keys, apart).
  async function keys(...names: string[]) {
    for (const n of names) (press(r.mockInput, n), await Bun.sleep(1), await frame())
  }
  return {
    frame,
    until,
    keys,
    // Typed as tmux send-keys -l: a chunk per character.
    type: async (s: string) => (await r.mockInput.typeText(s), await frame()),
    // One stdin chunk: its keys run before the next render.
    burst: async (bytes: string) => (r.renderer.stdin.emit('data', Buffer.from(bytes)), await Bun.sleep(1), frame()),
    paste: async (s: string) => (await r.mockInput.pasteBracketedText(s), await frame()),
    mouse: r.mockMouse,
    // The frame's cells with their colours (a hover's highlight).
    spans: async () => (await r.renderOnce(), r.captureSpans()),
    // Date.now() ms on (CONFIRM_DELAY, ESC_AGAIN, QUIT_AGAIN), and held there until done().
    later: (ms: number) => setSystemTime(new Date((clock = (clock ?? Date.now()) + ms))),
    calls,
    archived,
    away,
    // The frame after a few more, the client's calls settled: what a key would have changed by now (a negative check).
    settled: async () => {
      while (inflight.size) await Promise.allSettled(inflight)
      for (let i = 0; i < 3; i++) (await Bun.sleep(10), await frame())
      return frame()
    },
    // The frame once the client calls under way settled (a page of older events, say).
    idle: async () => {
      while (inflight.size) await Promise.allSettled(inflight)
      return frame()
    },
    // This mount's state.db directory (another client's writes to it reach the TUI) and the client store.
    stateDir,
    store,
    done,
  }
  // Each mount is undone after its test (onTestFinished), passed or not. Module caches outlive it: use-slash's slashCache.
  async function done() {
    if (undone) return
    undone = true
    offs.forEach((off) => off())
    unwatch?.()
    await t?.dispose()
    // The store's reads still under way land before the reset, not in the next mount's store (the mock's ids repeat).
    while (inflight.size) await Promise.allSettled(inflight)
    setSystemTime()
    shared.exit()
    stateDb.close()
    store.resetStore()
    rmSync(join(PREFS_DIR, 'prefs.json'), { force: true })
  }
}

// A fresh TUI on the demo (tui-harness.ts fresh): its server-1 chat "clean build dir" asks to run rm -rf build; the TUI
// opens on another chat.
export async function fresh(o?: Parameters<typeof appHarness>[0]) {
  const h = await appHarness(o)
  await h.until("the other chat's approval", (s) =>
    s.includes('clean build dir: Claude Code wants to run: rm -rf build — M-! answers it'),
  )
  return h
}
// The demo's workspace of #42 (a stack's middle PR), the workspaces panel focused, then key (tui-harness.ts onPr42).
export async function onPr42(key: string, prefs?: object, speed?: number) {
  const h = await appHarness({ prefs, speed })
  await h.until('the workspaces', (s) => s.includes('Request logging'))
  await h.idle() // its PRs listed: tmux's keys came later than this
  await h.keys('Tab', key)
  return h
}
// The waiting chat, opened as its ask line says; its prompt then takes the keys (toApproval).
export async function toApproval() {
  const h = await fresh()
  await h.keys('C-k', 'Enter')
  // its prompt comes on its row, its transcript once read (a chat's events load when it opens)
  await h.until(
    'the approval prompt',
    (s) => / 1 ! clean build dir │/.test(s) && s.includes('1 yes') && s.includes('Run this command?'),
  )
  h.later(400) // a key right after the prompt shows is ignored (CONFIRM_DELAY)
  return h
}
