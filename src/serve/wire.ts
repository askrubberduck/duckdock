// `duckdock serve` WebSocket messages (JSON text frames), shared by serve and the web UI.
// Requests with an id get exactly one {id, result} | {id, error}; pty.input/resize/close have no reply.
import type { CheckStep, SshKey } from '../client/hosts/deploy.ts'
import type { StateMsg } from '../client/journal.ts'
import type { ClientUpdate, HostState, Passthrough, RowChange } from '../client/types.ts'
import type { Resolved } from '../lib/sshconfig.ts'
import type { Method } from '../protocol.ts'
import { type ErrorKind, HostError, type SessionEvent } from '../protocol.ts'
import type { ToServe } from '../schema/serve.ts'

// ssh.aliases: duckdock's own blocks (own) and ~/.ssh/config's aliases, as `ssh -G` resolves them; added: a host already.
export type SshAlias = { alias: string; own: boolean; added: boolean } & Partial<Resolved>
// ssh.host.get: the alias's block (lib/sshconfig.ts); not own: built from what ssh resolves, for a read-only view.
export type SshHost = { raw: string; own: boolean; bin?: string }
export type { SshKey }

// `serve --remote` (remote/remote.ts): a paired device's socket refuses REMOTE_DENIED_OPS, and a call of REMOTE_DENIED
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
// A PTY's output or a screen's stream (protocol/screen.ts) is a binary frame: its id (u32, big-endian; one count for
// both), then the raw bytes. No base64, no JSON.
// LOSSY, in its id: a delta of a screen, whole, which may get lost on the way (protocol/rtc-wire.ts SCREEN_CHANNEL).
const LOSSY = 0x80000000
export const isLossy = (f: Uint8Array) => f[0]! >= 0x80
export function ptyFrame(pty: number, b: Uint8Array, lossy = false) {
  const f = new Uint8Array(4 + b.length)
  new DataView(f.buffer).setUint32(0, lossy ? pty + LOSSY : pty)
  f.set(b, 4)
  return f
}
export const readPtyFrame = (f: Uint8Array) => ({
  pty: new DataView(f.buffer, f.byteOffset).getUint32(0) % LOSSY,
  data: f.subarray(4),
})
// devices.pair's answer: the code (shown once), when it expires, its way's origin (remote/front.ts address) and link, what
// the QR carries (absent: not known yet).
export type Issued = { code: string; expires: number; origin?: string; link?: string }

// serve ops a paired device may not send (remote/remote.ts): devices and the remote panel (it pairs none); what is the Mac's own:
// its clipboard, editor, browser and forwards, its dock file, hosts, ssh config, archive dir, self update, the lost list;
// the dock's hub; a workspace's screen (but REMOTE_SCREEN); a terminal (but REMOTE_TERM). Opening one more means a case in remote/remote.ts too.
export const REMOTE_DENIED_OPS: ReadonlySet<ToServe['op']> = new Set<ToServe['op']>([
  'devices.pair',
  'devices.list',
  'devices.rename',
  'devices.revoke',
  'devices.term',
  'devices.screen',
  'remote.status',
  'remote.addr',
  'remote.set',
  'remote.move',
  'clip.files',
  'editor.open',
  'url.open',
  'html.open',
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
  'screen.open',
  'screen.input',
  'screen.close',
])

// Of the denied ops and methods, those a device gets while its terminals are on (remote/devices.ts term).
export const REMOTE_TERM: ReadonlySet<string> = new Set<ToServe['op'] | Method>([
  'pty.open',
  'pty.input',
  'pty.resize',
  'pty.close',
  'term.open',
  'term.kill',
  'term.rename',
  'term.move',
  'term.give',
])

// The same while its screens are on (remote/devices.ts screen).
export const REMOTE_SCREEN: ReadonlySet<string> = new Set<ToServe['op'] | Method>([
  'screen.open',
  'screen.input',
  'screen.close',
  'screen.devices',
])

// A page's frames: toServe (schema/serve.ts), parsed once where serve reads them.
export type { ToServe }

export type FromServe =
  | { id: number; result: unknown }
  | { id: number; error: string; kind?: ErrorKind; what?: string; host?: string }
  | { type: 'refused'; op: string; error: string } // serve --remote: a frame without an id (pty.*, screen.*)
  // The host state (hostsFrame, handlers.ts): all hosts on connect and when one is added or removed, one host when it
  // changed whole, one row of a host. seq: one more each frame; a page that sees a gap reconnects for a snapshot.
  | { type: 'hosts'; seq: number; hosts: HostState[] }
  | { type: 'host'; seq: number; host: HostState }
  | { type: 'row'; seq: number; host: string; change: RowChange }
  | { type: 'event'; host: string; event: SessionEvent }
  | Extract<ClientUpdate, { type: Passthrough }>
  // loadout (client/types.ts): on connect and on every change of the file; absent: never set. browsers: those installed on
  // serve's machine. version: serve's VERSION; prefsFile: that file (Settings › About); update: a newer duckdock
  // (client/installs/self-update.ts), null: none. dock: dock.get's answer, on connect and on every change of dock.json. archive: each
  // host's archive (client/archive/run.ts), on connect and change; root: its dir on serve's disk.
  | Extract<ClientUpdate, { type: 'loadout' | 'openAsk' | 'dock' | 'archive' }>
  | StateMsg
  | { type: 'log'; text: string }
  | ({ type: 'check'; check: number } & CheckStep)
  // a duckdock terminal's size, set by another client (by) or this one
  | { type: 'pty.size'; pty: number; cols: number; rows: number; by?: string }
  | { type: 'pty.exit'; pty: number; code: number; reason?: 'overflow'; why?: string } // overflow: serve ended it, the page fell behind
  | { type: 'screen.exit'; screen: number } // its stream ended: the page may open it again
  // serve's and serve --remote's, to each page every ALIVE.pingMs: answer pong. A page with no pong for ALIVE.deadMs is
  // closed (with its PTYs and checks). Other frames don't count.
  | { type: 'ping' }
