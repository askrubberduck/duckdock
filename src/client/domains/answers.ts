// The answers domain (eddy): what the human has picked and typed and not sent, kept while its form is off screen (a path's
// link in a card opens a file over the chat). by: a question's card; items: a factory item's own form.
import { defineDomain, reduce } from '@askrubberduck/eddy'
import type { DomainType, Reduce } from '@askrubberduck/eddy'

import type { FactoryKind } from '../../protocol.ts'

export type AnswerDraft = { i: number; picked: number[][]; typed: string[] } // i: the question shown
// What the human picks for a proposal at the gate: its kind and class, a write batch's rows flipped from their default.
export type GatePicks = { kind?: FactoryKind; class?: string; off?: number[] }
// note: the words ('': the foreman's draft cleared); wait: the one they were begun for: once it has changed, the send is
// refused one time and the words stay. picks: for that run of the key alone. They outlast its wait, whose id changes as
// a write batch grows: a row that the human unchecked stays so.
export type ItemDraft = { note?: string; wait?: string; picks?: GatePicks & { run: number } }
type AnswersState = { by: Record<string, AnswerDraft>; items: Record<string, ItemDraft> }
type AnswersActions = {
  keep: Reduce<{ k: string; draft: AnswerDraft | null }> // null: sent or empty
  item: Reduce<{ k: string; draft: ItemDraft | null }> // null: sent
}

declare module '@askrubberduck/eddy' {
  interface Domains {
    answers: DomainType<AnswersState, AnswersActions>
  }
}

const withDraft = <T>(all: Record<string, T>, k: string, draft: T | null) => {
  const { [k]: _, ...rest } = all
  return draft ? { ...rest, [k]: draft } : rest
}

export const answers = defineDomain('answers', [], {
  state: { by: {}, items: {} } as AnswersState,
  actions: {
    keep: reduce((s, { input: { k, draft } }) => ({ ...s, by: withDraft(s.by, k, draft) })),
    item: reduce((s, { input: { k, draft } }) => ({ ...s, items: withDraft(s.items, k, draft) })),
  },
})
