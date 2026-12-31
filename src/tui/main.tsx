import { createCliRenderer } from '@opentui/core'
import { createRoot } from '@opentui/react'
import { Component, type ReactNode } from 'react'

import { archiveRunner } from '../client/archive/run.ts'
import { poolSyncClient } from '../client/box/pool-sync.ts'
import { endLogins } from '../client/hosts/held.ts'
import { kitSyncClient } from '../client/kits/sync.ts'
import { notify } from '../client/notices.ts'
import {
  DOCK,
  followHosts,
  hostNames,
  readDock,
  clientId,
  readLabs,
  readOff,
  readTrackers,
  trackersKnown,
  watchLoadout,
  TRACKERS,
  lastFile,
  dockToSend,
  tuiLang,
} from '../client/prefs.ts'
import { scope } from '../client/scope.ts'
import { openState } from '../client/state.ts'
import { changed, connect, flushSeen } from '../client/store.ts'
import { setTrackers } from '../client/tickets/links.ts'
import { clockSec } from '../client/time.ts'
import { type Client } from '../client/types.ts'
import { t, setLang, tn } from '../i18n/index.ts'
import { procStats } from '../node/proc.ts'
import { panel } from '../serve/remote/panel.ts'
import { type Tickets, createTickets } from '../trackers/tickets.ts'
import { logged } from './activity.ts'
import { App } from './app.tsx'
import { copyText } from './clip.ts'
import { PUSH_TITLE, POP_TITLE } from './hooks/use-away.ts'
import { take } from './notices.ts'
import { followPrefs } from './prefs-feed.ts'
import { Splash } from './splash.tsx'
import { synced } from './synced.ts'
import { watchdog } from './watchdog.ts'

procStats.onLost = () => {} // stderr would garble the screen; procStats.polled still counts
const remotePanel = panel() // /devices: serve --remote's, wherever it runs

// Activity log (/log): the RPCs this TUI made but its polls (activity.ts), each with its host and outcome, and script exits.
// Notices too (notices.ts), taken on each store change.
const activity: string[] = []
function pushActivity(line: string) {
  activity.push(`${clockSec(Date.now())} ${line}`)
  if (activity.length > 500) activity.shift()
}
function logActivity(line: string) {
  pushActivity(line)
  changed()
}
scope.subscribe(() => take(pushActivity))

setLang(tuiLang())
watchLoadout(() => (setLang(tuiLang()), changed())) // a language picked in the app (or /prefs) applies here too
followPrefs(logActivity, changed) // and a lab or the loadout
let client: Client, tickets: Tickets
if (process.env.DUCKDOCK_MOCK) {
  const mock = await import('../client/mock.ts')
  mock.mockLimits.speed = Number(process.env.DUCKDOCK_MOCK_SPEED) || 1
  ;[client, tickets] = [mock.createMockClient(() => dockToSend(), true), mock.mockTickets()]
} else {
  client = (await import('../client/hosts/conn.ts')).createClient(
    hostNames(),
    { read: () => readTrackers(), known: trackersKnown, warn: logActivity },
    undefined,
    undefined,
    () => dockToSend(),
  )
  tickets = createTickets(
    () => readTrackers(),
    undefined,
    (host, p) => client.call(host, 'issues.api', p),
  )
  const repos = () => setTrackers(readTrackers()) // the keys that link (client/tickets/links.ts)
  repos()
  watchLoadout(() => (tickets.clear(), repos(), client.trackersChanged?.()), TRACKERS) // as serve: the hosts follow trackers.json
  watchLoadout(() => void client.dockChanged?.(), DOCK) // and dock.json
  followHosts(client) // and the hosts file
  watchLoadout(() => void client.dockChanged?.()) // and prefs.json: the Labs (settings.labs) go with it
}
// /archive: this client pulls the hosts too (serve may as well: a lock per host dir).
const archive = archiveRunner({
  client,
  dock: () => readDock(),
  every: (ms, f) => {
    const h = setInterval(f, ms)
    return () => clearInterval(h)
  },
  changed,
})
watchLoadout(
  poolSyncClient({ client, by: clientId(), on: () => !!readLabs()?.includes('boxes'), log: logActivity }).sync,
)
kitSyncClient({ client, log: logActivity, off: readOff }) // as serve's: the TUI alone keeps the hosts' kits too
client.call = logged(client.call.bind(client), logActivity)
client.on((u) => u.type === 'hosts' && remotePanel.follow(client.hosts(), logActivity))
client.on(
  (u) =>
    u.type === 'scriptExit'
    && logActivity(`${u.host} ${u.workspace} ${u.name} ${t('script.exit', { code: String(u.code) })}`),
)
// Seen marks and composer drafts: shared with other TUIs and the app through state.db (mock: a fresh one per run),
// committed shortly after a change and on any exit (the destroy listener below).
const stateDb = openState(),
  shared = synced(stateDb, logActivity)
connect(client, shared.seen)
stateDb.watch(shared.remote)
if (stateDb.readonly) notify(`✕ ${t('tui.stateNewer')}`, undefined, { cause: 'state-newer' }) // stays all the run
const lastStore = process.env.DUCKDOCK_MOCK ? { load: () => undefined, save() {} } : lastFile()
function flushState() {
  flushSeen()
  shared.exit()
}
// Mouse on: the wheel scrolls the scrollbox under the pointer; a drag selects (OpenTUI's own selection, since
// the terminal's is taken) and is copied via OSC 52, which also reaches the local clipboard over ssh. Clicks do
// not move focus: the app owns it. Hold the terminal's bypass modifier (shift, ⌥ in iTerm) for native selection.
process.stdout.write(PUSH_TITLE)
process.on('exit', () => process.stdout.write(POP_TITLE))
const renderer = await createCliRenderer({ exitOnCtrlC: false, useMouse: true, autoFocus: false })
watchdog()
// Locally the system clipboard first (OSC 52 "succeeds" in terminals that drop it, Terminal.app); over ssh only
// OSC 52 reaches the user's machine.
function copyOut(s: string) {
  const osc = () => renderer.copyToClipboardOSC52(s) || Promise.reject(new Error('OSC 52'))
  ;(process.env.SSH_CONNECTION || process.env.SSH_TTY ? Promise.resolve().then(osc) : copyText(s).catch(osc)).then(
    () => notify(tn('tui.copiedN', [...s].length)),
    (e) => notify(`✕ ${t('tui.copyFailed', { error: e?.message ?? String(e) })}`),
  )
}
renderer.on(
  'selection',
  (sel: { getSelectedText(): string }) => void (sel.getSelectedText() && copyOut(sel.getSelectedText())),
)
// A crash takes the renderer down first, so the terminal is usable and the error readable; then exit 1.
let fatal: unknown
function die(e: unknown) {
  if (fatal) return
  fatal = e ?? new Error('crash')
  // Written on exit: until then the screen is OpenTUI's (its teardown leaves the alternate screen late).
  process.on('exit', () =>
    process.stderr.write(`${fatal instanceof Error ? (fatal.stack ?? fatal.message) : String(fatal)}\n`),
  )
  try {
    flushState()
    renderer.destroy()
  } catch {}
  void endLogins().finally(() => process.exit(1))
}
process.on('uncaughtException', die)
process.on('unhandledRejection', die)
// OpenTUI only destroys itself on SIGHUP/SIGTERM; host connections would keep an orphan TUI alive.
// After its teardown (closed), which clears the title, so the exit listener can pop the one from before. A login
// in progress is ended first: its browser and profile would outlive the TUI.
renderer.on(
  'destroy',
  () => void (flushState(), fatal || renderer.closed.finally(() => endLogins()).finally(() => process.exit(0))),
) // die prints and exits itself
class Guard extends Component<{ children: ReactNode }> {
  override componentDidCatch(e: unknown) {
    die(e)
  }
  static getDerivedStateFromError() {
    return {}
  }
  override render() {
    return fatal ? null : this.props.children
  }
}
const root = createRoot(renderer)
const app = () =>
  root.render(
    <Guard>
      <App deps={{ client, tickets, shared, lastStore, activity, remotePanel, copyOut, archive }} />
    </Guard>,
  )
root.render(<Splash done={app} />)
