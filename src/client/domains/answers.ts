// The answers domain (eddy): what the human has picked and typed on a question's card and not sent, kept while the card
// is off screen (a path's link in it opens a file over the chat).
import { defineDomain, reduce } from '@askrubberduck/eddy'
import type { DomainType, Reduce } from '@askrubberduck/eddy'

export type AnswerDraft = { i: number; picked: number[][]; typed: string[] } // i: the question shown
type AnswersState = { by: Record<string, AnswerDraft> }
type AnswersActions = { keep: Reduce<{ k: string; draft: AnswerDraft | null }> } // null: sent or empty

declare module '@askrubberduck/eddy' {
  interface Domains {
    answers: DomainType<AnswersState, AnswersActions>
  }
}

export const answers = defineDomain('answers', [], {
  state: { by: {} } as AnswersState,
  actions: {
    keep: reduce((s, { input: { k, draft } }) => {
      const { [k]: _, ...rest } = s.by
      return { by: draft ? { ...rest, [k]: draft } : rest }
    }),
  },
})
