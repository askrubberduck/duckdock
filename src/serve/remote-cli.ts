// `duckdock remote`: pair, list and revoke the devices of `serve --remote` (devices.ts), read their journal, and turn
// remote access on or off: its service (a LaunchAgent on macOS, a systemd user unit on Linux) running, with its own
// tailnet node (tsnode.ts) and `tailscale serve` there in front, or neither (setRemote, also Settings › Remote access and the
// TUI's /devices). export, take and forget move the panel between machines (panel.ts, which runs them on a host over
// ssh with --json answers). Under DUCKDOCK_MOCK only the service file: no launchctl, systemctl or tailscaled.
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import { PREFS, dockCopied, dockCopyMark, readRemote, type WayId, WAYS, writePrefs } from '../client/prefs.ts'
import { self } from '../hostd/bridge.ts'
import { configHome } from '../hostd/proc.ts'
import { VERSION } from '../protocol.ts'
import { type RemoteAddr, remoteAddr, type RemoteStatus } from '../serve-schema.ts'
import { parse } from '../settings-schema.ts'
import { TRACKERS } from '../tickets-shared.ts'
import { createTickets, type Trackers } from '../tickets.ts'
import { CODE_MS, openDevices } from './devices.ts'
import { doubtWhy } from './front-proxy.ts'
import { allFronts, fronts, type Why } from './front.ts'
import { dropVapid, keepVapid, vapidSecret } from './push.ts'
import type { Issued } from './wire.ts'

const LABEL = 'dev.askrubberduck.duckdock.remote'
const UNIT = 'duckdock-remote.service'
const LINUX = process.platform === 'linux'
const argv = () => [...self(), 'serve', '--remote']
const LOG = () => join(dirname(PREFS), 'remote.log')
// The build the running panel started as (remote.ts writes it): another than this one's, setRemote(true) restarts it.
export const BUILT = () => join(dirname(PREFS), 'remote.build')
// Under DUCKDOCK_MOCK beside the mock prefs: a mock toggle must never touch the real agent.
export const plistPath = () =>
  join(process.env.DUCKDOCK_MOCK ? dirname(PREFS) : join(homedir(), 'Library/LaunchAgents'), `${LABEL}.plist`)
export const unitPath = () =>
  join(process.env.DUCKDOCK_MOCK ? dirname(PREFS) : join(configHome(), 'systemd/user'), UNIT)
const servicePath = () => (LINUX ? unitPath() : plistPath())
const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
// Started by launchd as the user, kept alive; its log beside the prefs. Interactive, not Background: the panel
// may start hostd, and hostd and its agents then run in the panel's class (seen in ps: priority 4), short of CPU and disk.
function plist() {
  const log = LOG()
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${argv()
  .map((a) => `    <string>${xml(a)}</string>`)
  .join('\n')}
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`
}
// The same under systemd --user: started with the user's manager (lingering keeps it past logout), restarted if it dies.
const sd = (s: string) => `"${s.replace(/[\\"]/g, '\\$&').replace(/%/g, '%%')}"`
function unit() {
  const log = LOG().replace(/%/g, '%%')
  return `[Unit]
Description=duckdock remote panel (serve --remote)

[Service]
ExecStart=${argv().map(sd).join(' ')}
Restart=always
RestartSec=2
StandardOutput=append:${log}
StandardError=append:${log}

[Install]
WantedBy=default.target
`
}

// Remote access as Settings › Remote access shows it (RemoteStatus, serve-schema.ts): on, its service file written;
// running, launchd or systemd runs it; why, the reason it serves no phone while on (not running, its node not signed in
// or not approved, not ready, no HTTPS certificates, tailscale serve not in front), in English for the CLI; cause, the
// same as a kind both UIs translate (look.ts panelDown, wayDown; a panel before 0.10.0 sends why alone): stopped (log: its log
// file), login, approval (name: the node's), node (text: its state or tailscale's answer), https, serve (port: the one
// tailscale serve must proxy to), udp and port (port: taken by another program), address (the proxy's is not set); login, the node's sign-in link while it waits for one; at, the machine it runs on
// (panel.ts: "local" or a host alias); ways, each way (front.ts) with its own origin, why, cause and login, and doubt (the proxy's address not seen to lead here). The flat why and
// cause are the panel's own (stopped); a panel before 0.12.0 has all four flat, the tailnet's. port and origin: the ones in use; own: the prefs' own (setAddr), absent: not set.
export type { RemoteCause, RemoteStatus } from '../serve-schema.ts'
const gui = () => `gui/${process.getuid?.() ?? 0}`
const spawn = (argv: string[]) => {
  const r = Bun.spawnSync(argv, { stdout: 'pipe', stderr: 'pipe', timeout: 10_000 })
  return { ok: r.exitCode === 0, out: `${r.stdout.toString()}${r.stderr.toString()}`.trim() }
}
const launchctl = (...args: string[]) => spawn(['launchctl', ...args])
const systemctl = (...args: string[]) => spawn(['systemctl', '--user', ...args])
const restart = () => (LINUX ? systemctl('restart', UNIT) : launchctl('kickstart', '-k', `${gui()}/${LABEL}`))
function running() {
  if (LINUX) return systemctl('is-active', UNIT).out === 'active'
  const agent = launchctl('print', `${gui()}/${LABEL}`)
  return agent.ok && /\bstate = running\b/.test(agent.out)
}
const stoppedWhy = (log: string): Why => ({ why: `not running: see ${log}`, cause: { kind: 'stopped', log } })
// The service file is this config's when it names this config's log (plist, unit): a client with another config (a
// test's XDG_CONFIG_HOME) sees it off, and so never stops it.
const ours = () => {
  try {
    return readFileSync(servicePath(), 'utf8').includes(LINUX ? LOG().replace(/%/g, '%%') : xml(LOG()))
  } catch {
    return false
  }
}
export function remoteStatus(): RemoteStatus {
  const on = ours(),
    r = readRemote(),
    { port } = r,
    own = { origin: r.origin, port: r.ownPort, host: r.host, proxy: r.proxy, proxyPort: r.ownProxyPort },
    up = on && (!!process.env.DUCKDOCK_MOCK || running()),
    ways = allFronts().map((f) => {
      const live = r.ways.includes(f.id)
      return {
        way: f.id,
        on: live,
        ...(live && { origin: f.address().origin }),
        ...(f.id === 'proxy' && { port: r.proxyPort }),
        ...(live && up && !process.env.DUCKDOCK_MOCK && f.status(port)),
      }
    }),
    base = { on, running: up, port, own, ways }
  return on && !up ? { ...base, ...stoppedWhy(LOG()) } : base
}
// On: the service file (this binary's), started, and restarted when it named another binary or the panel runs another
// build than this one (an update, the app moved, a build deleted: never left serving old code). serve --remote then
// starts the node and puts tailscale serve in front. Off: stopped, the file gone, and the node with it.
export async function setRemote(on: boolean): Promise<RemoteStatus> {
  const f = servicePath(),
    mock = !!process.env.DUCKDOCK_MOCK
  if (on) {
    const text = LINUX ? unit() : plist()
    let was: string | undefined, built: string | undefined
    try {
      was = readFileSync(f, 'utf8')
    } catch {}
    try {
      built = readFileSync(BUILT(), 'utf8').trim()
    } catch {}
    mkdirSync(dirname(f), { recursive: true })
    if (was !== text) writeFileSync(f, text)
    const stale = was !== text || built !== VERSION
    if (!mock && LINUX) {
      const active = systemctl('is-active', UNIT).out === 'active' // started just now: already this build
      systemctl('daemon-reload')
      const r = systemctl('enable', '--now', UNIT)
      if (!r.ok) throw new Error(`systemctl --user enable --now ${UNIT}: ${r.out}`)
      if (active && stale) restart()
    } else if (!mock) {
      const loaded = launchctl('print', `${gui()}/${LABEL}`).ok
      if (loaded && was !== text) launchctl('bootout', `${gui()}/${LABEL}`) // its arguments are read at bootstrap only
      else if (loaded && stale) restart()
      if (!loaded || was !== text) {
        // bootout returns before the job is gone: bootstrap fails (EIO) until it is.
        let r = launchctl('bootstrap', gui(), f)
        for (const end = Date.now() + 10_000; !r.ok && Date.now() < end; r = launchctl('bootstrap', gui(), f))
          await Bun.sleep(250)
        if (!r.ok) throw new Error(`launchctl bootstrap: ${r.out}`)
      }
    }
  } else {
    if (!mock) {
      if (LINUX) systemctl('disable', '--now', UNIT)
      else launchctl('bootout', `${gui()}/${LABEL}`) // not loaded: nothing to do
    }
    for (const f of allFronts()) await f.end() // the service's group took it already, unless it was left by a panel that died
    rmSync(f, { force: true })
    if (!mock && LINUX) systemctl('daemon-reload')
  }
  return remoteStatus()
}
// The panel's address and port in the prefs: only the keys given, null drops one. serve --remote reads both at its
// start: a running one restarts when either changed, so it serves and checks what the status shows.
export function setAddr(a: RemoteAddr): RemoteStatus {
  const v: Record<string, unknown> = {},
    was = readRemote()
  // The proxy leads to its port whatever listens there, this way on or off: never another way's.
  const port = a.port === undefined ? was.port : (a.port ?? 7787),
    setUp = was.ways.includes('proxy') || !!was.proxy || was.ownProxyPort !== undefined
  if (a.proxyPort ? a.proxyPort === port : a.port !== undefined && setUp && was.proxyPort === port)
    throw new Error(`port ${port} is another way's: choose another one`)
  if (a.origin !== undefined) v.remoteOrigin = a.origin?.replace(/\/$/, '') ?? null
  if (a.port !== undefined) v.remotePort = a.port
  if (a.host !== undefined) v.remoteHost = a.host // read at each code: no restart
  if (a.proxy !== undefined) v.remoteProxy = a.proxy?.replace(/\/$/, '') ?? null
  if (a.proxyPort !== undefined) v.remoteProxyPort = a.proxyPort
  writePrefs(v)
  const now = readRemote()
  if (
    (['origin', 'port', 'proxy', 'proxyPort'] as const).some((k) => now[k] !== was[k])
    && ours()
    && !process.env.DUCKDOCK_MOCK
  )
    restart()
  return remoteStatus()
}
// One way (front.ts) on or off; a running panel restarts with it, and every page connects again by itself.
export function setWay(way: WayId, on: boolean): RemoteStatus {
  const was = readRemote().ways,
    now = WAYS.filter((w) => (w === way ? on : was.includes(w)))
  if (now.length !== was.length) {
    writePrefs({ remoteWays: now })
    if (ours() && !process.env.DUCKDOCK_MOCK) restart()
  }
  return remoteStatus()
}
// A new pairing code (devices.ts) with a way's address, owner and link; none given: the first one on.
export function issue(name: string, way?: WayId): Issued {
  const f = fronts().find((x) => !way || x.id === way)
  if (!f) throw new Error(way ? `the way ${way} is off` : 'no way to connect is on')
  const now = Date.now(),
    d = openDevices()
  try {
    const code = d.issue(name.trim().slice(0, 64) || 'device', f.id, now)
    const { origin, login } = f.address()
    return { code, expires: now + CODE_MS, origin, login, link: f.link(code) }
  } finally {
    d.close()
  }
}

// What a panel takes to another machine (panel.ts): remote.db, its node's state (base64; "": none), the other ways' keys by
// way (the same) and the ways on, always (a panel before 0.12.0: the first two); to a host
// also the client's prefs, its hosts (but that one), duckdock's ssh_config (each host's block, its hostd's path) and
// trackers.json and dock.json, so the panel there reaches what this one did. vapid: its push key (push.ts), so subscriptions hold.
export type Bundle = {
  devices: string
  node: string
  keys?: Partial<Record<WayId, string>>
  ways?: WayId[]
  proxy?: { remoteProxy: string | null; remoteProxyPort: number | null } // its devices know that address
  vapid?: string
  prefs?: Record<string, unknown>
  hosts?: string[]
  ssh?: string
  trackers?: string
  dock?: string
}
const put = (file: string, data: string | Uint8Array, mode = 0o600) => {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  try {
    writeFileSync(`${file}.${process.pid}.tmp`, data, { mode })
    renameSync(`${file}.${process.pid}.tmp`, file) // an open remote.db keeps the old inode
  } catch (e) {
    rmSync(`${file}.${process.pid}.tmp`, { force: true })
    throw e
  }
}
// A stopped panel's devices, keys and ways.
export type Exported = Pick<Bundle, 'devices' | 'node' | 'keys' | 'ways' | 'proxy' | 'vapid'>
export function exportPanel(): Exported {
  let devices = ''
  try {
    devices = readFileSync(join(dirname(PREFS), 'remote.db')).toString('base64')
  } catch {}
  const { tailscale: node, ...keys } = Object.fromEntries(allFronts().map((f) => [f.id, f.keys.export()])) as Record<
    WayId,
    string
  >
  const r = readRemote(),
    proxy = { remoteProxy: r.proxy ?? null, remoteProxyPort: r.ownProxyPort ?? null }
  return { devices, node, keys, ways: r.ways, proxy, vapid: vapidSecret() }
}
// What take replaces, copied first to take-undo/ (its manifest written last: none, nothing taken yet); untake puts it
// back after a failed move (each file as it was, absent ones removed), kept drops it once the move holds.
const TAKES = [
  'remote.db',
  'tsnode',
  'rtc.json',
  'trackers.json',
  'hosts',
  'ssh_config',
  'prefs.json',
  'dock.json',
  'dock.json.copy',
]
const undoDir = (dir: string) => join(dir, 'take-undo')
export function untake(dir = dirname(PREFS)) {
  const u = undoDir(dir)
  let m: { vapid?: string | null }
  try {
    m = JSON.parse(readFileSync(join(u, 'manifest.json'), 'utf8'))
  } catch {
    return void rmSync(u, { recursive: true, force: true })
  }
  for (const f of TAKES) {
    rmSync(join(dir, f), { recursive: true, force: true })
    if (existsSync(join(u, f))) renameSync(join(u, f), join(dir, f))
  }
  if (m.vapid !== undefined) m.vapid === null ? dropVapid() : keepVapid(m.vapid)
  rmSync(u, { recursive: true, force: true })
}
export const kept = (dir = dirname(PREFS)) => rmSync(undoDir(dir), { recursive: true, force: true })
// The bundle's files in place of this machine's, then on (as the old one was) or not.
export function take(b: Bundle, on: boolean, dir = dirname(PREFS)): Promise<RemoteStatus> {
  const u = undoDir(dir)
  rmSync(u, { recursive: true, force: true })
  mkdirSync(u, { recursive: true, mode: 0o700 })
  for (const f of TAKES) if (existsSync(join(dir, f))) cpSync(join(dir, f), join(u, f), { recursive: true })
  writeFileSync(join(u, 'manifest.json'), JSON.stringify(b.vapid ? { vapid: vapidSecret() ?? null } : {}), {
    mode: 0o600,
  })
  if (b.devices) put(join(dir, 'remote.db'), Buffer.from(b.devices, 'base64'))
  else rmSync(join(dir, 'remote.db'), { force: true })
  for (const f of allFronts()) f.keys.import((f.id === 'tailscale' ? b.node : b.keys?.[f.id]) ?? '', dir)
  if (b.vapid) keepVapid(b.vapid)
  if (b.trackers !== undefined) put(join(dir, 'trackers.json'), b.trackers)
  if (b.hosts) put(join(dir, 'hosts'), b.hosts.map((h) => `${h}\n`).join(''), 0o644)
  if (b.ssh !== undefined) put(join(dir, 'ssh_config'), b.ssh)
  // A computer's own dock.json stays, and stays its to send (a panel's copy is never sent: prefs.ts dockToSend).
  const dock = join(dir, 'dock.json')
  if (b.dock !== undefined && (!existsSync(dock) || dockCopied(dock))) {
    put(dockCopyMark(dock), '') // first: a client here sends what it sees
    put(dock, b.dock)
  }
  if (b.prefs || b.ways)
    writePrefs({ ...b.prefs, ...(b.ways && { remoteWays: b.ways }), ...b.proxy }, join(dir, 'prefs.json'))
  return on ? setRemote(true) : Promise.resolve(remoteStatus())
}
// Which of the trackers set can't be reached with their credentials from here: "jira: 401 …" each.
async function trackersFail(t: Trackers): Promise<string[]> {
  const tk = createTickets(() => t)
  const kinds = TRACKERS.filter((k) => t[k])
  return (
    await Promise.all(
      kinds.map((k) =>
        tk.test(k).then(
          () => '',
          (e) => `${k}: ${String((e as Error)?.message ?? e)}`,
        ),
      ),
    )
  ).filter(Boolean)
}
const say = (s: RemoteStatus) =>
  console.log(
    !s.on
      ? 'remote access off'
      : [
          `remote access on, port ${s.port}`,
          ...(s.cause?.kind === 'stopped' && !s.running ? [`not serving: ${s.why}`] : []),
          ...(s.ways ?? []).map(
            (w) =>
              `${w.way}: ${w.on ? `on${w.origin ? `, ${w.origin}` : ''}${w.port ? `, from http://127.0.0.1:${w.port}` : ''}${w.why ? `, not serving: ${w.why}` : w.doubt ? `, not checked: ${doubtWhy(w.doubt)}` : ''}` : 'off'}`,
          ),
        ].join('\n'),
  )

const USAGE =
  'usage: duckdock remote pair [name] [--way tailscale|rtc|proxy] | way tailscale|rtc|proxy on|off | devices | revoke <id> | terminal <id> on|off | log [id] | enable | disable | status | addr (JSON on stdin: {origin?, port?, host?, proxy?, proxyPort?}, null: unset)  [--json]'
const asWay = (s?: string) => WAYS.find((w) => w === s)
const when = (ms: number | null) => (ms ? new Date(ms).toLocaleString() : 'never')

export async function main(argv: string[]) {
  const json = argv.includes('--json'),
    [sub, ...rest] = argv.filter((a) => a !== '--json')
  const out = (v: unknown, text: () => void) => (json ? console.log(JSON.stringify(v)) : text())
  switch (sub) {
    case 'pair': {
      const i = rest.indexOf('--way'),
        way = i < 0 ? undefined : asWay(rest.splice(i, 2)[1])
      if (i >= 0 && !way) break
      const r = issue(rest.join(' '), way)
      return out(r, () => {
        console.log(`code ${r.code}: one device, for ${CODE_MS / 60_000} minutes`)
        if (!r.login && r.login !== undefined)
          return console.log(
            r.link
              ? `open ${r.link} on the device`
              : 'no link yet: see duckdock remote status, then ask for a code again',
          )
        console.log(
          r.origin
            ? `open ${r.origin}/ on the device, signed in to the tailnet as ${r.login ?? "this node's owner"}`
            : 'no tailnet address: is tailscale up? (or set remoteOrigin in the prefs)',
        )
      })
    }
    case 'devices': {
      const list = openDevices().list()
      return out(list, () => {
        if (!list.length) return console.log('no paired devices')
        for (const x of list)
          console.log(
            `${x.id}  ${x.name}  ${x.way}  ${x.login}  paired ${when(x.created)}  last seen ${when(x.seen)}${x.term ? '  terminals on' : ''}`,
          )
      })
    }
    case 'revoke': {
      if (!rest[0]) break
      if (!openDevices().revoke(rest[0])) return void (console.error(`no device ${rest[0]}`), (process.exitCode = 1))
      return out({}, () => console.log(`revoked ${rest[0]}: its sockets close now`))
    }
    case 'terminal': {
      const [id, v] = rest
      if (!id || (v !== 'on' && v !== 'off')) break
      if (!openDevices().setTerm(id, v === 'on')) return void (console.error(`no device ${id}`), (process.exitCode = 1))
      return out({}, () => console.log(v === 'on' ? `${id} may open terminals` : `${id} may open no terminal`))
    }
    case 'way': {
      const way = asWay(rest[0])
      if (!way || (rest[1] !== 'on' && rest[1] !== 'off')) break
      const s = setWay(way, rest[1] === 'on')
      return out(s, () => say(s))
    }
    case 'log': {
      for (const a of openDevices().actions(50, rest[0]).reverse())
        console.log(
          `${new Date(a.at).toLocaleString()}  ${a.device}  ${a.refused ? 'REFUSED ' : ''}${a.op}  ${a.params}`,
        )
      return
    }
    case 'enable':
    case 'disable': {
      const s = await setRemote(sub === 'enable')
      return out(s, () => say(s))
    }
    case 'status': {
      const s = remoteStatus()
      return out(s, () => say(s))
    }
    case 'addr': {
      const s = setAddr(parse(remoteAddr, JSON.parse(await Bun.stdin.text()), 'addr'))
      return out(s, () => say(s))
    }
    // panel.ts's, over ssh: a stopped panel's devices and node; the bundle on stdin, then put back or kept; trackers.json
    // on stdin, the unreachable ones; the node forgotten once it runs elsewhere.
    case 'export':
      return console.log(JSON.stringify(exportPanel()))
    case 'take':
      return console.log(JSON.stringify(await take(JSON.parse(await Bun.stdin.text()), rest.includes('--on'))))
    case 'untake':
      return void untake()
    case 'kept':
      return void kept()
    case 'forget':
      return void allFronts().forEach((f) => f.keys.forget())
    case 'trackers':
      return console.log(JSON.stringify(await trackersFail(JSON.parse(await Bun.stdin.text()))))
  }
  console.error(USAGE)
  process.exit(2)
}
