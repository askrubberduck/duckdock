import { useEffect, useState } from 'react'

import { type Client } from '../../client/types.ts'
import { type Result } from '../../protocol.ts'

const POLL_MS = 10_000

// /archive with to "hub": the hub's archive.status while the view is open, every 10 s and after a now; now: the hub's
// archive.now of a member, answered once that run ends.
export function useArchiveHub({ call, hub, open }: { call: Client['call']; hub: string | undefined; open: boolean }) {
  const [onHub, setOnHub] = useState<Result<'archive.status'>>()
  const poll = () => (hub ? call(hub, 'archive.status', {}).then(setOnHub, () => {}) : Promise.resolve())
  useEffect(() => {
    setOnHub(undefined) // another hub's, or one from before: not shown as this one's
    if (!open || !hub) return
    void poll()
    const h = setInterval(poll, POLL_MS)
    return () => clearInterval(h)
  }, [open, hub])
  const hubNow = (host: string) => {
    if (!hub) return Promise.resolve()
    const p = call(hub, 'archive.now', { host })
    void poll()
    return p.finally(poll)
  }
  return { onHub, hubNow }
}
