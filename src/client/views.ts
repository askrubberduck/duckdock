// Views (protocol.ts ViewSettings) as clients follow them: hostd says each build's end (its view notification) and a
// workspace's builds (Workspace.views); a client says them, keeping nothing of its own.
import { useEffect, useRef } from 'react'

import type { ViewAt, ViewState, WorkspaceId } from '../protocol.ts'
import { scope } from './scope.ts'
import { state, wsLabel } from './store.ts'
import type { Client } from './types.ts'

// target: the item's key or the workspace's label; ws: the workspace whose tab row shows it (null: an item's without
// one, or not in this client's lists).
export type ViewEnd = { host: string; at: ViewAt; v: ViewState; target: string; ws: WorkspaceId | null }
// While on, each build's end, once, to say.
export function useViewEnds(client: Pick<Client, 'on'>, on: boolean, say: (e: ViewEnd) => void) {
  const said = useRef(say)
  said.current = say
  useEffect(() => {
    if (!on) return
    return client.on((u) => {
      if (u.type !== 'view') return
      const { host, at, v } = u
      if ('workspace' in at) {
        const w = state.hosts.find((h) => h.name === host)?.workspaces.find((x) => x.id === at.workspace)
        return said.current({ host, at, v, target: w ? wsLabel(w) : at.workspace, ws: at.workspace })
      }
      const reads = scope.read('hosts').by[host]?.reads,
        item = (reads?.[`factory/${at.project}`]?.v ?? reads?.factory?.v)?.items.find(
          (i) => i.project === at.project && i.key === at.key,
        )
      said.current({ host, at, v, target: at.key, ws: item?.workspace ?? null })
    })
  }, [on])
}
// A failure's log, its last line for a toast.
export const lastLine = (log = '') => log.trim().split('\n').at(-1) ?? ''
