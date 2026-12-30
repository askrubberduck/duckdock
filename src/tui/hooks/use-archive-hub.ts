import { useState } from 'react'

import { useArchiveOnHub } from '../../client/archive/hub.ts'
import { restoreHost } from '../../client/archive/pick.ts'
import { type Client } from '../../client/types.ts'

// /archive with to "hub": the hub's runs while the view is open (client/archive/hub.ts). restore: a host's archive
// onto another (client/archive/pick.ts), the host it restores shown restoring till it ends.
export function useArchiveHub({
  call,
  hub,
  open,
  restoreOps,
}: {
  call: Client['call']
  hub: string | undefined
  open: boolean
  restoreOps: Parameters<typeof restoreHost>[2]
}) {
  const { onHub, hubNow } = useArchiveOnHub(call, hub, open)
  const [restoring, setRestoring] = useState<string>()
  const restore = (from: string, to: string) => (
    setRestoring(from),
    restoreHost(from, to, restoreOps).finally(() => setRestoring(undefined))
  )
  return { onHub, hubNow, restoring, restore }
}
