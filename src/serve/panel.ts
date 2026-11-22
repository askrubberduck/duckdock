// Where the remote panel (serve --remote) runs, a setting of the client's (prefs "remoteAt"): this machine, or one
// connected host that stays up when a MacBook sleeps. Settings › Devices and the TUI's /devices go through here: on a
// host each is `duckdock remote … --json` over ssh, run by the host build deployed beside its hostd (PANEL).
// The panel's address is its own tailnet node's (tsnode.ts), so it is the same wherever the panel runs: phones keep it.
// move checks the target first and refuses with every missing thing, the target as it was. Then the old panel stops
// (its node's keys free), the new machine takes its devices and node (and, on a host, the client's prefs, hosts,
// ssh_config and trackers) and starts, and must come up running and served (stopped again if the old one was off);
// only then is the node forgotten on the old one. Any failure from the stop on stops the new one, puts back what it
// took, and starts the old one again: never half-moved. One move at a time.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { buildFor, payload, ssh, TARGETS, upload } from '../client/deploy.ts'
import { readHosts, remoteBin, SSH_CONFIG } from '../client/hosts.ts'
import { PREFS, readLabs, readPrefs, readRemote, TRACKERS, watchLoadout, writePrefs } from '../client/prefs.ts'
import type { HostState } from '../client/types.ts'
import { withLock } from '../hostd/flock.ts'
import { runFile } from '../hostd/proc.ts'
import { VERSION } from '../protocol.ts'
import { type Device, noHttps, openDevices, systemTailscale, tailscale } from './devices.ts'
import {
  type Bundle,
  exportPanel,
  issue,
  kept,
  type RemoteStatus,
  remoteStatus,
  setRemote,
  take,
  untake,
} from './remote-cli.ts'
import { forgetNode, NODE_BIN, tailscaledFor } from './tsnode.ts'
import type { Issued } from './wire.ts'

export const PANEL = '~/.duckdock/bin/duckdock-panel'
// One command on a host (sh -c there), stdin given; out: stdout, else why it failed.
export type Run = (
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
export const PANEL_TSD = `~/.duckdock/bin/${NODE_BIN}`
export type Moved = { missing: string[]; status?: RemoteStatus }
const readTrackersText = () => {
  try {
    return readFileSync(TRACKERS, 'utf8')
  } catch {
    return undefined
  }
}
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

// build: the host build and the tailscaled for a target, to deploy (either absent: missing).
// Tailnet HTTPS (one setting for the whole tailnet): why it is off, asked of the running panel's node, else this
// machine's Tailscale; neither answering, the target's node says so once it runs (and the move is undone).
function tailnetHttps() {
  if (process.env.DUCKDOCK_MOCK) return
  const st = tailscale('status', '--json')
  const any = st.ok ? st : systemTailscale('status', '--json')
  return any.ok ? noHttps(any.out) : undefined
}
export function panel(
  run: Run = sshRun,
  deploy = deployPanel,
  build = (target: string) => ({ panel: buildFor(target), tailscaled: tailscaledFor(target, false) }),
  startMs = 30_000,
  https = tailnetHttps,
  compiled = Bun.main.includes('$bunfs'),
) {
  const on = async (alias: string, args: string, stdin?: string) => {
    const r = await run(alias, `${PANEL} remote ${args}`, stdin)
    if (!r.ok) throw new Error(`${alias}: ${r.out}`)
    return r.out
  }
  const json = async <T>(alias: string, args: string, stdin?: string) => JSON.parse(await on(alias, args, stdin)) as T
  const at = () => readRemote().at ?? 'local'
  // The machine's side: this one in-process, a host through its panel binary.
  const side = (m: string) =>
    m === 'local'
      ? {
          status: async () => remoteStatus(),
          setOn: async (v: boolean) => setRemote(v),
          export: async () => exportPanel(),
          take: (b: Bundle, v: boolean) => take(b, v),
          untake: async () => untake(),
          kept: async () => kept(),
          forget: async () => forgetNode(),
        }
      : {
          status: () => json<RemoteStatus>(m, 'status --json'),
          setOn: (v: boolean) => json<RemoteStatus>(m, `${v ? 'enable' : 'disable'} --json`),
          export: () => json<Pick<Bundle, 'devices' | 'node' | 'vapid'>>(m, 'export'),
          take: (b: Bundle, v: boolean) => json<RemoteStatus>(m, `take${v ? ' --on' : ''}`, JSON.stringify(b)),
          untake: () => on(m, 'untake').then(() => {}),
          kept: () => on(m, 'kept').then(() => {}),
          forget: () => on(m, 'forget').then(() => {}),
        }

  // What the target lacks to run the panel (none: it can), its platform for a host. A host's shell checks first; with
  // those passed the panel binary tries the trackers with their credentials from there, and with keep (a move) it and
  // its tailscaled are deployed once all passed: a check leaves the target as it was.
  // Every other host is tried from there with duckdock's ssh_config as the panel would use it: ssh, then its hostd at
  // its own path; Tailscale's coordination server too, which its node signs in through. macOS needs a GUI login: the
  // LaunchAgent goes to launchd's gui/<uid> domain, absent without one.
  async function check(
    to: string,
    log: (s: string) => void = () => {},
    keep = false,
  ): Promise<{ missing: string[]; target?: string }> {
    const no = https()
    if (to === 'local')
      return {
        missing: [
          no,
          !process.env.DUCKDOCK_MOCK
            && !tailscaledFor()
            && "no tailscaled here for the panel's node (bun run dist, or brew install tailscale)",
        ].filter((x): x is string => !!x),
      }
    if (!readHosts().includes(to)) return { missing: [`${to} is not one of the hosts`] }
    const others = readHosts().filter((h) => h !== to),
      config = ownSsh()
    const reachCmd = (h: string) =>
      config === undefined
        ? `ssh -o BatchMode=yes -o ConnectTimeout=10 ${q(h)} ${q(`${remoteBin(h)} --version`)}`
        : `t=$(mktemp) && cat > "$t" && ssh -F "$t" -o BatchMode=yes -o ConnectTimeout=10 ${q(h)} ${q(`${remoteBin(h)} --version`)}; r=$?; rm -f "$t"; exit $r`
    const [uname, coord, svc, ...reach] = await Promise.all([
      run(to, 'uname -sm'),
      run(
        to,
        'curl -fsS -m 10 -o /dev/null https://controlplane.tailscale.com/key?v=1 || wget -q -T 10 -O /dev/null https://controlplane.tailscale.com/key?v=1',
      ),
      run(
        to,
        `case "$(uname -s)" in Linux) systemctl --user show-environment >/dev/null && loginctl show-user "$(id -un)" -p Linger --value;; Darwin) launchctl print "gui/$(id -u)" >/dev/null && echo yes;; esac`,
      ),
      ...others.map((h) => run(to, reachCmd(h), config, 30_000)),
    ])
    if (!uname.ok) return { missing: [`${to}: ${uname.out}`] }
    const target = TARGETS[uname.out],
      missing: string[] = no ? [no] : []
    const b = target ? build(target) : undefined
    if (!target) missing.push(`unsupported platform "${uname.out}"`)
    else if (!b?.panel) missing.push(`no duckdock-host-${target} build here to deploy (bun run dist)`)
    else if (!b.tailscaled) missing.push(`no tailscaled-${target} build here to deploy (bun run dist)`)
    if (!coord.ok) missing.push(`Tailscale's coordination server: ${coord.out || 'unreachable'}`)
    if (target?.startsWith('linux')) {
      if (!svc.ok) missing.push(`systemd --user: ${svc.out || 'not available'}`)
      else if (svc.out !== 'yes')
        missing.push(`lingering is off, the panel would stop at logout: run loginctl enable-linger`)
    }
    if (target?.startsWith('darwin') && !svc.ok)
      missing.push(
        `no GUI login on ${to}: launchd has no gui/<uid> domain for the panel's LaunchAgent (log in at its screen, or turn on automatic login): ${svc.out || 'launchctl print failed'}`,
      )
    reach.forEach((r, i) => !r.ok && missing.push(`ssh to ${others[i]} and its hostd: ${r.out}`))
    if (missing.length) return { missing, target }
    // The trackers tried by the panel binary from a temporary directory in one ssh session, the credentials ahead of
    // it on stdin; its trap removes the directory however the session ends (a dropped ssh hangs it up). With keep (a
    // move) and the trackers answering, the binary goes to its place from there; else nothing is left on the target.
    const trackers = readTrackersText()
    let placed = false
    if (trackers !== undefined) {
      const bin = b!.panel!,
        n = Buffer.byteLength(trackers)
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
  async function moveOnce(to: string, log: (s: string) => void): Promise<Moved> {
    const from = at()
    if (to === from) return { missing: [], status: { ...(await side(to).status()), at: to } }
    log(`checking ${to}`)
    const c = await check(to, log, true)
    if (c.missing.length) return { missing: c.missing }
    const was = await side(from).status()
    let st: RemoteStatus,
      taken = false
    try {
      log(`stopping it on ${from}`)
      if (was.on) await side(from).setOn(false) // its node's keys free: one daemon with them at a time
      const { devices, node, vapid } = await side(from).export()
      const b: Bundle =
        to === 'local'
          ? { devices, node, vapid }
          : {
              devices,
              node,
              vapid,
              // The client's prefs (its node's name among them), but where its own panel runs.
              prefs: {
                ...Object.fromEntries(Object.entries(readPrefs()).filter(([k]) => !/^remote(At|Origin)$/.test(k))),
                remoteNode: readRemote().name,
              },
              hosts: readHosts().filter((h) => h !== to),
              ssh: ownSsh(),
              trackers: readTrackersText(),
            }
      log(`starting it on ${to}`)
      taken = true
      // Started even when the old one was off: the target shows it runs the panel (its service, its node, HTTPS).
      st = await side(to).take(b, true)
      // Started: running and served (launchd or systemd and the node take a moment). A node never signed in comes up
      // waiting for its sign-in, as it was.
      const up = (s: RemoteStatus) => s.running && (!s.why || (!node && !!s.login))
      for (const end = Date.now() + startMs; !up(st) && Date.now() < end;)
        (await Bun.sleep(500), (st = await side(to).status()))
      if (!up(st)) throw new Error(`did not start on ${to === 'local' ? 'this Mac' : to}: ${st.why ?? 'not running'}`)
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
    // Moved: the old copy of the node goes only now, and its failing undoes nothing (the new one runs with it).
    await side(to)
      .kept()
      .catch((x: Error) => log(`${to}: ${x.message}`))
    await side(from)
      .forget()
      .catch((x: Error) =>
        log(`the node's keys stay on ${from === 'local' ? 'this Mac' : from} (stopped): ${x.message}`),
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
        if (!build(target).panel) throw new Error(`no duckdock-host-${target} build here to deploy (bun run dist)`)
        await deploy(m, target, log)
      }
    }
    if ((await side(m).status()).on) await side(m).setOn(true)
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
    // The human's decision (2026-11-22): the remote lab turned off (the app's Labs or the TUI's, both in prefs.json) stops
    // remote access, as the Devices switch does; the paired devices stay, and the lab and the switch on bring it back.
    // Returns the watch's stop. A switch-off runs in the panel's move lock (this process's queue, the machine's flock:
    // no move and no other watcher, the TUI's or serve's, between its status and its setOn), on the one target it read,
    // and only while the lab is still off then; one that fails is owed and tried again in retryMs.
    followLabs(log: (s: string) => void, retryMs = 30_000) {
      const labOff = () => !readLabs().includes('remote')
      let had = !labOff(),
        gen = 0, // one more each time the lab turns: a switch-off asked under an older one is moot
        owed = !had, // the lab is off, and access not yet seen off: at the start too, whatever turned it off before
        running = false,
        stopped = false,
        retry: ReturnType<typeof setTimeout> | undefined
      const attempt = () => {
        if (stopped || !owed || running) return
        running = true
        clearTimeout(retry)
        const g = gen
        const next = queue.then(() =>
          locked(async () => {
            const m = at()
            const s = await side(m).status()
            if (g === gen && labOff() && s.on) await side(m).setOn(false) // read again: turned back on meanwhile, it stays
            if (g === gen) owed = false
          }),
        )
        queue = next.catch(() => {})
        void next
          .catch((e: Error) => {
            if (stopped) return
            log(`remote access not stopped with its lab: ${e.message}; tried again in ${retryMs / 1000} s`)
            retry = setTimeout(attempt, retryMs)
          })
          .finally(() => ((running = false), g !== gen && attempt())) // turned again meanwhile: the newer turn decides
      }
      const look = () => {
        const has = !labOff()
        if (has !== had) ((had = has), gen++, (owed = !has))
        attempt()
      }
      const unwatch = watchLoadout(look)
      attempt() // the labs as they are at the start
      // Once more past the watch's first poll: a change before it took its first look is its baseline, never an event.
      const settle = setTimeout(look, 500)
      return () => ((stopped = true), unwatch(), clearTimeout(retry), clearTimeout(settle))
    },
    status: async (): Promise<RemoteStatus> => ({ ...(await side(at()).status()), at: at() }),
    setOn: async (v: boolean): Promise<RemoteStatus> => ({ ...(await side(at()).setOn(v)), at: at() }),
    pair: (name: string): Promise<Issued> =>
      at() === 'local' ? Promise.resolve(issue(name)) : json<Issued>(at(), `pair ${q(name.slice(0, 64))} --json`),
    list: (): Promise<Device[]> => {
      if (at() !== 'local') return json<Device[]>(at(), 'devices --json')
      const d = openDevices()
      try {
        return Promise.resolve(d.list())
      } finally {
        d.close()
      }
    },
    revoke: async (id: string) => {
      if (!/^[0-9a-f]{1,64}$/.test(id)) throw new Error(`no device ${id}`)
      if (at() !== 'local') return void (await on(at(), `revoke ${id}`))
      const d = openDevices()
      try {
        if (!d.revoke(id)) throw new Error(`no device ${id}`)
      } finally {
        d.close()
      }
    },
    move(to: string, log: (s: string) => void = () => {}): Promise<Moved> {
      const next = queue.then(() => locked(() => moveOnce(to, log)))
      queue = next.catch(() => {})
      return next
    },
  }
}
export type Panel = ReturnType<typeof panel>

// The host build (serve --remote and its web app) to PANEL on the host, its tailscaled beside it.
// panelThere: put in place by check's trial already.
async function deployPanel(alias: string, target: string, log: (s: string) => void = () => {}, panelThere = false) {
  for (const [bin, to] of [
    [buildFor(target)!, PANEL],
    [tailscaledFor(target, false)!, PANEL_TSD],
  ] as const) {
    if (panelThere && to === PANEL) continue
    log(`${alias}: deploying ${bin}`)
    await upload(alias, bin, to)
  }
}
