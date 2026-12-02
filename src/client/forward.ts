import type { Subprocess } from 'bun'

import { exitOf } from '../hostd/proc.ts'
import { t } from '../i18n/index.ts'
import { ssh } from './deploy.ts'
import { connects, ending, freePort, lastLine, logins } from './held.ts'

// A host's port here (a view's iframe, a loopback link opened in this machine's browser): one ssh -L per host and port, shared by refs (each
// hostForward one, given back by hostUnforward with its id) and closed when the last is; registered as a login is, so
// a client exiting closes it too. Resolves with the local port once it takes a connection, and the forward's id. The
// same number as the host's where free: a page may check its Host header (floorplan's serve answers 403 to another).
// Keepalive as conn.ts's bridge: a forward dead after sleep exits, and the next open starts another. v6: to the host's
// ::1, for a server that listens there only (sshd resolves localhost to 127.0.0.1 alone on some hosts).
type Forward = { id: number; refs: number; up: Promise<number>; close(): Promise<void> }
const forwards = new Map<string, Forward>()
const claimed = new Set<number>() // local ports picked by a forward still starting: another host's would see them free
let forwardId = 0
export async function hostForward(host: string, port: number, log: (line: string) => void = () => {}, v6 = false) {
  if (ending()) throw new Error(t('login.ending'))
  const key = `${host} ${port}${v6 ? ' v6' : ''}`
  let f = forwards.get(key)
  if (!f) {
    let tunnel: Subprocess | undefined, closing: Promise<void> | undefined
    const me: Forward = {
      id: ++forwardId,
      refs: 0,
      up: null!,
      close: () =>
        (closing ??= (async () => {
          if (forwards.get(key) === me) forwards.delete(key)
          tunnel?.kill()
          if (tunnel) await exitOf(tunnel)
          logins.delete(me)
        })()),
    }
    me.up = (async () => {
      // ponytail: a taken port falls back to a free one, whose Host header such a page refuses; a Host-rewriting proxy if it bites
      let at = !claimed.has(port) && !(await connects(port)) ? port : freePort()
      while (claimed.has(at)) at = freePort()
      claimed.add(at)
      try {
        if (closing || ending()) throw new Error(t('login.ending'))
        log(`${host}: forward ${port} to ${at}`)
        const p = (tunnel = Bun.spawn(
          [
            ...ssh(),
            '-N',
            '-L',
            `127.0.0.1:${at}:${v6 ? '[::1]' : '127.0.0.1'}:${port}`,
            '-o',
            'ExitOnForwardFailure=yes',
            '-o',
            'ServerAliveInterval=15',
            '-o',
            'ServerAliveCountMax=2',
            host,
          ],
          { stdio: ['ignore', 'ignore', 'pipe'] },
        ))
        const why = lastLine(p.stderr)
        let exited = false
        void exitOf(p).then(() => ((exited = true), log(`${host}: forward ${port} closed`), me.close()))
        for (const end = Date.now() + 15_000; ; await Bun.sleep(100)) {
          if (exited || closing || Date.now() > end) {
            await me.close()
            throw new Error(t('open.tunnelFailed', { host, error: await why }))
          }
          if (await connects(at)) return at
        }
      } catch (e) {
        await me.close()
        throw e
      } finally {
        claimed.delete(at)
      }
    })()
    logins.add(me)
    forwards.set(key, me)
    f = me
  }
  f.refs++
  return { port: await f.up, id: f.id }
}
// A ref given back: by its forward's id, so one held on a forward since gone never closes its successor.
export function hostUnforward(id: number) {
  const f = [...forwards.values()].find((x) => x.id === id)
  if (f && --f.refs <= 0) void f.close()
}
