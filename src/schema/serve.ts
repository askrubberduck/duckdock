// A page's frames to `duckdock serve` (serve/wire.ts re-exports the type), parsed once where serve and serve --remote
// read them (serve/handlers.ts readFrame). Not for the app bundle (zod): the app imports the type alone.
import { z } from 'zod'

import { KIT_AGENTS, PLUGIN_AGENTS } from '../agents.ts'
import { PREP_STEPS } from '../client/hosts/prep.ts'
import type { Op } from '../client/journal.ts'
import { validOp } from '../client/journal.ts'
import { BROWSER_PROFILES, OPEN_LINKS, PREF_LANGS } from '../client/look.ts'
import type { CopyOpts, MoveChatOpts, MoveOpts } from '../client/move.ts'
import { type Links, remoteHostOk, remotePortOk, WAYS } from '../client/prefs.ts'
import { SETUP_ITEMS, type SetupId, type SetupSelection } from '../kits/setup-kit.ts'
import { isHttpsOrigin, isRelayOrigin, panelPortOk } from '../lib/https-origin.ts'
import { LABS } from '../lib/labs.ts'
import { BROWSER_IDS, type Method } from '../protocol.ts'
import type { Prep } from '../serve/prep.ts'
import { clipboardFiles, loadout } from './client.ts'
import { PARAMS, projectId, sessionId, ticketActs, workspaceId } from './params/params.ts'
import { SCREEN_PARAMS, screenInput } from './params/screen.ts'
import { limit } from './relay.ts'
import { bool, isStr, oneOf, rule, str, tracker, trackersPatch } from './settings.ts'

const num = z.number({ error: 'a number' }),
  int = rule<number>('an integer', Number.isInteger),
  size = rule<number>('a positive integer', (v) => Number.isInteger(v) && Number(v) > 0), // a terminal's cols or rows
  // pty.open's: 0 too, as a hidden one sends (no terminal)
  openSize = rule<number>('an integer of 0 or more', (v) => Number.isInteger(v) && Number(v) >= 0),
  opt = { alias: str.optional(), raw: str.optional() } // a saved host's alias, or an unsaved block
const setupId = rule<SetupId>('a setup item', (v) => isStr(v) && Object.hasOwn(SETUP_ITEMS, v))
const setupSelection = z.object({
  items: z.array(setupId).readonly(),
  head: z
    .object({ title: str.optional(), description: str.optional(), agents: z.array(oneOf(KIT_AGENTS)).optional() })
    .optional(),
  plugins: z
    .array(z.object({ agent: oneOf(PLUGIN_AGENTS), name: str, marketplace: str, source: str.optional() }))
    .readonly()
    .optional(),
  commands: z.partialRecord(setupId, z.object({ install: str.optional(), setup: str.optional() })).optional(),
}) satisfies z.ZodType<SetupSelection>
const prep = z.object({
  steps: z.array(oneOf(PREP_STEPS)),
  user: str.optional(),
  sudo: oneOf(['nopass', 'pass', 'keep']).optional(),
  loginServer: str.optional(),
  tsHostname: str.optional(),
  key: str.optional(),
  kit: z.object({ items: z.array(setupId).readonly(), sudo: bool.optional() }).optional(),
  authKey: str.optional(),
}) satisfies z.ZodType<Prep>
const moveOpts = z.object({
  workspace: workspaceId,
  project: projectId,
  task: z.literal(true).optional(),
  chats: bool.optional(),
  onDiverged: oneOf(['overwrite', 'rename']).optional(),
}) satisfies z.ZodType<MoveOpts>
const moveChatOpts = z.object({ session: sessionId, project: projectId }) satisfies z.ZodType<MoveChatOpts>
const copyOpts = z.object({
  workspace: workspaceId,
  session: sessionId,
  seq: num,
  project: projectId,
}) satisfies z.ZodType<CopyOpts>
const links = z.object({
  lang: oneOf(PREF_LANGS).optional(),
  openLinks: oneOf(OPEN_LINKS).optional(),
  openGitLinks: oneOf(OPEN_LINKS).optional(),
  hostBrowser: oneOf<readonly string[]>(BROWSER_IDS).optional(),
  browserProfile: oneOf(BROWSER_PROFILES).optional(),
  labs: z.array(oneOf(LABS)).optional(),
}) satisfies z.ZodType<Links>

// prefs.json's remotePort, remoteHost, remoteProxy, remoteDirect, remoteAnywhere and remoteRelay (serve/remote/cli.ts setAddr): remote.addr's, and
// `duckdock remote addr`'s stdin.
// An origin as a browser sends it (a trailing / dropped on save); null: the key dropped.
const httpsOrigin = rule<string>(
  'https://host or https://host:port, lowercase, without a path',
  (v) => isStr(v) && isHttpsOrigin(v),
)
const panelPort = rule<number>('an integer from 1 to 65535', (v) => remotePortOk(v) && v > 0)
export const remoteAddr = z.object({
  port: rule<number>('an integer from 1024 to 65535', panelPortOk).nullable().optional(),
  host: rule<string>('an IPv4 or IPv6 address', (v) => isStr(v) && remoteHostOk(v))
    .nullable()
    .optional(),
  proxy: httpsOrigin.nullable().optional(),
  direct: bool.optional(),
  anywhere: bool.optional(),
  relay: rule<string>('an https origin of at most 60 characters', (v) => isStr(v) && isRelayOrigin(v))
    .nullable()
    .optional(),
})
export type RemoteAddr = z.infer<typeof remoteAddr>

// Remote access's status (serve/remote/cli.ts remoteStatus), parsed where it comes from a panel on a host (panel.ts): it
// names a path to copy. Cause kinds as serve/remote/cli.ts says them.
const remoteCause = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('stopped'), log: str }),
  z.object({ kind: z.literal('udp'), port: panelPort }),
  z.object({ kind: z.literal('port'), port: panelPort }),
])
export type RemoteCause = z.infer<typeof remoteCause>
// What the panel could not make sure of about a way that serves, asked from its own machine: a phone may get there still.
const remoteDoubt = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('checking') }),
  z.object({ kind: z.literal('silent') }),
  z.object({ kind: z.literal('other'), text: str }),
])
export type RemoteDoubt = z.infer<typeof remoteDoubt>
// Why no phone gets here from another network (serve/remote/relay.ts), while the way itself serves. checking: the service was
// asked just now; silent: no word from it; udp: this network lets no UDP out; limit: the traffic is used up.
const relayTrouble = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('checking') }),
  z.object({ kind: z.literal('silent') }),
  z.object({ kind: z.literal('udp') }),
  z.object({ kind: z.literal('limit'), limit }),
])
export type RelayTrouble = z.infer<typeof relayTrouble>
// What `serve --rtc` prints for serve --remote after its first line.
export const rtcSays = z.object({ relay: relayTrouble.nullable() })
// A way's state file (serve/remote/way-state.ts). busy: another program has its port.
export const wayState = z.object({
  pid: z.number(),
  busy: z.literal(true).optional(),
  doubt: remoteDoubt.optional(),
  relay: relayTrouble.optional(),
})
export type WayState = z.infer<typeof wayState>
const way = z.enum(WAYS)
export const remoteStatus = z.object({
  on: bool,
  running: bool,
  port: panelPort,
  own: z.object({
    port: panelPort.optional(),
    host: str.optional(),
    proxy: str.optional(),
    anywhere: bool.optional(), // before 0.16.0: absent
    relay: str.optional(),
  }),
  why: str.optional(),
  cause: remoteCause.optional(),
  at: str.optional(),
  // Every one, on or not.
  ways: z.array(
    z.object({
      way,
      on: bool,
      origin: str.optional(),
      why: str.optional(),
      cause: remoteCause.optional(),
      doubt: remoteDoubt.optional(),
      relay: relayTrouble.optional(),
    }),
  ),
})
export type RemoteStatus = z.infer<typeof remoteStatus>

// A page's first messages to `serve --rtc` (serve/remote/rtc.ts), before the panel's socket. who: whether its token still pairs.
// open's z: the page reads compressed messages (serve/remote/rtc-wire.ts Z); absent: a browser that cannot.
const token = rule<string>('a device token', (v) => isStr(v) && /^[0-9a-f]{64}$/.test(v))
// POST /pair, by any way. name: what the device calls itself (app/hosts/pair.tsx deviceName).
export const deviceName = rule<string>('1 to 64 characters', (v) => isStr(v) && !!v.trim() && v.length <= 64)
export const pairAsk = z.object({ code: str, name: deviceName.optional() })
// POST /call, from `serve --rtc`: whether the panel knows the phone that made this HMAC (serve/remote/relay-wire.ts callMac).
export const callAsk = z.object({ mac: str, fresh: bool, host: str, room: str, challenge: str })
export const rtcAsk = z.discriminatedUnion('op', [
  z.object({ op: z.literal('who'), token: token.optional() }),
  z.object({ op: z.literal('pair'), ...pairAsk.shape }),
  z.object({ op: z.literal('open'), token, z: bool.optional() }),
])
export type RtcAsk = z.infer<typeof rtcAsk>

const method = str.refine((m): m is Method => Object.hasOwn(PARAMS, m), { error: 'a known method' })
const req = <const O extends string, S extends z.ZodRawShape>(op: O, shape: S) =>
  z.object({ op: z.literal(op), ...shape })
const notify = z.object({ approval: bool, turn: bool, error: bool })
export type PushKinds = z.infer<typeof notify>
// Requests: each gets exactly one {id, result} | {id, error}.
const request = z.discriminatedUnion(
  'op',
  [
    req('call', { host: str, method: method, params: z.unknown().optional() }),
    // host.add deploys (log frames), then saves and connects; raw: its block, saved first (as ssh.host.set); user: into
    // ~/.ssh/config, marked as duckdock's.
    req('host.add', { alias: str, raw: str.optional(), user: bool.optional() }),
    req('host.rm', { alias: str }),
    // A host off or back on (prefs.ts setHostOn): off kept in the prefs file, sent back as a loadout message. Result {}.
    req('host.enable', { alias: str, on: bool }),
    req('ssh.aliases', {}), // Result SshAlias[] (mock: made up).
    req('ssh.host.get', { alias: str }), // Result SshHost
    // Writes the block into duckdock's ssh_config once ssh reads it; a connected host reconnects with it.
    req('ssh.host.set', { alias: str, raw: str }),
    // Check connection, as check frames; raw: an unsaved block, checked from a temporary config. Result {ok}.
    req('ssh.host.check', { check: num, ...opt }), // check: carried by its frames
    // Adds the host key a failed check showed (its key) to known_hosts, while the host still offers it. Result {}.
    req('ssh.host.trust', { key: str, ...opt }),
    req('ssh.keys', {}), // Result SshKey[]: ~/.ssh's private keys, agent: loaded in ssh-agent
    req('ssh.key.new', { name: str }), // A new ed25519 key at ~/.ssh/<name>. Result {path}.
    // The argv of a password login that adds key's .pub to the host's authorized_keys, for pty.open on local. Result {argv}.
    req('ssh.key.login', { key: str, ...opt }),
    // Prepare server: the terminal's argv (pty.open on local) that runs client/hosts/prep.sh on the host. Result {argv}.
    req('host.prep', { prep, ...opt }),
    req('host.tailnet', { alias: str }), // Result {name}: the host's MagicDNS name, null: none
    // The kit.toml of these picks, to show. Result {toml}.
    req('kit.setup', { sel: setupSelection, name: str }),
    req('host.reconnect', { alias: str }), // a known host that is down: connect now, not after the backoff
    // move.ts moveWorkspace from host `from` to `to`, progress as log frames. Result: MoveResult.
    req('workspace.move', { from: str, to: str, ...moveOpts.shape }),
    // move.ts moveChat from host `from` to `to`, progress as log frames. Result: MoveChatResult.
    req('chat.move', { from: str, to: str, ...moveChatOpts.shape }),
    // move.ts copyChat from host `from` to `to`, progress as log frames. Result: CopyResult.
    req('chat.copy', { from: str, to: str, ...copyOpts.shape }),
    // result {pty}
    // relay: an agent login whose URLs are asked about (openAsk; client/hosts/login.ts), a remote one going through the
    // host; argv is the bare login command. hidden: an install with no terminal (Client.hidden), its output as binary pty frames (wire.ts ptyFrame).
    req('pty.open', {
      host: str,
      argv: z.array(str),
      cols: openSize,
      rows: openSize,
      relay: bool.optional(),
      hidden: bool.optional(),
    }),
    // A look at a workspace's screen. Result {screen}: its stream comes as binary frames of that number (wire.ts ptyFrame).
    req('screen.open', { host: str, ...SCREEN_PARAMS['screen.attach'].shape }),
    // A webview can get only names on a Finder paste. Read local files only when those names still match.
    req('clip.files', clipboardFiles.shape),
    // Opens dir (or dir/file) in an editor on this machine; remote hosts over ssh. Result {argv, fallback}.
    // custom: template split on whitespace into argv (no shell); {dir}, {file} (dir/file, else dir) and
    // {host} are substituted inside each word.
    req('editor.open', {
      host: str,
      dir: str,
      file: str.optional(),
      editor: oneOf(['code', 'zed', 'custom']).optional(),
      template: str.optional(),
    }),
    // http(s) only, in this machine's browser. Result {argv}. pty: through that login's host (openAsk); host (no pty):
    // through that remote host, a tunnel of its own (hostBrowse); no url with a remote host: a bare browser there.
    // Result {argv: []} for both.
    req('url.open', { url: str.optional(), pty: num.optional(), host: str.optional() }),
    // An HTML file's page with its scripts and the files of its folder (serve/html-page.ts), at this machine's loopback.
    // Result {url}. Denied to a device.
    req('html.open', { host: str, ws: workspaceId, path: str }),
    // A host's port here, for the app's iframe of a view: local, the same; else forwarded (hostForward). Result {port, id?}:
    // id, a forward's, given back by url.unforward (its last ref closes it). Result {}.
    req('url.forward', { host: str, port: int, v6: bool.optional() }),
    req('url.unforward', { forward: num }),
    req('links.set', links.shape), // the keys given, into the prefs file; sent back as a loadout message
    // Writes client/prefs.ts's file, which the TUI shares.
    req('loadout.set', { loadout }),
    // The update check ran now (client/installs/self-update.ts). Result SelfUpdate | null, sent to every page as the loadout's update too.
    req('selfUpdate.check', {}),
    // A merge patch into dock.json (client/prefs.ts), the app layer: checked whole once merged, then sent to every
    // connected host (settings.dock). Result {dock, failed}: the layer saved, the hosts whose push failed. Denied to a device.
    // ifEmpty: a host's copy taken back (client/dock-take.ts), refused once the file has settings.
    req('dock.set', { patch: z.unknown(), ifEmpty: bool.optional() }),
    // dock.json as the settings forms show it (prefs.ts dockRead), sent again as a dock message on every change of the file.
    // Denied to a device.
    req('dock.get', {}),
    // A host's archive run now (client/archive/run.ts), on serve's disk; answered once it ends. Its status comes as archive
    // messages. Denied to a device.
    req('archive.now', { host: str }),
    // from's archive restored onto to (client/archive/run.ts restore): answered once to's hostd took it and restarts.
    req('archive.restore', { from: str, to: str }),
    // trackers.json (trackers/tickets.ts), on serve's machine. get and set answer a TrackersView: no secret leaves serve.
    // test: {user} the saved credentials sign in as.
    req('trackers.get', {}),
    req('trackers.set', { patch: trackersPatch }),
    req('trackers.test', { tracker }),
    req('tickets.list', { origin: str.optional(), q: str.optional(), refresh: bool.optional() }), // TicketList
    req('ticket.view', { tracker: tracker.optional(), key: str, origin: str.optional(), refresh: bool.optional() }), // TicketView
    ticketActs, // trackers/acts.ts ticketAct: the only ticket writes here
    // state.db (client/state.ts; serve sends StateMsg): a page's journal batch (journal.ts; by: its id), answered after
    // COMMIT with {hi, revs} (the page's high-water, each draft's rev) or {busy: true} (try again shortly); a lost text by
    // id, {text} (null: dismissed).
    req('state.apply', {
      by: str,
      from: rule<number>('a positive integer', (v) => Number.isSafeInteger(v) && Number(v) >= 1),
      ops: z.array(z.custom<Op>(validOp)),
    }),
    req('state.lost', { lost: int }),
    // serve --remote's paired devices (devices.ts), on serve's machine; denied to a device: a device pairs or revokes none.
    // pair: a new code, replacing any pending one (Issued), for one way (absent: the first on); list: Device[]; revoke: {}, its sockets close within 250 ms.
    // term: whether it may open terminals, {}; off closes its open ones within 250 ms.
    req('devices.pair', { way: way.optional() }),
    req('devices.list', {}),
    req('devices.rename', { device: str, name: deviceName }),
    req('devices.revoke', { device: str }),
    req('devices.term', { device: str, on: bool }),
    req('devices.screen', { device: str, on: bool }),
    // The dock's hub (client/hub.ts), over serve's ssh; denied to a device. check: whether each other host can be a member of
    // hub, {members: {name, ok, why?}[]}; set: hub (null: none; own and behind: moveHub's, as confirmed), {} once set up, else an error naming the members left out.
    req('hub.check', { hub: str }),
    req('hub.set', { hub: str.nullable(), own: bool.optional(), behind: bool.optional() }),
    // Remote access on serve's machine (serve/remote/cli.ts): its RemoteStatus; set turns it on or off, then answers the same.
    req('remote.status', {}),
    req('remote.set', { on: bool }),
    // Its port, domain, external IP and direct access in that machine's prefs (remoteAddr), then the same status. Denied to
    // a device.
    req('remote.addr', remoteAddr.shape),
    // Where it runs (panel.ts): "local" or a host alias; checked, then moved (progress as log frames). Result Moved:
    // missing, what the target lacks (then nothing moved), else the status there.
    req('remote.move', { to: str }),
    // This page has the human: the desktop's, input in its window (client/here.ts); a device's, visible (serve/remote/push.ts). {}.
    req('here', { on: bool }),
    // serve --remote only (serve/remote/push.ts): the panel's VAPID public key {key}; this device's Web Push subscription (its
    // PushSubscription's endpoint and keys, base64url; lang: its phrase's; notify: what it wants), replacing an earlier
    // one, {}; none, {}.
    req('push.key', {}),
    req('push.subscribe', { endpoint: str, p256dh: str, auth: str, lang: str, notify }),
    req('push.unsubscribe', {}),
  ],
  { error: 'a serve op' },
)
// Frames without an id: no reply. Strict: one with an id is no signal.
const sig = <const O extends string, S extends z.ZodRawShape>(op: O, shape: S) =>
  z.strictObject({ op: z.literal(op), ...shape })
const signal = z.discriminatedUnion(
  'op',
  [
    sig('pty.input', { pty: num, data: str }),
    sig('pty.resize', { pty: num, cols: size, rows: size }),
    sig('pty.close', { pty: num }),
    sig('screen.input', { screen: num, input: screenInput }),
    sig('screen.close', { screen: num }),
    sig('ssh.host.check.cancel', { check: num }), // its UI is gone: the check's ssh is killed, it answers {ok: false}
    sig('pong', {}), // the answer to serve's ping
  ],
  { error: 'a serve op' },
)
// signal first: a failed request's issues are the last, the ones parse names.
export const toServe = z.union([signal, z.intersection(z.object({ id: num }), request)])
export type ToServe = z.infer<typeof toServe>
// A request op of toServe's (ticket acts too): serve --remote refuses any other.
export const requestOp = (op: string) => request._zod.propValues.op?.has(op) === true
