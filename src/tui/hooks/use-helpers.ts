import { useEffect } from 'react'

import { helperAt, helperOwner, useHelpers as useList, useJournal } from '../../client/bots/helpers.ts'
import { useNotes } from '../../client/notes.ts'
import { labOn, loadModels } from '../../client/scope.ts'
import type { Client } from '../../client/types.ts'
import type { Pop } from '../items/pop.ts'

// The bots of the hosts: @ in a chat, a bot's conversation and /bots read them. And the notes of the one that /bots is
// about.
export function useHelpers(client: Client, pop: Pop | null) {
  const { call } = client,
    at = pop?.k === 'menu' && pop.kind === 'helpers' ? pop : undefined
  const list = useList(client, labOn('bots')),
    row = at && helperAt(list.rows, at.host, at.helper),
    notes = useNotes(call, row?.host, row && helperOwner(row.x.id), row && String(row.talk?.lastSeq))
  const deeds = useJournal(call, row || undefined)
  useEffect(() => void (row && loadModels(call, row.host, row.x.agent)), [row?.host, row?.x.agent])
  return { list, row, notes, deeds }
}
