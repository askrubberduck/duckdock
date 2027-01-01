import type { Db } from '../db.ts'
import type { createFactory } from '../factory/factory.ts'
import type { createReview } from '../review.ts'
import type { Sessions } from '../sessions/sessions.ts'
import type { Handlers } from './requests.ts'

type FactoryDeps = {
  db: Db
  sessions: Sessions
  line: ReturnType<typeof createFactory>
  review: ReturnType<typeof createReview>
}

// The factory line's methods: the human's and its chats' (by their token).
export function factoryHandlers({ db, sessions, line, review }: FactoryDeps) {
  return {
    'factory.submit': line.submit,
    'factory.enqueue': line.enqueue,
    'factory.list': line.list,
    'factory.counts': line.counts,
    'factory.ready': line.ready,
    'factory.line': line.line,
    'factory.room': line.room,
    'factory.intake': line.intake,
    'factory.release': line.release,
    'factory.halt': line.halt,
    'factory.act': line.act,
    'factory.foreman_ask': line.foreman_ask,
    'factory.foreman_past': line.foreman_past,
    'factory.foreman_undo': line.foreman_undo,
    'factory.release_signoff': line.release_signoff,
    'factory.reviews': line.reviews,
    'factory.talk': line.talk,
    'factory.metrics': line.metrics,
    'factory.route': line.route,
    'factory.verdict': (p) => {
      const id = sessions.caller(p.token)
      return db.sessionOpts(id).reviewOf ? review.verdict(id, p) : line.verdict(p)
    },
    'factory.propose': line.propose,
    'factory.result': line.result,
    'factory.ask': line.ask,
    'factory.already': line.already,
    'factory.blocked': line.blocked,
    'factory.dispute_open': line.disputeOpen,
    'factory.decisions': line.decisions,
    'factory.providerResume': line.providerResume,
    'factory.causes': line.causes,
    'factory.cause': line.cause,
    'factory.offer': line.offer,
    'factory.chat': line.chat,
    'factory.chat_facts': line.chat_facts,
    'factory.chat_ask': line.chat_ask,
    'factory.chat_do': line.chat_do,
  } satisfies Partial<Handlers>
}
