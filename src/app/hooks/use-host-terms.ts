// The terminals of the current host itself and the hosts' commands (an agent's login, an install): the sidebar's
// Terminals and the page each opens (host-terms.tsx). The page is an overlay of App's; what it showed stays mounted.
import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'

import { useTerms } from '../../client/scope.ts'
import type { HostState } from '../../client/types.ts'
import { isHostTab, type TabActs, type TermTab } from '../acts/tabs.ts'
import type { WsClient } from '../app-types.ts'
import { terminals } from '../models.tsx'
import type { Overlay } from '../overlay.ts'
import { useTermList } from './use-term-list.ts'

export function useHostTerms({
  client,
  curHost,
  curH,
  tabs,
  overlay,
  setOverlay,
  seen,
  closeTab,
  patchTab,
}: {
  client: WsClient
  curHost: string
  curH: HostState | undefined
  tabs: TermTab[]
  overlay: Overlay | null
  setOverlay: Dispatch<SetStateAction<Overlay | null>>
  seen: () => void
  closeTab: TabActs['closeTab']
  patchTab: TabActs['patchTab']
}) {
  const [ask, setAsk] = useState<{ name: string; end: () => Promise<unknown> } | null>(null) // its own: App's would take the page
  const may = terminals()
  // no longer allowed here (a paired device): its page goes
  useEffect(() => void (!may && setOverlay((o) => (o?.k === 'term' ? null : o))), [may])
  const list = useTermList(
    client,
    curHost ? { host: curHost } : null,
    useTerms(curHost, undefined, may),
    (name, end) => setAsk({ name, end }),
    (tid) => setOverlay((o) => (o?.k === 'term' && o.pane === `d${tid}` ? null : o)),
  )
  const open = (tid: number) => (list.mount(tid), setOverlay({ k: 'term', pane: `d${tid}` }))
  return {
    client,
    host: curHost,
    up: !!curH?.connected,
    on: overlay?.k === 'term' ? overlay.pane : null,
    list,
    cmds: tabs.filter(isHostTab),
    ask,
    setAsk,
    seen,
    closeTab,
    patchTab,
    open,
    openCmd: (id: number) => setOverlay({ k: 'term', pane: `t${id}` }),
    add: async () => {
      const tid = await list.add({ host: curHost })
      if (tid) open(tid)
    },
  }
}
export type HostTerms = ReturnType<typeof useHostTerms>
