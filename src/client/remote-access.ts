// Remote access's status (serve --remote, panel.ts), one rule for the app's Remote access page and the TUI's /devices.
// A string is its error. While open, on and not serving (look.ts notServing): the status again 3 s after the last
// answer, one at a time, so the Add row comes once the panel serves. Stopped when the screen closes or access is off or
// serving. Each write counts: a poll's answer that comes after a newer write (a toggle, an address, a move) is dropped.
// stale: a write that failed counts too, as the panel may have applied it.
import { useEffect, useRef, useState } from 'react'

import { t } from '../i18n/index.ts'
import { isHttpsOrigin, isRelayOrigin, panelPortOk } from '../lib/https-origin.ts'
import type { RemoteAddr, RemoteStatus } from '../schema/serve.ts'
import { notServing } from './look.ts'

const POLL_MS = 3000

// Connection's typed fields as remote.addr takes them; empty: unset. Refused: why, in the human's words.
export function typedPort(v: string): RemoteAddr {
  if (v && !panelPortOk(Number(v))) throw new Error(t('devices.port.bad'))
  return { port: v ? Number(v) : null }
}
// A domain, kept as its origin; a whole origin is taken too.
function origin(v: string, ok = isHttpsOrigin) {
  const o = !v || v.includes('://') ? v : `https://${v}`
  if (o && !ok(o)) throw new Error(t('devices.proxy.bad'))
  return o || null
}
export const typedDomain = (v: string): RemoteAddr => ({ proxy: origin(v) })
export const typedRelay = (v: string): RemoteAddr => ({ relay: origin(v, isRelayOrigin) })

export function useRemoteAccess(status: () => Promise<RemoteStatus>, open: boolean) {
  const [access, put] = useState<RemoteStatus | string | null>(null)
  const writes = useRef(0)
  const stale = () => void writes.current++
  const setAccess = (s: RemoteStatus | string) => (stale(), put(s))
  const down = open && typeof access === 'object' && !!access && !!notServing(access)
  useEffect(() => {
    if (!down) return
    let stop = false,
      timer: ReturnType<typeof setTimeout>
    const next = () =>
      (timer = setTimeout(() => {
        const at = writes.current
        void status()
          .then(
            (s) => void (!stop && writes.current === at && setAccess(s)),
            () => {},
          )
          .finally(() => void (stop || next()))
      }, POLL_MS))
    next()
    return () => ((stop = true), clearTimeout(timer))
  }, [down])
  return [access, setAccess, stale] as const
}
