// The panel for a browser that connects to this machine directly (remote/front.ts): `serve --rtc` (remote/rtc.ts) answers it and
// relays to the panel.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { hostname, networkInterfaces } from 'node:os'
import { dirname, join } from 'node:path'

import { PREFS, readRemote } from '../../client/prefs.ts'
import type { Lifetime } from '../../lib/lifetime.ts'
import { self } from '../../node/bridge.ts'
import { RELAY_HOST } from '../../protocol/relay-wire.ts'
import { writeInvite } from '../../protocol/rtc-wire.ts'
import { rtcSays } from '../../schema/serve.ts'
import type { Front } from './front.ts'
import { stopped, tell, told, untell } from './way-state.ts'

// The page is static, from here (a browser wants HTTPS); the panel's data never goes through it.
export const APP_ORIGIN = 'https://app.duckdock.dev'
// The machine's certificate and key: every paired device knows its fingerprint.
export const IDENTITY = (dir = dirname(PREFS)) => join(dir, 'rtc.json')
const fingerprintOf = (certPem: string) =>
  createHash('sha256')
    .update(Buffer.from(certPem.replace(/-----.*?-----|\s/g, ''), 'base64'))
    .digest('base64')
    .replace(/=+$/, '')
export const fingerprint = (file = IDENTITY()) => fingerprintOf(JSON.parse(readFileSync(file, 'utf8')).certPem)
// serve --rtc's exit code when another program has its UDP port.
export const BUSY = 3
// The meeting service's host, while access from other networks is on.
export function relayHost() {
  const { anywhere, relay } = readRemote()
  return anywhere ? (relay ? new URL(relay).host : RELAY_HOST) : undefined
}
// This machine's addresses a phone may reach: the forwarded one, then IPv4 (home network, VPN, public). Two IPv6 at most: a machine has
// several for one network. No <name>.local: browsers do not resolve it here.
export function addresses(all = networkInterfaces()) {
  const out = Object.values(all).flatMap((x) =>
    (x ?? []).filter((a) => !a.internal && !/^(169\.254\.|fe80:)/i.test(a.address)),
  )
  const of = (f: string) => [...new Set(out.filter((a) => a.family === f).map((a) => a.address))]
  const { host } = readRemote()
  return [...new Set([...(host ? [host] : []), ...of('IPv4'), ...of('IPv6').slice(0, 2)])]
}

async function hear(out: ReadableStream<Uint8Array>, take: (line: string, first: boolean) => void) {
  const text = new TextDecoder()
  let rest = '',
    first = true
  for await (const b of out) {
    const lines = (rest + text.decode(b, { stream: true })).split('\n')
    rest = lines.pop()!
    for (const l of lines) (take(l, first), (first = false))
  }
}
function keep(port: number, life: Lifetime) {
  let over = false
  untell('rtc')
  const start = () => {
    // stdin: its end tells the child that this process is gone, however it ended.
    const child = Bun.spawn([...self(), 'serve', '--rtc', String(port), String(readRemote().port)], {
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'inherit',
    })
    void hear(child.stdout, (line, first) => {
      if (over) return
      const relay = !first
        ? rtcSays.parse(JSON.parse(line)).relay
        : relayHost() === undefined
          ? null
          : ({ kind: 'checking' } as const)
      tell('rtc', { pid: child.pid, ...(relay && { relay }) })
    })
    void child.exited.then((code) => code === BUSY && !over && tell('rtc', { busy: true }))
    return child
  }
  let p = start()
  life.every(5000, () => void ((p.exitCode !== null || p.signalCode !== null) && (p = start())), { unref: true })
  return {
    async stop() {
      over = true
      p.kill()
      await p.exited
      untell('rtc')
    },
  }
}

export const rtc: Front = {
  id: 'rtc',
  address: () => ({ origin: APP_ORIGIN, node: hostname().replace(/\.local$/, '') }),
  link(code) {
    if (!existsSync(IDENTITY())) return // made at its first start
    const relay = relayHost(),
      v = { fingerprint: fingerprint(), port: readRemote().port, code, addrs: addresses() }
    return v.addrs.length
      ? `${APP_ORIGIN}/#p=${writeInvite({ ...v, relay: relay === RELAY_HOST ? undefined : relay })}`
      : undefined
  },
  status() {
    const s = told('rtc'),
      { port } = readRemote()
    if (s?.busy) return { why: `another program has UDP port ${port}`, cause: { kind: 'udp', port } }
    return s ? { relay: s.relay } : stopped('direct access is not running')
  },
  keep,
  keys: {
    export: () => (existsSync(IDENTITY()) ? readFileSync(IDENTITY()).toString('base64') : ''),
    import(b64, dir) {
      if (b64) writeFileSync(IDENTITY(dir), Buffer.from(b64, 'base64'), { mode: 0o600 })
      else rmSync(IDENTITY(dir), { force: true })
    },
    forget: () => rmSync(IDENTITY(), { force: true }),
  },
}
