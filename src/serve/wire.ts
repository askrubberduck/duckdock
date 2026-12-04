import type { CheckStep, SshKey } from '../client/deploy.ts'
import type { StateMsg } from '../client/journal.ts'
import type { Slot } from '../client/models.ts'
import type { BrowserProfile, DockRead, Lab, OpenLinks, PrefLang } from '../client/prefs.ts'
import type { Resolved } from '../client/sshconfig.ts'
// `duckdock serve` WebSocket messages (JSON text frames), shared by serve and the web UI.
// Requests with an id get exactly one {id, result} | {id, error}; pty.input/resize/close have no reply.
import type { ClientUpdate, HostState, Passthrough, RowChange, SelfUpdate } from '../client/types.ts'
import type { ArchiveStatus, Method } from '../protocol.ts'
import { type ErrorKind, HostError, type SessionEvent } from '../protocol.ts'
import type { ToServe } from '../serve-schema.ts'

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
// A PTY's output is the one binary frame: its pty id (u32, big-endian), then the raw bytes. No base64, no JSON.
export function ptyFrame(pty: number, b: Uint8Array) {
  const f = new Uint8Array(4 + b.length)
  new DataView(f.buffer).setUint32(0, pty)
  f.set(b, 4)
  return f
}
export const readPtyFrame = (f: Uint8Array) => ({
  pty: new DataView(f.buffer, f.byteOffset).getUint32(0),
  data: f.subarray(4),
})
// devices.pair's answer: the code (shown once), when it expires, and this node's tailnet origin and owner (devices.ts node).
export type Issued = { code: string; expires: number; origin?: string; login?: string }

// serve ops a paired device may not send (remote.ts): devices and the remote panel (it pairs none); what is the Mac's own:
// its clipboard, editor, browser and forwards, its dock file, hosts, ssh config, archive dir, self update, the lost list;
// the dock's hub; a terminal (but REMOTE_TERM). Opening one more means a case in remote.ts too.
export const REMOTE_DENIED_OPS: ReadonlySet<ToServe['op']> = new Set<ToServe['op']>([
  'devices.pair',
  'devices.list',
  'devices.revoke',
  'devices.term',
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

// Of the denied ops and methods, those a device gets while its terminals are on (devices.ts term).
export const REMOTE_TERM: ReadonlySet<string> = new Set<ToServe['op'] | Method>([
  'pty.open',
  'pty.input',
  'pty.resize',
  'pty.close',
  'term.kill',
])

// A page's frames: toServe (serve-schema.ts), parsed once where serve reads them.
export type { ToServe }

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
  | Extract<ClientUpdate, { type: Passthrough }>
  // On connect and on every change of the file; absent: never set. browsers: those installed on serve's machine. version:
  // serve's VERSION; prefsFile: that file (Settings › About); update: a newer duckdock (self-update.ts), null: none.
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
      update?: SelfUpdate | null
      term?: boolean // serve --remote's: this device may open terminals
    }
  | { type: 'openAsk'; host: string; pty: number; url: string }
  | ({ type: 'dock' } & DockRead) // dock.get's answer, on connect and on every change of dock.json
  // each host's archive (archive-run.ts), on connect and change; root: its dir on serve's disk
  | { type: 'archive'; hosts: Record<string, ArchiveStatus>; root: string }
  | StateMsg
  | { type: 'log'; text: string }
  | ({ type: 'check'; check: number } & CheckStep)
  // a duckdock terminal's size, set by another client (by) or this one
  | { type: 'pty.size'; pty: number; cols: number; rows: number; by?: string }
  | { type: 'pty.exit'; pty: number; code: number; reason?: 'overflow'; why?: string } // overflow: serve ended it, the page fell behind
  // serve's and serve --remote's, to each page every ALIVE.pingMs: answer pong. A page with no pong for ALIVE.deadMs is
  // closed (with its PTYs and checks). Other frames don't count.
  | { type: 'ping' }
