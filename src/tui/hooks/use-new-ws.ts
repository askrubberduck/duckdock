import { useEffect, useState } from 'react'

import { loadPrs, loadTickets, msg } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { type Result } from '../../protocol.ts'
import { type Tickets } from '../../trackers/tickets.ts'
import { findProject } from '../nav.ts'
import { type Nav } from './use-nav.ts'

type NewWsModel = Pick<Nav, 'pop'> & { call: Client['call']; client: Client; tickets: Tickets }
// A source's list in n (items/new-ws.ts), loaded as the source opens (branches fetched first, as the app's list).
export function useNewWs(m: NewWsModel) {
  const { call, client, pop, tickets } = m
  const [br, setBr] = useState<{ for: string; r: Result<'project.branches'> } | null>(null)
  const nw = pop?.k === 'menu' && pop.kind === 'newWs' ? pop : undefined
  const at = nw ? `${nw.host}/${nw.project}` : ''
  // Fetched once per popup, as the app's dialog: closed, they go; a reply for another popup is dropped.
  useEffect(() => void (at || setBr(null)), [at])
  useEffect(() => {
    if (!nw?.host || !nw.project) return
    const { host, project } = nw
    let live = true
    if (nw.src === 'branch' && br?.for !== at)
      void call(host, 'project.branches', { project, fetch: true }).then(
        (r) => live && setBr({ for: at, r }),
        (e) => live && setBr({ for: at, r: { local: [], remote: [], remotes: [], error: msg(e) } }),
      )
    if (nw.src === 'pr') void loadPrs(client, host, project)
    if (nw.src === 'ticket') void loadTickets((o) => tickets.list(o), findProject(host, project)?.approvedOrigin ?? '')
    return () => void (live = false)
  }, [at, nw?.src])
  const branchesOf = (host: string, project: string) => (br?.for === `${host}/${project}` ? br.r : undefined)
  return { branchesOf }
}
