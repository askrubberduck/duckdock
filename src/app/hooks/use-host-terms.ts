// The terminals of the current host itself and the hosts' commands (an agent's login, an install): the sidebar's
// Terminals and the page each opens (hosts/host-terms.tsx). The page is an overlay of App's; what it showed stays mounted.
import { useEffect } from 'react'

import { useTerms } from '../../client/scope.ts'
import type { HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { isHostTab, type TabActs, type TermTab } from '../acts/tabs.ts'
import { terminals } from '../agents/models.tsx'
import type { WsClient } from '../app-types.ts'
import type { LeaveScreen, Screen, SetDialog, SetScreen } from '../overlay.ts'
import { useTermList } from './use-term-list.ts'

export function useHostTerms({
  client,
  curHost,
  curH,
  tabs,
  screen,
  setScreen,
  leaveScreen,
  setDialog,
  seen,
  closeTab,
  patchTab,
}: {
  client: WsClient
  curHost: string
  curH: HostState | undefined
  tabs: TermTab[]
  screen: Screen | null
  setScreen: SetScreen
  leaveScreen: LeaveScreen
  setDialog: SetDialog
  seen: () => void
  closeTab: TabActs['closeTab']
  patchTab: TabActs['patchTab']
}) {
  const may = terminals()
  // no longer allowed here (a paired device): its page goes
  useEffect(() => void (!may && leaveScreen((s) => s.k === 'term')), [may])
  const list = useTermList(
    client,
    curHost ? { host: curHost } : null,
    useTerms(curHost, undefined, may),
    (name, end) => setDialog({ k: 'confirm', text: t('term.endAsk', { name }), label: t('term.end'), act: end }),
    (tid) => leaveScreen((s) => s.k === 'term' && s.pane === `d${tid}`),
  )
  const open = (tid: number) => (list.mount(tid), setScreen({ k: 'term', pane: `d${tid}` }))
  return {
    client,
    host: curHost,
    up: !!curH?.connected,
    on: screen?.k === 'term' ? screen.pane : null,
    list,
    cmds: tabs.filter(isHostTab),
    seen,
    closeTab,
    patchTab,
    open,
    openCmd: (id: number) => setScreen({ k: 'term', pane: `t${id}` }),
    add: async () => {
      const tid = await list.add({ host: curHost })
      if (tid) open(tid)
    },
  }
}
export type HostTerms = ReturnType<typeof useHostTerms>
