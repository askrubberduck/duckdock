import type { ClipboardFiles } from '../client-schema.ts'
import type { CheckStep, SshKey } from '../client/deploy.ts'
import type { Op, StateMsg } from '../client/journal.ts'
import type { Slot } from '../client/models.ts'
import type { CopyOpts, MoveOpts } from '../client/move.ts'
import type { BrowserProfile, DockRead, Lab, Links, OpenLinks } from '../client/prefs.ts'
import type { SetupSelection } from '../client/setup-kit.ts'
import type { Resolved } from '../client/sshconfig.ts'
// `duckdock serve` WebSocket messages (JSON text frames), shared by serve and the web UI.
// Requests with an id get exactly one {id, result} | {id, error}; pty.input/resize/close have no reply.
import type { ClientUpdate, HostState, RowChange, SelfUpdate } from '../client/types.ts'
import type { ArchiveStatus } from '../protocol.ts'
import { type ErrorKind, HostError, type SessionEvent } from '../protocol.ts'
import type { TicketAct, Tracker, TrackersPatch } from '../tickets.ts'
import type { Prep } from './prep.ts'

// ssh.aliases: duckdock's own blocks (own) and ~/.ssh/config's aliases, as `ssh -G` resolves them; added: a host already.
export type SshAlias = { alias: string; own: boolean; added: boolean } & Partial<Resolved>
// ssh.host.get: the alias's block (sshconfig.ts); not own: built from what ssh resolves, for a read-only view.
export type SshHost = { raw: string; own: boolean; bin?: string }
export type { SshKey }

// `serve --remote` (remote.ts): a paired device's socket refuses REMOTE_DENIED_OPS, and a call of REMOTE_DENIED
// (protocol.ts): answered {id, error: "refused: …"}, and a frame without an id {type: "refused", op, error}.
// serve --remote's socket: the device token rides in Sec-WebSocket-Protocol ("duckdock, <token>": a browser can set no
// header); a revoked device's socket is closed with REVOKED, and ws.ts stops there.
export const PROTOCOL = 'duckdock'
// serve --remote's refusal; the app shows it in its language, from what (ws.ts).
export const refusal = (what: string) => `refused: ${what} is not allowed from a paired device`
export class Refused extends HostError {
  what: string
  constructor(what: string) {
    super('refused', refusal(what))
    this.what = what
  }
}
// A request's failure as sent: its kind kept, a refusal's what too.
export const errorFrame = (id: number, e: unknown): Extract<FromServe, { id: number; error: string }> => ({
  id,
  error: String((e as Error)?.message ?? e),
  ...(e instanceof HostError && { kind: e.kind, ...(e.host && { host: e.host }) }),
  ...(e instanceof Refused && { what: e.what }),
})
export const REVOKED = { code: 4003, reason: 'this device was revoked' }
// devices.pair's answer: the code (shown once), when it expires, and this node's tailnet origin and owner (devices.ts node).
export type Issued = { code: string; expires: number; origin?: string; login?: string }

// serve ops a paired device may not send (remote.ts): devices and the remote panel (it pairs none); what is the Mac's own:
// its clipboard, editor, browser and forwards, its dock file, hosts, ssh config, archive dir, self update, the lost list;
// the dock's hub; a terminal. Opening one more means a case in remote.ts too.
export const REMOTE_DENIED_OPS: ReadonlySet<ToServe['op']> = new Set<ToServe['op']>([
  'devices.pair',
  'devices.list',
  'devices.revoke',
  'remote.status',
  'remote.set',
  'remote.move',
  'clip.files',
  'editor.open',
  'url.open',
  'url.forward',
  'url.unforward',
  'dock.get',
  'dock.set',
  'host.add',
  'host.rm',
  'host.enable',
  'ssh.aliases',
  'ssh.host.get',
  'ssh.host.set',
  'ssh.host.check',
  'ssh.host.check.cancel',
  'ssh.host.trust',
  'ssh.keys',
  'ssh.key.new',
  'ssh.key.login',
  'host.prep',
  'host.tailnet',
  'kit.setup',
  'archive.now',
  'archive.restore',
  'selfUpdate.check',
  'state.lost',
  'hub.check',
  'hub.set',
  'pty.open',
  'pty.input',
  'pty.resize',
  'pty.close',
])

export type ToServe =
  | { id: number; op: 'call'; host: string; method: string; params: unknown }
  // host.add deploys (log frames), then saves and connects; raw: its block, saved first (as ssh.host.set); user: into
  // ~/.ssh/config, marked as duckdock's.
  | { id: number; op: 'host.add'; alias: string; raw?: string; user?: boolean }
  | { id: number; op: 'host.rm'; alias: string }
  // A host off or back on (prefs.ts setHostOn): off kept in the prefs file, sent back as a loadout message. Result {}.
  | { id: number; op: 'host.enable'; alias: string; on: boolean }
  | { id: number; op: 'ssh.aliases' } // Result SshAlias[] (mock: made up).
  | { id: number; op: 'ssh.host.get'; alias: string } // Result SshHost
  // Writes the block into duckdock's ssh_config once ssh reads it; a connected host reconnects with it.
  | { id: number; op: 'ssh.host.set'; alias: string; raw: string }
  // Check connection, as check frames; raw: an unsaved block, checked from a temporary config. Result {ok}.
  | { id: number; op: 'ssh.host.check'; check: number; alias?: string; raw?: string } // check: carried by its frames
  // Adds the host key a failed check showed (its key) to known_hosts, while the host still offers it. Result {}.
  | { id: number; op: 'ssh.host.trust'; key: string; alias?: string; raw?: string }
  | { id: number; op: 'ssh.keys' } // Result SshKey[]: ~/.ssh's private keys, agent: loaded in ssh-agent
  | { id: number; op: 'ssh.key.new'; name: string } // A new ed25519 key at ~/.ssh/<name>. Result {path}.
  // The argv of a password login that adds key's .pub to the host's authorized_keys, for pty.open on local. Result {argv}.
  | { id: number; op: 'ssh.key.login'; key: string; alias?: string; raw?: string }
  // Prepare server: the terminal's argv (pty.open on local) that runs host-prep.sh on the host. Result {argv}.
  | { id: number; op: 'host.prep'; prep: Prep; alias?: string; raw?: string }
  | { id: number; op: 'host.tailnet'; alias: string } // Result {name}: the host's MagicDNS name, null: none
  // The setup kit of these picks: kit.toml and install.sh to show, data (base64) for kit.put. Result as setupKitFiles.
  | { id: number; op: 'kit.setup'; sel: SetupSelection; name: string }
  | { id: number; op: 'host.reconnect'; alias: string } // a known host that is down: connect now, not after the backoff
  // move.ts moveWorkspace from host `from` to `to`, progress as log frames. Result: MoveResult.
  | ({ id: number; op: 'workspace.move'; from: string; to: string } & MoveOpts)
  // move.ts copyChat from host `from` to `to`, progress as log frames. Result: CopyResult.
  | ({ id: number; op: 'chat.copy'; from: string; to: string } & CopyOpts)
  | {
      id: number
      op: 'pty.open'
      host: string
      argv: string[]
      cols: number
      rows: number
      relay?: boolean
      hidden?: boolean
    } // result {pty}
  // relay: an agent login whose URLs are asked about (openAsk; client/hostlogin.ts), a remote one going through the
  // host; argv is the bare login command. hidden: an install with no terminal (Client.hidden), its output as pty.data.
  // A webview can get only names on a Finder paste. Read local files only when those names still match.
  | ({ id: number; op: 'clip.files' } & ClipboardFiles)
  // Opens dir (or dir/file) in an editor on this machine; remote hosts over ssh. Result {argv, fallback}.
  // custom: template split on whitespace into argv (no shell); {dir}, {file} (dir/file, else dir) and
  // {host} are substituted inside each word.
  | {
      id: number
      op: 'editor.open'
      host: string
      dir: string
      file?: string
      editor?: 'code' | 'zed' | 'custom'
      template?: string
    }
  // http(s) only, in this machine's browser. Result {argv}. pty: through that login's host (openAsk); host (no pty):
  // through that remote host, a tunnel of its own (hostBrowse); no url with a remote host: a bare browser there.
  // Result {argv: []} for both.
  | { id: number; op: 'url.open'; url?: string; pty?: number; host?: string }
  // A host's port here, for the app's iframe of a view: local, the same; else forwarded (hostForward). Result {port, id?}:
  // id, a forward's, given back by url.unforward (its last ref closes it). Result {}.
  | { id: number; op: 'url.forward'; host: string; port: number; v6?: boolean }
  | { id: number; op: 'url.unforward'; forward: number }
  | ({ id: number; op: 'links.set' } & Links) // the keys given, into the prefs file; sent back as a loadout message
  // Writes client/prefs.ts's file, which the TUI shares.
  | { id: number; op: 'loadout.set'; loadout: Slot[] }
  // The update check ran now (client/self-update.ts). Result SelfUpdate | null, sent to every page as the loadout's update too.
  | { id: number; op: 'selfUpdate.check' }
  // A merge patch into dock.json (client/prefs.ts), the app layer: checked whole once merged, then sent to every
  // connected host (settings.dock). Result {dock, failed}: the layer saved, the hosts whose push failed. Denied to a device.
  // ifEmpty: a host's copy taken back (client/dock-take.ts), refused once the file has settings.
  | { id: number; op: 'dock.set'; patch: unknown; ifEmpty?: boolean }
  // dock.json as the settings forms show it (prefs.ts dockRead), sent again as a dock message on every change of the file.
  // Denied to a device.
  | { id: number; op: 'dock.get' }
  // A host's archive run now (client/archive-run.ts), on serve's disk; answered once it ends. Its status comes as archive
  // messages. Denied to a device.
  | { id: number; op: 'archive.now'; host: string }
  // from's archive restored onto to (archive-run.ts restore): answered once to's hostd took it and restarts.
  | { id: number; op: 'archive.restore'; from: string; to: string }
  // trackers.json (tickets.ts), on serve's machine. get and set answer a TrackersView: no secret leaves serve.
  // test: {user} the saved credentials sign in as.
  | { id: number; op: 'trackers.get' }
  | { id: number; op: 'trackers.set'; patch: TrackersPatch }
  | { id: number; op: 'trackers.test'; tracker: Tracker }
  | { id: number; op: 'tickets.list'; origin?: string; q?: string; refresh?: boolean } // TicketList
  | { id: number; op: 'ticket.view'; key: string; origin?: string; refresh?: boolean } // TicketView
  | ({ id: number } & TicketAct) // tickets.ts ticketAct: the only ticket writes here
  // state.db (client/state.ts; serve sends StateMsg): a page's journal batch (journal.ts; by: its id), answered after
  // COMMIT with {hi, revs} (the page's high-water, each draft's rev) or {busy: true} (try again shortly); a lost text by
  // id, {text} (null: dismissed).
  | { id: number; op: 'state.apply'; by: string; from: number; ops: Op[] }
  | { id: number; op: 'state.lost'; lost: number }
  // serve --remote's paired devices (devices.ts), on serve's machine; denied to a device: a device pairs or revokes none.
  // pair: a new code, replacing any pending one (Issued); list: Device[]; revoke: {}, its sockets close within 250 ms.
  | { id: number; op: 'devices.pair'; name: string }
  | { id: number; op: 'devices.list' }
  | { id: number; op: 'devices.revoke'; device: string }
  // The dock's hub (client/hub.ts), over serve's ssh; denied to a device. check: whether each other host can be a member of
  // hub, {members: {name, ok, why?}[]}; set: hub (null: none), {} once set up, else an error naming the members left out.
  | { id: number; op: 'hub.check'; hub: string }
  | { id: number; op: 'hub.set'; hub: string | null }
  // Remote access on serve's machine (remote-cli.ts): its RemoteStatus; set turns it on or off, then answers the same.
  | { id: number; op: 'remote.status' }
  | { id: number; op: 'remote.set'; on: boolean }
  // Where it runs (panel.ts): "local" or a host alias; checked, then moved (progress as log frames). Result Moved:
  // missing, what the target lacks (then nothing moved), else the status there.
  | { id: number; op: 'remote.move'; to: string }
  // serve --remote only (push.ts): the panel's VAPID public key {key}; this device's Web Push subscription (its
  // PushSubscription's endpoint and keys, base64url; lang: its phrase's), replacing an earlier one, {}; none, {}.
  | { id: number; op: 'push.key' }
  | { id: number; op: 'push.subscribe'; endpoint: string; p256dh: string; auth: string; lang: string }
  | { id: number; op: 'push.unsubscribe' }
  | { op: 'pty.input'; pty: number; data: string }
  | { op: 'pty.resize'; pty: number; cols: number; rows: number }
  | { op: 'pty.close'; pty: number }
  | { op: 'ssh.host.check.cancel'; check: number } // its UI is gone: the check's ssh is killed, it answers {ok: false}
  | { op: 'pong' } // the answer to serve's ping

export type FromServe =
  | { id: number; result: unknown }
  | { id: number; error: string; kind?: ErrorKind; what?: string; host?: string }
  | { type: 'refused'; op: string; error: string } // serve --remote: a frame without an id (pty.input/resize/close)
  // The host state (hostsFrame, handlers.ts): all hosts on connect and when one is added or removed, one host when it
  // changed whole, one row of a host. seq: one more each frame; a page that sees a gap reconnects for a snapshot.
  | { type: 'hosts'; seq: number; hosts: HostState[] }
  | { type: 'host'; seq: number; host: HostState }
  | { type: 'row'; seq: number; host: string; change: RowChange }
  | { type: 'event'; host: string; event: SessionEvent }
  | Extract<
      ClientUpdate,
      {
        type:
          | 'script'
          | 'scriptExit'
          | 'output'
          | 'pending'
          | 'live'
          | 'usage'
          | 'login'
          | 'view'
          | 'notice'
          | 'factory'
          | 'post'
          | 'channel'
          | 'kits'
          | 'hostOps'
          | 'load'
      }
    >
  // On connect and on every change of the file; absent: never set. browsers: those installed on serve's machine. version:
  // serve's VERSION; prefsFile: that file (Settings › About); update: a newer duckdock (self-update.ts), null: none.
  | {
      type: 'loadout'
      loadout?: Slot[]
      openLinks?: OpenLinks
      openGitLinks?: OpenLinks
      hostBrowser?: string
      browserProfile?: BrowserProfile
      labs?: Lab[]
      off?: string[] // the hosts turned off
      browsers?: { id: string; name: string }[]
      version?: string
      prefsFile?: string
      update?: SelfUpdate | null
    }
  | { type: 'openAsk'; host: string; pty: number; url: string }
  | ({ type: 'dock' } & DockRead) // dock.get's answer, on connect and on every change of dock.json
  // each host's archive (archive-run.ts), on connect and change; root: its dir on serve's disk
  | { type: 'archive'; hosts: Record<string, ArchiveStatus>; root: string }
  | StateMsg
  | { type: 'log'; text: string }
  | ({ type: 'check'; check: number } & CheckStep)
  | { type: 'pty.data'; pty: number; data: string } // base64
  | { type: 'pty.exit'; pty: number; code: number; reason?: 'overflow' } // overflow: serve ended it, the page fell behind
  // serve's and serve --remote's, to each page every ALIVE.pingMs: answer pong. A page with no pong for ALIVE.deadMs is
  // closed (with its PTYs and checks). Other frames don't count.
  | { type: 'ping' }
