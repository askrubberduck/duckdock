// Where the remote panel (serve --remote) runs, a setting of the client's (prefs "remoteAt"): this machine, or one
// connected host that stays up when a MacBook sleeps. Settings › Remote access and the TUI's /devices go through here: on a
// host each is `duckdock remote … --json` over ssh, run by the host build deployed beside its hostd (PANEL).
// Its keys (front.ts) go with it, so the paired phones know it wherever it runs.
// move checks the target first and refuses with every missing thing, the target as it was. Then the old panel stops,
// the new machine takes its devices and keys (and, on a host, the client's prefs, hosts,
// ssh_config, trackers and dock.json) and starts, and must come up running and served (stopped again if the old one was off);
// only then are the keys forgotten on the old one. Any failure from the stop on stops the new one, puts back what it
// took, and starts the old one again: never half-moved. One move at a time.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { buildFor, payload, ssh, TARGETS, upload } from '../client/deploy.ts'
import { readHosts, remoteBin, SSH_CONFIG } from '../client/hosts.ts'
import { DOCK, PREFS, readPrefs, readRemote, TRACKERS, type WayId, writePrefs } from '../client/prefs.ts'
import { direct, marked, viaHub } from '../client/route.ts'
import type { HostState } from '../client/types.ts'
import { withLock } from '../hostd/flock.ts'
import { runFile } from '../hostd/proc.ts'
import { VERSION } from '../protocol.ts'
import { type RemoteAddr, remoteStatus as remoteStatusSchema, remoteStatusOld } from '../serve-schema.ts'
import { parse } from '../settings-schema.ts'
import { type Device, openDevices } from './devices.ts'
import { allFronts } from './front.ts'
import {
  type Bundle,
  type Exported,
  exportPanel,
  issue,
  kept,
  type RemoteStatus,
  remoteStatus,
  setAddr,
  setRemote,
  setWay,
  take,
  untake,
} from './remote-cli.ts'
import type { Issued } from './wire.ts'

export const PANEL = '~/.duckdock/bin/duckdock-panel'
// One command on a host (sh -c there), stdin given; out: stdout, else why it failed.
type Run = (
  alias: string,
  cmd: string,
  stdin?: string | Blob,
  timeoutMs?: number,
) => Promise<{ ok: boolean; out: string }>
const sshRun: Run = async (alias, cmd, stdin, timeoutMs = 60_000) => {
  const r = await runFile([...ssh(), alias, cmd], { stdin, timeoutMs })
  return {
    ok: r.code === 0,
    out: (r.code === 0
      ? r.stdout
      : r.stderr.trim().split('\n').at(-1) || (r.code === null ? 'no answer' : `exit ${r.code}`)
    ).trim(),
  }
}
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
export type Moved = { missing: string[]; status?: RemoteStatus }
const textOf = (file: string) => {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
}
// The dock's hub and its members (the client's hosts say): a panel on a host reaches them through it (DD-246).
type Hub = { name: string; members: string[] }
// How the panel on `to` reaches each of hosts: a member through the hub (the hub itself when it runs there), else ssh.
const routes = (to: string, hosts: string[], hub?: Hub) =>
  new Map(
    hosts.map((h) => [
      h,
      hub && h !== to && hub.members.includes(h) ? viaHub(hub.name === to ? 'local' : hub.name) : direct,
    ]),
  )
const ownSsh = () => (existsSync(SSH_CONFIG) ? readFileSync(SSH_CONFIG, 'utf8') : undefined)
let queue: Promise<unknown> = Promise.resolve()
// flock(2): a dead mover's lock is the kernel's to drop; a live one's move is waited for, up to a slow move's time.
const MOVE_WAIT_MS = 600_000
const locked = <T>(fn: () => Promise<T>) =>
  withLock(
    join(dirname(PREFS), 'remote-move.lock'),
    MOVE_WAIT_MS,
    `another move of the remote panel is under way for over ${MOVE_WAIT_MS / 60_000} min`,
    fn,
  )

// build: the host build for a target, to deploy (absent: missing).
export function panel(
  run: Run = sshRun,
  deploy = deployPanel,
  build = buildFor,
  startMs = 30_000,
  compiled = Bun.main.includes('$bunfs'),
) {
  const on = async (alias: string, args: string, stdin?: string) => {
    const r = await run(alias, `${PANEL} remote ${args}`, stdin)
    if (!r.ok) throw new Error(`${alias}: ${r.out}`)
    return r.out
  }
  const json = async <T>(alias: string, args: string, stdin?: string) => JSON.parse(await on(alias, args, stdin)) as T
  // A host panel's status: parsed here, as it names a path to copy.
  const status = async (alias: string, args: string, stdin?: string): Promise<RemoteStatus> => {
    const v: unknown = JSON.parse(await on(alias, args, stdin)),
      old = remoteStatusOld.safeParse(v)
    if (!old.success) return parse(remoteStatusSchema, v, `${alias}: status`)
    const { running, port } = old.data // follow replaces it
    return { on: old.data.on, running, port, own: {}, ways: [], why: `update duckdock on ${alias}` }
  }
  const at = () => readRemote().at ?? 'local'
  // The machine's side: this one in-process, a host through its panel binary.
  const side = (m: string) =>
    m === 'local'
      ? {
          status: async () => remoteStatus(),
          setOn: async (v: boolean) => setRemote(v),
          addr: async (a: RemoteAddr) => setAddr(a),
          way: async (w: WayId, v: boolean) => setWay(w, v),
          export: async (): Promise<Exported> => exportPanel(),
          take: (b: Bundle, v: boolean) => take(b, v),
          untake: async () => untake(),
          kept: async () => kept(),
          forget: async () => allFronts().forEach((f) => f.keys.forget()),
        }
      : {
          status: () => status(m, 'status --json'),
          setOn: (v: boolean) => status(m, `${v ? 'enable' : 'disable'} --json`),
          addr: (a: RemoteAddr) => status(m, 'addr --json', JSON.stringify(a)),
          way: (w: WayId, v: boolean) => status(m, `way ${w} ${v ? 'on' : 'off'} --json`),
          export: () => json<Exported>(m, 'export'),
          take: (b: Bundle, v: boolean) => status(m, `take${v ? ' --on' : ''}`, JSON.stringify(b)),
          untake: () => on(m, 'untake').then(() => {}),
          kept: () => on(m, 'kept').then(() => {}),
          forget: () => on(m, 'forget').then(() => {}),
        }

  // What the target lacks to run the panel (none: it can), its platform for a host. A host's shell checks first; with
  // those passed the panel binary tries the trackers with their credentials from there, and with keep (a move) it is
  // deployed once all passed: a check leaves the target as it was.
  // Every other host is tried from there with duckdock's ssh_config as the panel would use it: ssh, then its hostd at
  // its own path. macOS needs a GUI login:
  // the LaunchAgent goes to launchd's gui/<uid> domain, absent without one.
  async function check(
    to: string,
    log: (s: string) => void = () => {},
    keep = false,
    hub?: Hub,
  ): Promise<{ missing: string[]; target?: string }> {
    if (to === 'local') return { missing: [] }
    if (!readHosts().includes(to)) return { missing: [`${to} is not one of the hosts`] }
    const others = readHosts().filter((h) => h !== to),
      config = ownSsh(),
      way = routes(to, others, hub)
    const reachCmd = (h: string) => way.get(h)!.probe(h, remoteBin(h), config !== undefined)
    const [uname, svc, ...reach] = await Promise.all([
      run(to, 'uname -sm'),
      run(
        to,
        `case "$(uname -s)" in Linux) systemctl --user show-environment >/dev/null && loginctl show-user "$(id -un)" -p Linger --value;; Darwin) launchctl print "gui/$(id -u)" >/dev/null && echo yes;; esac`,
      ),
      ...others.map((h) => run(to, reachCmd(h), config, 30_000)),
    ])
    if (!uname.ok) return { missing: [`${to}: ${uname.out}`] }
    const target = TARGETS[uname.out],
      missing: string[] = []
    const bin = target ? build(target) : undefined
    if (!target) missing.push(`unsupported platform "${uname.out}"`)
    else if (!bin) missing.push(`no duckdock-host-${target} build here to deploy (bun run dist)`)
    if (target?.startsWith('linux')) {
      if (!svc.ok) missing.push(`systemd --user: ${svc.out || 'not available'}`)
      else if (svc.out !== 'yes')
        missing.push(`lingering is off, the panel would stop at logout: run loginctl enable-linger`)
    }
    if (target?.startsWith('darwin') && !svc.ok)
      missing.push(
        `no GUI login on ${to}: launchd has no gui/<uid> domain for the panel's LaunchAgent (log in at its screen, or turn on automatic login): ${svc.out || 'launchctl print failed'}`,
      )
    reach.forEach((r, i) => !r.ok && missing.push(`${way.get(others[i]!)!.why(others[i]!)}: ${r.out}`))
    if (missing.length) return { missing, target }
    // The trackers tried by the panel binary from a temporary directory in one ssh session, the credentials ahead of
    // it on stdin; its trap removes the directory however the session ends (a dropped ssh hangs it up). With keep (a
    // move) and the trackers answering, the binary goes to its place from there; else nothing is left on the target.
    const trackers = textOf(TRACKERS)
    let placed = false
    if (trackers !== undefined && bin) {
      const n = Buffer.byteLength(trackers)
      const { bytes, unpack } = await payload(bin, bin.endsWith('.zst') && (await run(to, 'command -v zstd')).ok)
      const r = await run(
        to,
        `t=$(mktemp -d) && trap 'rm -rf "$t"' EXIT && trap 'exit 1' HUP INT TERM PIPE && dd bs=1 count=${n} of="$t/tr" 2>/dev/null && `
          + `${unpack} > "$t/p" && chmod +x "$t/p" && "$t/p" remote trackers < "$t/tr" > "$t/out" && cat "$t/out"`
          + (keep
            ? ` && { [ "$(cat "$t/out")" != "[]" ] || { mkdir -p "$(dirname ${PANEL})" && mv -f "$t/p" ${PANEL}; }; }`
            : ''),
        new Blob([trackers, bytes]),
        60_000 + bytes.length / 50,
      ) // a file part of a Blob is sent empty
      let failing: string[] | undefined
      try {
        failing = r.ok ? JSON.parse(r.out) : undefined
      } catch {}
      if (!Array.isArray(failing)) missing.push(`trackers: ${r.ok ? r.out || 'no answer' : r.out}`)
      else for (const x of failing) missing.push(`tracker ${x}`)
      placed = !missing.length && keep
    }
    if (keep && !missing.length) await deploy(to, target!, log, placed)
    return { missing, target }
  }

  // One move at a time: in this process a queue, across processes (the app's serve and a TUI) a lock file.
  async function moveOnce(to: string, log: (s: string) => void, hub?: Hub): Promise<Moved> {
    const from = at()
    if (to === from) return { missing: [], status: { ...(await side(to).status()), at: to } }
    log(`checking ${to}`)
    const was = await side(from).status()
    const c = await check(to, log, true, hub)
    if (c.missing.length) return { missing: c.missing }
    let st: RemoteStatus,
      taken = false
    try {
      log(`stopping it on ${from}`)
      if (was.on) await side(from).setOn(false)
      const out = await side(from).export()
      const b: Bundle =
        to === 'local'
          ? out
          : {
              ...out,
              // The client's prefs, but where its own panel runs.
              prefs: Object.fromEntries(Object.entries(readPrefs()).filter(([k]) => !/^remote(At|Host)$/.test(k))),
              hosts: readHosts().filter((h) => h !== to),
              ssh: hub ? marked(ownSsh() ?? '', routes(to, readHosts(), hub)) : ownSsh(),
              trackers: textOf(TRACKERS),
              dock: textOf(DOCK),
            }
      log(`starting it on ${to}`)
      taken = true
      // Started even when the old one was off: the target shows it runs the panel (its service, its ways).
      st = await side(to).take(b, true)
      // Started: running and served (launchd or systemd and its ways take a moment). A proxy way without its address
      // comes up without it, as it was.
      const served = (s: Pick<RemoteStatus, 'why' | 'cause'>) => !s.why || s.cause?.kind === 'address'
      const up = (s: RemoteStatus) => s.running && s.ways.every(served)
      for (const end = Date.now() + startMs; !up(st) && Date.now() < end;)
        (await Bun.sleep(500), (st = await side(to).status()))
      if (!up(st)) {
        const why = st.ways.find((w) => !served(w))?.why ?? st.why ?? 'not running'
        throw new Error(`did not start on ${to === 'local' ? 'this Mac' : to}: ${why}`)
      }
      if (!was.on) st = await side(to).setOn(false)
      writePrefs({ remoteAt: to === 'local' ? null : to })
    } catch (e) {
      if (taken) {
        await side(to)
          .setOn(false)
          .catch(() => {})
        await side(to)
          .untake()
          .catch((x: Error) => log(`${to}: ${x.message}`))
      }
      if (was.on)
        await side(from)
          .setOn(true)
          .catch((x: Error) => log(`${from}: ${x.message}`))
      throw e
    }
    // Moved: the old copy of the keys goes only now, and its failing undoes nothing (the new one runs with it).
    await side(to)
      .kept()
      .catch((x: Error) => log(`${to}: ${x.message}`))
    await side(from)
      .forget()
      .catch((x: Error) =>
        log(`the panel's keys stay on ${from === 'local' ? 'this Mac' : from} (stopped): ${x.message}`),
      )
    return { missing: [], status: { ...st, at: to } }
  }

  // The panel follows its machine's hostd: once that hostd runs this build (the client replaces an older one on
  // connect), the panel there is made this build too: on a host this build deployed when another runs there; then,
  // if on, setRemote(true) there, which restarts it unless it runs this very binary and build. Once per machine per
  // process. Only from a compiled client, as hostd's replace: one from source would point the service at a checkout.
  const followed = new Set<string>()
  async function follow1(m: string, log: (s: string) => void) {
    if (m !== 'local') {
      const v = await run(m, `${PANEL} --version`)
      if (!v.ok || v.out !== VERSION) {
        const uname = await run(m, 'uname -sm'),
          target = TARGETS[uname.out]
        if (!target) throw new Error(`${m}: unsupported platform "${uname.out}"`)
        if (!build(target)) throw new Error(`no duckdock-host-${target} build here to deploy (bun run dist)`)
        await deploy(m, target, log)
      }
    }
    if ((await side(m).status()).on) await side(m).setOn(true)
  }

  const list = (): Promise<Device[]> => {
    // A panel before 0.12.0 says no way: its devices get in till follow replaces it, so they are here to revoke.
    if (at() !== 'local')
      return json<(Omit<Device, 'way'> & { way?: WayId })[]>(at(), 'devices --json').then((l) =>
        l.map((d) => ({ ...d, way: d.way ?? 'rtc' })),
      )
    const d = openDevices()
    try {
      return Promise.resolve(d.list())
    } finally {
      d.close()
    }
  }
  // Ending access is written at once to the place at() names then. Every change is written (again) once its turn after
  // any move comes: a move may have copied the devices before, or be about to put back its own copy. A panel a move
  // started already keeps the access till that turn; quitting before it loses the change. Turns keep call order in this
  // process only: two processes changing one device at once race.
  // args: the change as `duckdock remote` takes it; here: the same on this machine's devices.
  async function access(
    id: string,
    args: string,
    here: (d: ReturnType<typeof openDevices>) => boolean,
    ends?: 'revoke' | 'off',
  ) {
    if (!/^[0-9a-f]{1,64}$/.test(id)) throw new Error(`no device ${id}`)
    const put = async () => {
      if (at() !== 'local') return void (await on(at(), args))
      const d = openDevices()
      try {
        if (!here(d)) throw new Error(`no device ${id}`)
      } finally {
        d.close()
      }
    }
    const first = ends
      ? put().then(
          () => true,
          () => false,
        )
      : Promise.resolve(false)
    // Its turn waits for the early write too: a slow "off" must not land after a newer "on".
    const next = queue
      .then(() => first)
      .then((early) =>
        locked(() =>
          put().catch(async (e: Error) => {
            // A revoke's own early write took the device: gone is what was asked.
            if (ends !== 'revoke' || !early || (await list()).some((x) => x.id === id)) throw e
          }),
        ),
      )
    queue = next.catch(() => {})
    return next
  }

  return {
    at,
    check,
    follow(hosts: Pick<HostState, 'name' | 'connected' | 'version'>[], log: (s: string) => void) {
      if (!compiled) return
      const now = hosts.filter((h) => h.connected && h.version === VERSION && !followed.has(h.name)).map((h) => h.name)
      now.forEach((n) => followed.add(n)) // every "hosts" update comes here: the prefs read only when one is new
      if (!now.length) return
      const m = at()
      if (!now.includes(m)) return
      const next = queue.then(() => locked(() => follow1(m, log)))
      queue = next.catch(() => {})
      // Failed (no answer, a move under way too long): tried again at an update a minute on.
      return next.catch(
        (e: Error) => (log(`remote panel on ${m}: ${e.message}`), setTimeout(() => followed.delete(m), 60_000).unref()),
      )
    },
    status: async (): Promise<RemoteStatus> => ({ ...(await side(at()).status()), at: at() }),
    setOn: async (v: boolean): Promise<RemoteStatus> => ({ ...(await side(at()).setOn(v)), at: at() }),
    addr: async (a: RemoteAddr): Promise<RemoteStatus> => ({ ...(await side(at()).addr(a)), at: at() }),
    setWay: async (w: WayId, v: boolean): Promise<RemoteStatus> => ({ ...(await side(at()).way(w, v)), at: at() }),
    async pair(way?: WayId): Promise<Issued> {
      const m = at()
      if (m === 'local') return issue('', way)
      return json<Issued>(m, `pair${way ? ` --way ${way}` : ''} --json`)
    },
    list,
    rename: (id: string, name: string) => access(id, `rename ${id} ${q(name)}`, (d) => d.rename(id, name)),
    revoke: (id: string) => access(id, `revoke ${id}`, (d) => d.revoke(id), 'revoke'),
    setTerm: (id: string, v: boolean) =>
      access(id, `terminal ${id} ${v ? 'on' : 'off'}`, (d) => d.setTerm(id, v), v ? undefined : 'off'),
    move(to: string, log: (s: string) => void = () => {}, hub?: Hub): Promise<Moved> {
      const next = queue.then(() => locked(() => moveOnce(to, log, hub)))
      queue = next.catch(() => {})
      return next
    },
  }
}

// The host build (serve --remote and its web app) to PANEL on the host.
// there: put in place by check's trial already.
async function deployPanel(alias: string, target: string, log: (s: string) => void = () => {}, there = false) {
  if (there) return
  const bin = buildFor(target)!
  log(`${alias}: deploying ${bin}`)
  await upload(alias, bin, PANEL)
}
