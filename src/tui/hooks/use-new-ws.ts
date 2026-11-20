import { useEffect, useState } from 'react'

import { loadPrs, loadTickets, msg } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { type Project, type Result, type Workspace } from '../../protocol.ts'
import { type Tickets } from '../../tickets.ts'
import { type NewWs } from '../items/new-ws.ts'
import { findProject, run, wsId } from '../nav.ts'
import { type ChatForm } from './use-form.tsx'
import { type Nav } from './use-nav.ts'

type NewWsModel = Pick<Nav, 'focusOn' | 'pop' | 'setWsPick'>
  & Pick<ChatForm, 'openForm'> & { call: Client['call']; client: Client; tickets: Tickets }
// n's popup (items/new-ws.ts): what a source lists, loaded as the source opens (branches fetched first, as the app's
// dialog), and the create: the new workspace picked, then the new-chat form on it, as before.
export function useNewWs(m: NewWsModel) {
  const { call, client, focusOn, openForm, pop, setWsPick, tickets } = m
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
  const create = (host: string, p: Project, v: NewWs) =>
    run(
      call(host, 'workspace.create', { project: p.id, ...v }).then((w) => {
        setWsPick(wsId(host, w.id))
        openForm('new', { host, id: w.id })
      }),
    )
  const open = (host: string, w: Workspace) => (setWsPick(wsId(host, w.id)), focusOn('ws'))
  return { branchesOf, create, open }
}
export type NewWsOps = ReturnType<typeof useNewWs>
