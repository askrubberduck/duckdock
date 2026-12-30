import { useEffect } from 'react'

import { installOf } from '../../client/installs/installs.ts'
import { pendingApproval } from '../../client/store.ts'
import { findProject } from '../nav.ts'
import { type Nav } from './use-nav.ts'
import { type Prompts } from './use-prompts.ts'

type PopsGoneModel = Pick<Nav, 'cur' | 'pop' | 'setPop'> & Pick<Prompts, 'approveAt' | 'pendList'>
// Popups whose subject went: a removed project's, a closed chat's, an approval answered elsewhere, an install's log.
export function usePopsGone(m: PopsGoneModel) {
  const { approveAt, cur, pendList, pop, setPop } = m
  // The project went away (removed, host disconnected): close its popup.
  useEffect(() => {
    const m = pop?.k === 'menu' ? pop : undefined
    if (
      (m?.kind === 'trust' && !findProject(m.host!, m.project!))
      || ((m?.kind === 'usage' || m?.kind === 'todos' || m?.kind === 'turns' || m?.kind === 'box' || pop?.k === 'tasks')
        && !cur)
    )
      setPop(null)
    if (pop?.k === 'log' && !installOf(pop.key)) setPop(pop.up ?? null) // a failed install dropped, or retried and done
    // Answered elsewhere (the app, another TUI, the chat's prompt): the next one waiting.
    if (pop?.k === 'approve' && pendingApproval(pop.key)?.id !== pop.id) approveAt(pendList()[0])
  })
}
