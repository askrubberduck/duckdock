// The panel for a browser that connects to this machine directly (front.ts): `serve --rtc` (rtc.ts) answers it and
// relays to the panel.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { hostname, networkInterfaces } from 'node:os'
import { dirname, join } from 'node:path'

import { PREFS, readRemote } from '../client/prefs.ts'
import { self } from '../hostd/bridge.ts'
import type { Lifetime } from '../lifetime.ts'
import type { Front } from './front.ts'
import { writeInvite } from './rtc-wire.ts'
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
    void child.stdout
      .getReader()
      .read()
      .then((r) => !r.done && !over && tell('rtc', { pid: child.pid }))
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
    const v = { fingerprint: fingerprint(), port: readRemote().port, code, addrs: addresses() }
    return v.addrs.length ? `${APP_ORIGIN}/#p=${writeInvite(v)}` : undefined
  },
  status() {
    const s = told('rtc'),
      { port } = readRemote()
    if (s?.busy) return { why: `another program has UDP port ${port}`, cause: { kind: 'udp', port } }
    return s ? {} : stopped('direct access is not running')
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
