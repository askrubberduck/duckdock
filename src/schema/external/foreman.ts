import { z } from 'zod'

import { ADVISED, TALK_DOES } from '../../protocol.ts'
import { str as s } from '../settings.ts'
import { n, obj } from './external.ts'

// How the foreman's model reads a ticket (hostd/factory/foreman.ts): its kind, its criteria, and what to do with it. why:
// of aside and ask. same: the key of the open task that does the same work. answers: the likely ones to question.
export const foremanSpec = obj({
  kind: s,
  criteria: z.array(s),
  do: z.enum(['start', 'aside', 'ask']).catch('start'),
  why: s.nullish(),
  same: s.nullish().catch(null),
  question: s.nullish(),
  answers: z.array(s).nullish().catch(null),
})
// Whether the human's words at one task hold for the project's others: till when (a date), which earlier ones they replace.
export const foremanKeeps = obj({ keep: z.boolean(), until: s.nullish(), replaces: n.nullish() })
// Why a review failed (hostd/factory/causes.ts): each cause, a known one's id or a new name, and the criterion that shows it.
export const causeNames = obj({
  causes: z.array(obj({ id: n.nullish(), name: s.nullish(), criterion: s, what: s })),
})
// The change that stops a repeated cause, and the task that makes it. none: no change does.
export const causeFix = obj({
  form: z.enum(['check', 'rule', 'none']),
  question: s.nullish(),
  change: s.nullish(),
  title: s.nullish(),
  task: s.nullish(),
  criteria: z.array(s).nullish(),
})
// The foreman model's answer (hostd/factory/foreman.ts): what it advises, why, the numbers of the facts it rests on; the
// criterion to change (its id) and the new text; its answer to the
// human, when they said something. question, label, other: the same as one plain question with two answers (Advice.say);
// told: the human's last words say what to do, and do is that. proof: the number of the fact that settles do alone (Advice.proof).
export const foremanAnswer = obj({
  do: z.enum([...ADVISED, 'none']),
  reason: s,
  facts: z.array(n),
  note: s.nullish(),
  criterion: s.nullish(),
  text: s.nullish(),
  missing: s.nullish(),
  answer: s.nullish(),
  question: s.nullish(),
  label: s.nullish(),
  other: obj({ do: z.string(), label: s, note: s.nullish() }).nullish().catch(null),
  told: z.boolean().nullish(),
  proof: n.nullish().catch(null),
  answers: z
    .array(obj({ label: s, do: s.nullish() }))
    .nullish()
    .catch(null),
  settled: z.boolean().nullish(),
})
// A helper's opinion on the case (hostd/factory/roles.ts): an open act or none, and why.
export const foremanRole = obj({ do: s, why: s })
// What the foreman proposes by itself (hostd/factory/offers.ts): a rule for the chats, the messages that ask for it by
// number; a new task, the facts that show it by number.
export const ruleOffer = obj({ offer: obj({ question: s, rule: s, messages: z.array(n) }).nullable() })
export const taskOffer = obj({
  offer: obj({ question: s, why: s, title: s, task: s, criteria: z.array(s), facts: z.array(n) }).nullable(),
})
// The foreman's answer in the talk (hostd/factory/talk-line.ts): the tasks and the projects by number.
// An order for a project that does not read is none: never one for all of them.
export const lineAnswer = obj({
  say: s,
  acts: z
    .array(obj({ do: z.enum(['open', ...TALK_DOES]), task: n }))
    .nullish()
    .catch(null),
  order: obj({ do: z.enum(TALK_DOES), task: n })
    .nullish()
    .catch(null),
  remember: obj({ text: s, until: s.nullish(), project: n.nullish() }).nullish().catch(null),
})
// The human's words on a proposal: a yes, a no, or the proposal in other words.
export const offerAnswer = obj({
  do: z.enum(['take', 'decline', 'again']),
  question: s.nullish(),
  rule: s.nullish(),
  why: s.nullish(),
  title: s.nullish(),
  task: s.nullish(),
  criteria: z.array(s).nullish(),
})
