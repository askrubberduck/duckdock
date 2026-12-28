import { useEffect } from 'react'

import { useAutomations } from '../../client/automation-reads.ts'
import { chatsOf, dropHelper, helperAt, helperOwner, putHelper, useHelpers as useList } from '../../client/helpers.ts'
import { useNotes } from '../../client/notes.ts'
import { labOn, loadModels } from '../../client/scope.ts'
import type { Client } from '../../client/types.ts'
import type { Pop } from '../items/pop.ts'

// The helpers, read before a form or a list opens: a field that came later would take the form's focus. And the
// automations for /helpers, and the notes of the one that it shows.
export function useHelpers(client: Client, pop: Pop | null) {
  const at = pop?.k === 'menu' && pop.kind === 'helpers' ? pop : undefined
  const list = useList(client.call, true, client.on),
    row = at && helperAt(list.rows, at.host, at.helper),
    autos = useAutomations(client, !!at && labOn('automations')).rows,
    notes = useNotes(client.call, row?.host, row && helperOwner(row.x.id), row && String(chatsOf(row)[0]?.lastSeq))
  useEffect(() => void (row && loadModels(client.call, row.host, row.x.agent)), [row?.host, row?.x.agent])
  return {
    list,
    row,
    autos,
    notes,
    put: (host: string, x: Parameters<typeof putHelper>[2]) => putHelper(client.call, host, x),
    remove: (host: string, id: Parameters<typeof dropHelper>[2]) => dropHelper(client.call, host, id),
  }
}
