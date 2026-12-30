import { autoActs, useAutomations as useAutoList, useAutoRuns } from '../../client/automations/reads.ts'
import { helperAt, type HelperRow } from '../../client/bots/helpers.ts'
import { automationOwner, useNotes } from '../../client/notes.ts'
import type { Client } from '../../client/types.ts'
import { actsAs } from '../../protocol.ts'
import type { Pop } from '../items/pop.ts'

// /automations while open: the list, and the journal and the notes of the one it shows.
export function useAutomations(client: Client, pop: Pop | null) {
  const at = pop?.k === 'menu' && pop.kind === 'automations' ? pop : undefined
  const list = useAutoList(client, !!at),
    runs = useAutoRuns(client, at?.auto)
  const row = at?.auto && list.rows?.find((r) => r.a.id === at.auto),
    host = row ? row.hosts[0] : undefined,
    remembers = row && row.a.memory && !row.a.draft,
    notes = useNotes(
      client.call,
      remembers ? host : undefined,
      row ? automationOwner(row.a.id) : undefined,
      `${runs[0]?.id}/${runs[0]?.state}`,
    )
  // the name of the helper that it works for
  const helper = (rows: readonly HelperRow[]) => (row ? helperAt(rows, host, actsAs(row.a))?.x.name : undefined)
  return { helper, list, runs, acts: autoActs(client.call), ...(remembers && host && { memory: { host, notes } }) }
}
