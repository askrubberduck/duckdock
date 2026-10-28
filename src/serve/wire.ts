// `duckdock serve` WebSocket messages (JSON text frames), shared by serve and the web UI.
// Requests with an id get exactly one {id, result} | {id, error}; pty.input/resize/close have no reply.
import type { ClientUpdate, HostState } from "../client/types.ts";
import type { MoveOpts } from "../client/move.ts";
import type { Slot } from "../client/models.ts";
import type { BrowserProfile, Links, OpenLinks, SharedState, StateSet } from "../client/prefs.ts";
import type { SessionEvent } from "../protocol.ts";
import type { Tracker, TrackersPatch } from "../tickets.ts";

// One UI at a time: serve closes a second socket with this (the connected UI keeps serve), and ws.ts stops
// retrying on it instead of taking turns with the other window.
export const BUSY = { code: 4001, reason: "another duckdock window is connected to serve" };

export type ToServe =
  | { id: number; op: "call"; host: string; method: string; params: unknown }
  | { id: number; op: "host.add" | "host.rm"; alias: string } // host.add deploys (log frames), then saves and connects
  | { id: number; op: "ssh.aliases" } // ~/.ssh/config's hosts not added yet (mock: made up). Result string[].
  | { id: number; op: "host.reconnect"; alias: string } // a known host that is down: connect now, not after the backoff
  // move.ts moveWorkspace from host `from` to `to`, progress as log frames. Result: MoveResult.
  | ({ id: number; op: "workspace.move"; from: string; to: string } & MoveOpts)
  | { id: number; op: "pty.open"; host: string; argv: string[]; cols: number; rows: number; relay?: boolean } // result {pty}
  // relay: an agent login whose URLs are asked about (openAsk; client/hostlogin.ts), a remote one going through the
  // host; argv is the bare login command.
  // Opens dir (or dir/file) in an editor on this machine; remote hosts over ssh. Result {argv, fallback}.
  // custom: template split on whitespace into argv (no shell); {dir}, {file} (dir/file, else dir) and
  // {host} are substituted inside each word.
  | { id: number; op: "editor.open"; host: string; dir: string; file?: string; editor?: "code" | "zed" | "custom"; template?: string }
  // http(s) only, in this machine's browser. Result {argv}. pty: through that login's host (openAsk); host (no pty):
  // through that remote host, a tunnel of its own (hostBrowse). Result {argv: []} for both.
  | { id: number; op: "url.open"; url: string; pty?: number; host?: string }
  | ({ id: number; op: "links.set" } & Links) // the keys given, into the prefs file; sent back as a loadout message
  // Writes client/prefs.ts's file, which the TUI shares. ifAbsent (seeding): only if it has no loadout yet;
  // otherwise the file's loadout is sent back. Result {written}.
  | { id: number; op: "loadout.set"; loadout: Slot[]; ifAbsent?: boolean }
  // The shared state's keys given, into their files (client/prefs.ts): seen keeps each chat's higher seq, drafts is a
  // patch ("" removes one), ops change the shelf as it is in the file. ifAbsent (seeding): last and shelf only if their
  // file has none; shelf is only a seed. The whole state is sent back after it. Result {}.
  | ({ id: number; op: "state.set"; ifAbsent?: boolean } & StateSet)
  // trackers.json (tickets.ts), on serve's machine. get and set answer a TrackersView: no secret leaves serve.
  // test: {user} the saved credentials sign in as.
  | { id: number; op: "trackers.get" }
  | { id: number; op: "trackers.set"; patch: TrackersPatch }
  | { id: number; op: "trackers.test"; tracker: Tracker }
  | { id: number; op: "tickets.list"; origin?: string; q?: string; refresh?: boolean } // TicketList
  | { id: number; op: "ticket.view"; key: string; origin?: string; refresh?: boolean } // TicketView
  | { op: "pty.input"; pty: number; data: string }
  | { op: "pty.resize"; pty: number; cols: number; rows: number }
  | { op: "pty.close"; pty: number };

export type FromServe =
  | { id: number; result: unknown }
  | { id: number; error: string }
  | { type: "hosts"; hosts: HostState[] } // on connect and on every change
  | { type: "event"; host: string; event: SessionEvent }
  | Extract<ClientUpdate, { type: "script" | "scriptExit" | "usage" | "notice" }>
  // On connect and on every change of the file; absent: never set. browsers: those installed on serve's machine. version:
  // serve's VERSION; prefsFile: that file (Settings › About).
  | { type: "loadout"; loadout?: Slot[]; openLinks?: OpenLinks; hostBrowser?: string; browserProfile?: BrowserProfile; browsers?: { id: string; name: string }[]; version?: string; prefsFile?: string }
  // The state shared with the TUI (client/prefs.ts SEEN, DRAFTS, LAST, readShelf): on connect, before hosts, and on every
  // change of a file; a key absent: its file is.
  | ({ type: "state" } & SharedState)
  | { type: "openAsk"; host: string; pty: number; url: string }
  | { type: "log"; text: string }
  | { type: "pty.data"; pty: number; data: string } // base64
  | { type: "pty.exit"; pty: number; code: number };
