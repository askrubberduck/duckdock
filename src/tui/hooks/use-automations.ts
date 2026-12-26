import { autoActs, useAutomations as useAutoList, useAutoRuns } from '../../client/automation-reads.ts'
import type { Client } from '../../client/types.ts'
import type { Pop } from '../items/pop.ts'

// /automations while open: the list, and the journal of the one it shows.
export function useAutomations(client: Client, pop: Pop | null) {
  const at = pop?.k === 'menu' && pop.kind === 'automations' ? pop : undefined
  const list = useAutoList(client, !!at),
    runs = useAutoRuns(client, at?.auto)
  return { list, runs, acts: autoActs(client.call) }
}
