import type {
  HubEpoch,
  Method,
  Notifications,
  Params,
  Project,
  ProjectId,
  Result,
  Session,
  SessionEvent,
  SessionId,
  Workspace,
  WorkspaceId,
} from '../protocol.ts'
import type { ArchiveStatus } from '../protocol.ts'
import type { Ask } from './hostlogin.ts'
import type { StateMsg } from './journal.ts'
import type { Slot } from './models.ts'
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
  root?: true // hostd runs as root (host.info), from its last connect
  trees?: true // a restore's trees not all back: host.info's at connect, then its trees notification
  error?: string // why the last connect failed before hostd answered; cleared on connect
  hub?: string[] // the hosts it is the hub of (host.info hub, then its hub notifications); absent: no hub
  member?: HubEpoch // the hub it joined and its epoch, as host.info said at its connection, or 'member' since
  dockWait?: true // this hub has not taken this client's last dock.json or Labs (conn.ts)
  downSince?: number // when this client saw it drop (the hosts domain's; store.ts adds it), while down; never if never up
  projects: Project[]
  workspaces: Workspace[]
  sessions: Session[] // last known rows; kept (read-only) while disconnected
}

// One row of a host, as hostd's notification of that name carries it (applyRow, host-rows.ts).
export type RowChange =
  | { session: Session }
  | { removed: SessionId }
  | { project: Project }
  | { projectRemoved: ProjectId }
  | { workspace: Workspace }
  | { workspaceRemoved: WorkspaceId }

// hostd's notifications that a client passes on as they are: conn.ts emits each as a ClientUpdate of its name, serve
// sends it on (wire.ts FromServe), ws.ts emits it again. A name missing here never reaches a frontend.
const PASSTHROUGH = [
  'script',
  'scriptExit',
  'output',
  'pending',
  'live',
  'usage',
  'login',
  'view',
  'notice',
  'factory',
  'post',
  'channel',
  'kits',
  'hostOps',
  'load',
] as const satisfies readonly (keyof Notifications)[]
export type Passthrough = (typeof PASSTHROUGH)[number]
const passing: ReadonlySet<string> = new Set(PASSTHROUGH)
export const passes = (name: string): name is Passthrough => passing.has(name)

export type ClientUpdate =
  // Re-read hosts(). Neither field: the host list changed; host alone: that host changed whole (its connection, its
  // hub); host and change: that one row of it.
  | { type: 'hosts'; host?: string; change?: RowChange }
  | { type: 'event'; host: string; event: SessionEvent }
  | ({ type: 'script'; host: string } & Notifications['script']) // script output chunk
  | ({ type: 'scriptExit'; host: string } & Notifications['scriptExit'])
  | ({ type: 'output'; host: string } & Notifications['output']) // a running command's output so far
  | ({ type: 'live'; host: string } & Notifications['live']) // a block the agent is still writing, so far
  | ({ type: 'pending'; host: string } & Notifications['pending']) // a tool call whose input is still coming
  | ({ type: 'usage'; host: string } & Notifications['usage']) // agent.usage after a live update
  | ({ type: 'login'; host: string } & Notifications['login']) // an agent.login's end
  | ({ type: 'view'; host: string } & Notifications['view']) // a view's build ended
  | ({ type: 'notice'; host: string; workspace: WorkspaceId | '' } & Omit<Notifications['notice'], 'workspace'>) // '': the client's own, of no workspace
  | ({ type: 'factory'; host: string } & Notifications['factory']) // read factory.list of the project again
  | ({ type: 'kits'; host: string } & Notifications['kits']) // a host's kits, or its library (kit-sync follows that)
  | ({ type: 'hostOps'; host: string } & Notifications['hostOps']) // the host's queue (client/installs.ts follows it)
  | ({ type: 'load'; host: string } & Notifications['load']) // the host's load, each LOAD_EVERY_MS (host.load)
  | ({ type: 'post'; host: string } & Notifications['post']) // a board post written, woke a chat, hidden or shown
  | ({ type: 'channel'; host: string } & Notifications['channel']) // a private channel made, changed or closed
  // ws.ts only: serve's prefs file (prefs.ts) on connect and on change; browsers: those installed on serve's machine.
  | {
      type: 'loadout'
      loadout?: Slot[]
      lang?: PrefLang
      tips?: boolean
      openLinks?: OpenLinks
      openGitLinks?: OpenLinks
      hostBrowser?: string
      browserProfile?: BrowserProfile
      labs?: Lab[]
      off?: string[] // the hosts turned off
      groupSteps?: boolean // dock.json's; absent: on
      dockCopy?: boolean // dock.json is another computer's copy: the shared settings are read-only
      browsers?: { id: string; name: string }[]
      version?: string
      prefsFile?: string
      term?: boolean // a paired device's: it may open terminals
      update?: SelfUpdate | null
    }
  | { type: 'archive'; hosts: Record<string, ArchiveStatus>; root: string } // ws.ts only: serve's archive runs (archive-run.ts)
  | ({ type: 'dock' } & DockRead) // ws.ts only: serve's dock.json, on connect and on every change (wire.ts dock.get)
  // ws.ts only: a login in serve's PTY pty wants url opened (hostlogin.ts); answered with openUrl(url, {pty}) for the host.
  | { type: 'openAsk'; host: string; pty: number; url: string }
  | StateMsg // ws.ts only: serve's state.db (app/shared.ts)
  | { type: 'ptyExit'; pty: number } // ws.ts only: serve's PTY pty ended (its login's asks are moot)

// A newer duckdock (self-update.ts); brew: how this one was installed, null when not by brew (no install button).
export type SelfUpdate = { latest: string; brew: 'cask' | 'formula' | null }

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

// What the TUI and web app consume. Implemented by conn.ts, mock.ts and ws.ts (over `duckdock serve`).
export interface Client {
  hosts(): HostState[]
  on(fn: (u: ClientUpdate) => void): () => void
  // "session.events" also subscribes the caller to that session's live events (see protocol.ts).
  call<M extends Method>(host: string, method: M, params: Params<M>): Promise<Result<M>>
  // Runs argv on the host with the terminal attached (real client: ssh -t); resolves to its exit code.
  // Caller suspends the UI. relay: an agent login whose URLs go to it (hostlogin.ts), a remote one through the host;
  // argv is the bare command.
  interactive(host: string, argv: string[], relay?: Ask): Promise<number>
  // Opens or attaches to a duckdock terminal for a window that draws it (terms.ts); none over serve (its openPty).
  terminal?(o: TerminalOpts): Terminal
  // Runs argv on the host hidden (duckdock's own update, client/installs.ts SELF): no terminal for the human, its output to
  // onData; resolves to its exit code, -1 when the exit is lost.
  hidden(host: string, argv: string[], onData: (s: string) => void): Promise<number>
  // Adds/drops a host connection at runtime (removeHost stops reconnecting for good). addHost of a known host that is
  // down retries now instead of after its backoff.
  addHost(name: string): Promise<void>
  removeHost(name: string): Promise<void>
  // A remote host's ssh config changed: its connection starts over, the host kept in place with its state (conn.ts).
  restartHost?(name: string): Promise<void>
  // The trackers config changed: the hosts' agents follow it (conn.ts; others have none).
  trackersChanged?(): Promise<void> // resolves once the connected hosts are synced
  // dock.json (the app layer) changed: every connected host gets it again (conn.ts, the mock). Resolves once they are
  // synced, with the hosts whose push failed.
  dockChanged?(): Promise<{ host: string; error: string }[]>
}
