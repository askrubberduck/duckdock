// What each frontend sees of the hosts: Client, HostState and the small helpers over their keys.
import type {
  GoneChats,
  HubEpoch,
  MachineId,
  Method,
  Notifications,
  Params,
  Project,
  ProjectId,
  Result,
  ScreenInput,
  Session,
  SessionEvent,
  SessionId,
  Workspace,
  WorkspaceId,
} from '../protocol.ts'
import type { ArchiveStatus } from '../protocol.ts'
import type { Slot } from './agents/models.ts'
import type { Ask } from './hosts/login.ts'
import type { StateMsg } from './journal.ts'
import type { BrowserProfile, DockRead, Lab, OpenLinks, PrefLang } from './prefs.ts'

// A refusal's text: an Error's message, else the value itself.
export const msg = (e: unknown) => String((e as Error)?.message ?? e)
export type Key = string // "host/sessionId"
export const parent = (p: string) => p.slice(0, p.lastIndexOf('/')) || '/'
// A path as the editor takes it: its folder and its name.
export const split = (path: string) => [parent(path), path.slice(path.lastIndexOf('/') + 1)] as const
export const key = (host: string, id: string): Key => `${host}/${id}`
export const wsLabel = (w: Workspace) => w.label || w.name // label: absent while the workspace has no title
// conn's refusal of a call to a host that is down
export const downText = (host: string) => `${host} is disconnected`

export interface HostState {
  name: string
  connected: boolean
  // Versions differ. "hostd": left running (busy, or not ours to replace); call(host, "host.shutdown",
  // { force }) replaces it. "client": hostd is the newer build; left alone.
  outdated?: 'hostd' | 'client'
  version?: string // the connected hostd's VERSION (host.info), from its last connect
  home?: string // the hostd user's home dir (host.info), from its last connect; absent before the first
  machine?: MachineId // its lasting id (host.info), from its last connect
  platform?: string // "linux-x64" (host.info), from its last connect
  root?: true // hostd runs as root (host.info), from its last connect
  trees?: true // a restore's trees not all back: host.info's at connect, then its trees notification
  error?: string // why the last connect failed before hostd answered; cleared on connect
  hub?: string[] // the hosts it is the hub of (host.info hub, then its hub notifications); absent: no hub
  member?: HubEpoch // the hub it joined and its epoch, as host.info said at its connection, or 'member' since
  dockWait?: true // this hub has not taken this client's last dock.json or Labs (hosts/conn.ts)
  downSince?: number // when this client saw it drop (the hosts domain's; ui-state.ts adds it), while down; never if never up
  projects: Project[]
  workspaces: Workspace[]
  sessions: Session[] // last known rows; kept (read-only) while disconnected
  gone?: GoneChats // its removed chats; read through chatNamed (hosts/rows.ts)
}

// One row of a host, as hostd's notification of that name carries it (applyRow, hosts/rows.ts).
export type RowChange =
  | { session: Session }
  | { removed: SessionId }
  | { project: Project }
  | { projectRemoved: ProjectId }
  | { workspace: Workspace }
  | { workspaceRemoved: WorkspaceId }

// hostd's notifications that a client passes on as they are: hosts/conn.ts emits each as a ClientUpdate of its name, serve
// sends it on (wire.ts FromServe), ws.ts emits it again. A name missing here never reaches a frontend.
const PASSTHROUGH = [
  'script',
  'scriptExit',
  'output',
  'pending',
  'live',
  'usage',
  'login',
  'notice',
  'factory',
  'post',
  'channel',
  'kits',
  'hostOps',
  'load',
  'here',
  'terms',
  'automations',
  'bots',
] as const satisfies readonly (keyof Notifications)[]
export type Passthrough = (typeof PASSTHROUGH)[number]
const passing: ReadonlySet<string> = new Set(PASSTHROUGH)
export const passes = (name: string): name is Passthrough => passing.has(name)

// Each passthrough name as a ClientUpdate: its notification's fields and the host's name. notice: '' is the client's own,
// of no workspace.
type Passed = {
  [K in Passthrough]: { type: K; host: string } & (K extends 'notice'
    ? Omit<Notifications[K], 'workspace'> & { workspace: WorkspaceId | '' }
    : Notifications[K])
}[Passthrough]

export type ClientUpdate =
  // Re-read hosts(). Neither field: the host list changed; host alone: that host changed whole (its connection, its
  // hub); host and change: that one row of it.
  | { type: 'hosts'; host?: string; change?: RowChange }
  | { type: 'event'; host: string; event: SessionEvent }
  | Passed
  // ws.ts only: serve's prefs file (prefs.ts) on connect and on change; browsers: those installed on serve's machine.
  | {
      type: 'loadout'
      loadout?: Slot[]
      lang?: PrefLang
      openLinks?: OpenLinks
      openGitLinks?: OpenLinks
      hostBrowser?: string
      browserProfile?: BrowserProfile
      labs?: Lab[]
      off?: string[] // the hosts turned off
      groupSteps?: boolean // dock.json's; absent: on
      steer?: boolean // dock.json's steer (turn.ts steersOn)
      dockCopy?: boolean // dock.json is another computer's copy: the shared settings are read-only
      browsers?: { id: string; name: string }[]
      version?: string
      prefsFile?: string
      term?: boolean // a paired device's: it may open terminals
      screen?: boolean // and workspaces' screens
      update?: SelfUpdate | null
    }
  | { type: 'archive'; hosts: Record<string, ArchiveStatus>; root: string } // ws.ts only: serve's archive runs (archive/run.ts)
  | ({ type: 'dock' } & DockRead) // ws.ts only: serve's dock.json, on connect and on every change (wire.ts dock.get)
  // ws.ts only: a login in serve's PTY pty wants url opened (hosts/login.ts); answered with openUrl(url, {pty}) for the host.
  | { type: 'openAsk'; host: string; pty: number; url: string }
  | StateMsg // ws.ts only: serve's state.db (app/shared.ts)
  | { type: 'ptyExit'; pty: number } // ws.ts only: serve's PTY pty ended (its login's asks are moot)

// A newer duckdock (installs/self-update.ts); brew: how this one was installed, null when not by brew (no install button).
// dmg: the new version's, when this is the macOS app and not by brew.
export type SelfUpdate = { latest: string; brew: 'cask' | 'formula' | null; dmg?: string }

export type TerminalOpts = {
  host: string
  argv: string[] // tmuxNew's or tmuxAttach's
  cols: number
  rows: number
  by: string // this client, as the others are told whose size it is
  env: Record<string, string | undefined>
  data: (b: Uint8Array) => void
  size: (cols: number, rows: number, by: string) => void
  exit: (code: number, why?: string) => void // -1: the connection ended (why), not the terminal
  room: () => boolean // the window takes more
}
export type Terminal = {
  input(s: string): void
  resize(cols: number, rows: number): void
  close(): void
}

export type ScreenOpts = {
  host: string
  params: Params<'screen.attach'>
  data: (b: Uint8Array) => void // the stream's bytes, first once the caller has its Screen
  exit: () => void // the stream ended, close's too
}
export type Screen = {
  input(x: ScreenInput): void
  close(): void
}

// What the TUI and web app consume. Implemented by hosts/conn.ts, mock.ts and ws.ts (over `duckdock serve`).
export interface Client {
  hosts(): HostState[]
  on(fn: (u: ClientUpdate) => void): () => void
  // "session.events" also subscribes the caller to that session's live events (see protocol.ts).
  call<M extends Method>(host: string, method: M, params: Params<M>): Promise<Result<M>>
  // Runs argv on the host with the terminal attached (real client: ssh -t); resolves to its exit code.
  // Caller suspends the UI. relay: an agent login whose URLs go to it (hosts/login.ts), a remote one through the host;
  // argv is the bare command.
  interactive(host: string, argv: string[], relay?: Ask): Promise<number>
  // Opens or attaches to a duckdock terminal for a window that draws it (terms.ts); none over serve (its openPty).
  terminal?(o: TerminalOpts): Terminal
  // Looks at a workspace's screen (screens.ts); none over serve (its openScreen). kind browser, sandbox: no Chrome there,
  // or one that may not start its sandbox.
  screen?(o: ScreenOpts): Promise<Screen>
  // Runs argv on the host hidden (duckdock's own update, client/installs/installs.ts SELF): no terminal for the human, its output to
  // onData; resolves to its exit code, -1 when the exit is lost.
  hidden(host: string, argv: string[], onData: (s: string) => void): Promise<number>
  // Adds/drops a host connection at runtime (removeHost stops reconnecting for good). addHost of a known host that is
  // down retries now instead of after its backoff.
  addHost(name: string): Promise<void>
  removeHost(name: string): Promise<void>
  // A remote host's ssh config changed: its connection starts over, the host kept in place with its state (hosts/conn.ts).
  restartHost?(name: string): Promise<void>
  // The trackers config changed: the hosts' agents follow it (hosts/conn.ts; others have none).
  trackersChanged?(): Promise<void> // resolves once the connected hosts are synced
  // dock.json (the app layer) changed: every connected host gets it again (hosts/conn.ts, the mock). Resolves once they are
  // synced, with the hosts whose push failed.
  dockChanged?(): Promise<{ host: string; error: string }[]>
}
