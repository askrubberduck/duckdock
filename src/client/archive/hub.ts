// Archive to "hub", one rule for the app and the TUI: the hub's archive.status while on, every POLL_MS and after a
// now; now: the hub's archive.now of a member, answered once that run ends.
import { useEffect, useState } from 'react'

import type { Result } from '../../protocol.ts'
import type { Client } from '../types.ts'

const POLL_MS = 10_000

export function useArchiveOnHub(call: Client['call'], hub: string | undefined, on: boolean) {
  const [onHub, setOnHub] = useState<Result<'archive.status'>>()
  const poll = () => (hub ? call(hub, 'archive.status', {}).then(setOnHub, () => {}) : Promise.resolve())
  useEffect(() => {
    setOnHub(undefined) // another hub's, or one from before: not shown as this one's
    if (!on || !hub) return
    void poll()
    const h = setInterval(poll, POLL_MS)
    return () => clearInterval(h)
  }, [on, hub])
  const hubNow = (host: string) => {
    if (!hub) return Promise.resolve()
    const p = call(hub, 'archive.now', { host })
    void poll()
    return p.finally(poll)
  }
  return { onHub, hubNow }
}
