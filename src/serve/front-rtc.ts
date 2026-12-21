// The panel for a browser that connects to this machine directly (front.ts): `serve --rtc` (rtc.ts) answers it and
// relays to the panel. No login beside the device's token, so every request's is "".
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { dirname, join } from 'node:path'

import { PREFS } from '../client/prefs.ts'
import { self } from '../hostd/bridge.ts'
import type { Lifetime } from '../lifetime.ts'
import type { Front } from './front.ts'

// The page is static, from here (a browser wants HTTPS); the panel's data never goes through it.
export const APP_ORIGIN = 'https://app.duckdock.dev'
// The machine's certificate and key: every paired device knows its fingerprint.
export const IDENTITY = (dir = dirname(PREFS)) => join(dir, 'rtc.json')
// Here while serve --rtc is not up, for the other processes that ask (remote-cli.ts remoteStatus).
const DOWN = () => join(dirname(PREFS), 'rtc.down')

// This machine's addresses a phone may reach, IPv4 first (home network, VPN, public). Two IPv6 at most: a machine has
// several for one network. No <name>.local: browsers do not resolve it here.
export function addresses(all = networkInterfaces()) {
  const out = Object.values(all).flatMap((x) =>
    (x ?? []).filter((a) => !a.internal && !/^(169\.254\.|fe80:)/i.test(a.address)),
  )
  const of = (f: string) => [...new Set(out.filter((a) => a.family === f).map((a) => a.address))]
  return [...of('IPv4'), ...of('IPv6').slice(0, 2)]
}

function keep(port: number, life: Lifetime) {
  let p: ReturnType<typeof start> | undefined
  const start = () => {
    writeFileSync(DOWN(), '')
    // stdin: its end tells the child that this process is gone, however it ended.
    const child = Bun.spawn([...self(), 'serve', '--rtc', String(port), String(port)], {
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'inherit',
    })
    void child.stdout
      .getReader()
      .read()
      .then((r) => !r.done && rmSync(DOWN(), { force: true }))
    return child
  }
  const tick = () => {
    if (!p || p.exitCode !== null || p.signalCode !== null) p = start()
  }
  tick()
  life.every(5000, tick, { unref: true })
  return {
    async stop() {
      p?.kill()
      await p?.exited
    },
  }
}

export const rtc: Front = {
  address: () => ({ origin: APP_ORIGIN, login: '' }),
  login: () => '',
  status() {
    if (!existsSync(DOWN())) return {}
    const log = join(dirname(PREFS), 'remote.log')
    return { why: `direct access is not running: see ${log}`, cause: { kind: 'stopped', log } }
  },
  keep,
  end: async () => {}, // it ends with serve --remote
  keys: {
    export: () => (existsSync(IDENTITY()) ? readFileSync(IDENTITY()).toString('base64') : ''),
    import(b64, dir) {
      if (b64) writeFileSync(IDENTITY(dir), Buffer.from(b64, 'base64'), { mode: 0o600 })
      else rmSync(IDENTITY(dir), { force: true })
    },
    forget: () => rmSync(IDENTITY(), { force: true }),
  },
  moves: {
    blocked: () => 'a panel with direct access does not move yet',
    lacks: () => undefined,
    probe: { cmd: 'true', why: (out) => out },
  },
}
