import type { Db } from './db.ts'
import type { createFactory } from './factory.ts'
import type { createReview } from './review.ts'
import type { Handlers } from './server.ts'
import type { Sessions } from './sessions.ts'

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
    'factory.room': line.room,
    'factory.intake': line.intake,
    'factory.release': line.release,
    'factory.halt': line.halt,
    'factory.resolve': line.resolve,
    'factory.stop': line.stopItem,
    'factory.escape': line.escape,
    'factory.release_signoff': line.release_signoff,
    'factory.settle': line.settle,
    'factory.reviews': line.reviews,
    'factory.metrics': line.metrics,
    'factory.route': line.route,
    'factory.verdict': (p) => {
      const id = sessions.caller(p.token)
      return db.sessionOpts(id).reviewOf ? review.verdict(id, p) : line.verdict(p)
    },
    'factory.propose': line.propose,
    'factory.gate': line.gate,
    'factory.class': line.setClass,
    'factory.rank': line.rank,
    'factory.result': line.result,
    'factory.accept': line.accept,
    'factory.ask': line.ask,
    'factory.already': line.already,
    'factory.role_answer': line.roleAnswer,
    'factory.plan': line.plan,
    'factory.answer': line.answer,
    'factory.dispute_open': line.disputeOpen,
    'factory.dispute': line.dispute,
    'factory.accept_verdict': line.acceptVerdict,
    'factory.decide': line.decide,
    'factory.confirm': line.confirm,
    'factory.decisions': line.decisions,
    'factory.resume': line.resume,
    'factory.providerResume': line.providerResume,
    'factory.revise': line.revise,
    'factory.watch_eval': line.watchEval,
    'factory.decide_eval': line.decideEval,
    'factory.lessons': line.lessons,
    'factory.lesson': line.lesson,
  } satisfies Partial<Handlers>
}
