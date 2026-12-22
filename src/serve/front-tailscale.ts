// The panel behind `tailscale serve` (front.ts): a tailnet node of its own (tsnode.ts) with TLS and the caller's
// Tailscale login. Tailnet members only.
import { dirname, join } from 'node:path'

import { PREFS, readRemote } from '../client/prefs.ts'
import { TAILNET_DNS } from '../client/tailscale-links.ts'
import type { Lifetime } from '../lifetime.ts'
import type { Front, Why } from './front.ts'
import {
  cli,
  cliAsync,
  exportNode,
  forgetNode,
  importNode,
  NO_BIN,
  nodeState,
  sock,
  startNode,
  stateOf,
  stopNode,
  tailscaledFor,
} from './tsnode.ts'

// Why the node serves no phone, by its state; none: Running (then HTTPS and serve are asked).
export function nodeWhy(state: string | undefined, out: string, name: string): Why | undefined {
  if (state === 'Running') return
  if (state === 'NeedsLogin')
    return { why: `its tailnet node ${name} is not signed in: open the link to sign it in`, cause: { kind: 'login' } }
  if (state === 'NeedsMachineAuth')
    return {
      why: `a tailnet admin has to approve the device ${name} (device approval is on)`,
      cause: { kind: 'approval', name },
    }
  if (state) return { why: `its tailnet node is ${state}`, cause: { kind: 'node', text: state } }
  return { why: out || 'its tailnet node does not answer', cause: { kind: 'node', text: out || undefined } }
}
// The machine's own Tailscale CLI (PATH, else the Mac app's), if any: only to ask the tailnet's HTTPS before a move.
export function systemTailscale(...args: string[]): { ok: boolean; out: string } {
  const bin = ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale'].find((b) =>
    Bun.which(b, { PATH: process.env.PATH ?? '' }),
  )
  if (!bin) return { ok: false, out: 'tailscale not found' }
  // The Mac app's binary is the CLI only with TERM or SHLVL set, else it tries to start the GUI and prints that it
  // failed, exit 0. Synchronous on the callers' event loop: a wedged tailscaled must not hold it.
  const r = Bun.spawnSync([bin, ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 3000,
    env: { ...process.env, TERM: process.env.TERM || 'dumb' },
  })
  return { ok: r.exitCode === 0, out: `${r.stdout.toString()}${r.stderr.toString()}`.trim() }
}
// Why `tailscale status --json`'s node can't serve HTTPS; none if it can.
function httpsWhy(status: string): Why | undefined {
  let certs: unknown
  try {
    certs = JSON.parse(status)?.CertDomains
  } catch {
    return { why: `tailscale status failed: ${status}`, cause: { kind: 'node', text: status || undefined } }
  }
  if (!Array.isArray(certs) || !certs.length)
    return {
      why: `HTTPS certificates are not enabled in the tailnet: turn on HTTPS at ${TAILNET_DNS}`,
      cause: { kind: 'https' },
    }
}
// Whether `tailscale serve status` shows a proxy to this port.
const proxies = (status: string, port: number) => new RegExp(`(127\\.0\\.0\\.1|localhost):${port}\\b`).test(status)
// Why tailscale serve does not front this port, from `tailscale status --json` and `tailscale serve status`; none if it does.
export function whyNotServed(
  status: { ok: boolean; out: string },
  serve: { ok: boolean; out: string },
  port: number,
): Why | undefined {
  const no = httpsWhy(status.out)
  if (no) return no
  if (!serve.ok)
    return { why: `tailscale serve status failed: ${serve.out}`, cause: { kind: 'node', text: serve.out || undefined } }
  if (!proxies(serve.out, port))
    return {
      why: `tailscale serve does not proxy to port ${port}; run: tailscale serve --bg ${port}`,
      cause: { kind: 'serve', port },
    }
}
// tailscale's answer: kept once it names both, else asked again at most every 5 s.
let asked: { at: number; origin?: string; login?: string } | undefined
// This node as serve --remote needs it, the prefs' first, else tailscale's (mock: never asked): origin, the one page
// origin it lets in (https://<MagicDNS name>); login, the node owner's, the one that may pair. Either is absent while
// tailscale is down or logged out.
function node(): { origin?: string; login?: string } {
  const r = readRemote()
  const origin = r.origin?.replace(/\/+$/, ''),
    login = r.login
  if ((origin && login) || process.env.DUCKDOCK_MOCK) return { origin, login }
  if (!asked || (!(asked.origin && asked.login) && Date.now() - asked.at > 5000)) {
    asked = { at: Date.now() }
    try {
      const st = JSON.parse(cli('status', '--json').out),
        name = st?.Self?.DNSName,
        owner = st?.User?.[String(st?.Self?.UserID)]?.LoginName
      if (typeof name === 'string' && name) asked.origin = `https://${name.replace(/\.$/, '')}`
      if (typeof owner === 'string' && owner) asked.login = owner
    } catch {}
  }
  return { origin: origin ?? asked.origin, login: login ?? asked.login }
}

// Tailnet HTTPS (one setting for the whole tailnet): why it is off, asked of the running panel's node, else this
// machine's Tailscale; neither answering, the target's node says so once it runs (and the move is undone).
function tailnetHttps() {
  if (process.env.DUCKDOCK_MOCK) return
  const st = cli('status', '--json')
  const any = st.ok ? st : systemTailscale('status', '--json')
  return any.ok ? httpsWhy(any.out)?.why : undefined
}

// Its own tailnet node (tsnode.ts), kept to it every 5 s: signing in asked for (its link then in remote status), its
// name set, tailscale serve put in front of this port once it runs; the reason in the log while it serves none.
function keep(port: number, life: Lifetime) {
  let signing: ReturnType<typeof Bun.spawn> | undefined,
    said = '',
    stopped = false
  const tsd = startNode(join(dirname(PREFS), 'tsnode.log'))
  // Each pass runs status and serve status once each, off the event loop. Served with nothing to say: the next pass in
  // 60 s; else in 5 s, so a sign-in or a lost serve recovers soon.
  let due = 0,
    pass: Promise<void> | undefined
  const check = async () => {
    const st = await cliAsync('status', '--json'),
      n = stateOf(st.out)
    if (stopped) return // shut down meanwhile: no sign-in nor serve started after its processes are gone
    if (n.state === 'NeedsLogin' && !n.url && (!signing || signing.exitCode !== null)) {
      // Waits for the sign-in; asked again if it ends without one (an expired link).
      signing = Bun.spawn(
        [
          tailscaledFor()!,
          `--socket=${sock()}`,
          'up',
          `--hostname=${readRemote().name}`,
          '--accept-dns=false',
          '--qr=false',
        ],
        { stdout: 'ignore', stderr: 'ignore', env: { ...process.env, TS_BE_CLI: '1' } },
      )
    }
    let why = nodeWhy(n.state, n.out, readRemote().name)?.why
    if (!why) {
      let served = await cliAsync('serve', 'status')
      if (!stopped && !proxies(served.out, port)) {
        const r = await cliAsync('serve', '--bg', String(port))
        if (!r.ok) console.error(`serve --remote: tailscale serve --bg ${port}: ${r.out}`)
        else served = await cliAsync('serve', 'status')
      }
      why = whyNotServed(st, served, port)?.why
    }
    due = Date.now() + (why ? 5000 : 60_000)
    if ((why ?? '') !== said) (said = why ?? '') && console.error(`serve --remote: ${why}`)
  }
  const tick = () => {
    if (stopped || pass || Date.now() < due) return
    pass = check()
      .catch((e: unknown) => console.error(`serve --remote: node check failed: ${(e as Error)?.message ?? e}`))
      .finally(() => (pass = undefined)) // due unchanged: the next tick tries again
  }
  tick()
  life.every(5000, tick, { unref: true })
  return {
    async stop() {
      stopped = true
      await pass // first: a pass in flight would start an up after the kills below
      signing?.kill()
      tsd?.kill() // its state stays: the same node next start
    },
  }
}

const KEY = 'https://controlplane.tailscale.com/key?v=1'
export const tailscale: Front = {
  id: 'tailscale',
  port: () => readRemote().port,
  address() {
    const n = node()
    return { ...n, node: n.origin && new URL(n.origin).hostname.split('.')[0] }
  },
  link(code) {
    const { origin } = node()
    return origin && `${origin}/#pair=${code}`
  },
  // Set by tailscale serve for a tailnet user (and stripped from what the client sent); absent: Funnel, a tagged
  // node, or not through tailscale at all.
  login: (req) => req.headers.get('tailscale-user-login') || undefined,
  status(port) {
    const n = nodeState()
    return {
      ...(nodeWhy(n.state, n.out, readRemote().name)
        ?? whyNotServed(cli('status', '--json'), cli('serve', 'status'), port)),
      login: n.state === 'NeedsLogin' ? n.url : undefined,
    }
  },
  keep,
  end: stopNode,
  keys: { export: exportNode, import: importNode, forget: forgetNode },
  moves: {
    blocked: tailnetHttps,
    lacks: () => (!process.env.DUCKDOCK_MOCK && !tailscaledFor() ? NO_BIN : undefined),
    // The coordination server: its node signs in through it.
    probe: {
      cmd: `curl -fsS -m 10 -o /dev/null ${KEY} || wget -q -T 10 -O /dev/null ${KEY}`,
      why: (out) => `Tailscale's coordination server: ${out || 'unreachable'}`,
    },
  },
}
