// hostd's RPC params of the factory domain (params-schema.ts PARAMS).
import { z } from 'zod'

import {
  P,
  agent,
  ask,
  askOptions,
  chars,
  epoch,
  filled,
  hubName,
  int,
  item,
  keys30,
  num,
  overZero,
  posInt,
  project,
  projectId,
  result,
  rid,
  ticketKey,
  token,
} from './params-base-schema.ts'
import { FACTORY_KINDS, GATE_VERDICTS, MAX_ASK, MAX_SUBTASKS, type Method } from './protocol.ts'
import { bool, intRange, isStr, oneOf, rule, str, typed, upTo } from './settings-schema.ts'

// A new task's title (factory_propose, a plan's subtask) and its text.
const taskTitle = typed(
  (e) => z.string(e),
  'one line of 1 to 200 characters',
  (v) => !!v.trim() && !v.includes('\n') && v.length <= 200,
).describe('One line')
const taskText = chars(1, 30_000)

export const FACTORY_PARAMS = {
  'factory.enqueue': P({
    ...project,
    key: ticketKey,
    acceptor: rule<'human'>(
      ` can only be "human" (an item's acceptor is only lowered)`,
      (v) => v === 'human',
    ).optional(),
    agent: agent.optional(),
    model: chars(1, 200).optional(),
    before: ticketKey.nullable().optional(), // its place in its project's queue: before this queued key, null last (factory.rank's)
    hub: hubName.optional(),
    epoch: epoch.optional(),
    ...rid,
  }),
  'factory.ready': P({ ...project, key: ticketKey }),
  'factory.room': P({}),
  'factory.intake': P(project),
  'factory.release': P({ ...project, key: ticketKey, to: upTo(200), hub: hubName, epoch, ...rid }),
  'factory.list': P({ project: projectId.optional() }),
  'factory.counts': P({}),
  'factory.halt': P({ ...project, on: bool }),
  'factory.reviews': P(item),
  'factory.resolve': P({
    ...rid,
    ...item,
    to: oneOf(['queued', 'dropped', 'pr', 'already', 'rework', 'reviewing']),
    note: filled.optional(),
  }), // note: rework's, to the builder
  'factory.stop': P({ ...rid, ...item }),
  'factory.escape': P({ ...rid, ...item, reason: filled }),
  'factory.release_signoff': P({
    ...rid,
    ...project,
    sha: rule<string>('7 to 40 hex digits', (v) => isStr(v) && /^[0-9a-f]{7,40}$/i.test(v.trim())),
  }),
  'factory.settle': P({ ...rid, ...item }),
  'factory.metrics': P({ project: projectId.optional(), days: overZero.optional() }),
  'factory.route': P({ project: projectId.optional() }),
  'factory.gate': P({
    ...rid,
    ...item,
    verdict: oneOf(GATE_VERDICTS),
    note: str.optional(),
    kind: str.optional(),
    class: str.optional(),
    blockedBy: keys30.optional(),
    rows: z.array(int, { error: 'a list of rows' }).optional(),
  }),
  'factory.class': P({ ...item, class: str }),
  'factory.rank': P({ ...item, before: str.nullable() }),
  'factory.accept': P({ ...rid, ...item, verdict: oneOf(['accept', 'reject', 'seen']), note: str.optional() }),
  'factory.verdict': P({
    ...token,
    criteria: z.array(z.object({ id: str, pass: bool, evidence: str.optional() }), { error: 'a list' }),
    notes: str.optional(),
    findings: z
      .array(z.object({ file: str.describe('A repo path'), line: posInt, text: str }), { error: 'a list' })
      .describe("A reviewer's: each defect at its place in the repo")
      .optional(),
  }),
  'factory.propose': P({
    ...token,
    title: taskTitle,
    prompt: taskText.describe(
      'The task, as a builder would get it: what and why, then an `## Acceptance criteria` heading with a list of checks',
    ),
    kind: str
      .describe(
        `What its result is: code (the default), a document (${FACTORY_KINDS.filter((k) => k !== 'code').join(', ')}), or a kind of this project's own`,
      )
      .optional(),
  }),
  'factory.submit': P({ ...token, key: ticketKey.describe('Ticket key like ENG-123') }),
  'factory.result': P({ ...token, text: result.describe('The document, markdown') }),
  'factory.ask': P({
    ...token,
    to: typed(
      (e) => z.string(e),
      `a role's name or "human"`,
      (v) => !!v.trim(),
    ).describe('A role\'s name, or "human"; a role the project does not have asks the human'),
    question: ask.describe(`Up to ${MAX_ASK} characters, with what the answer needs`),
    options: askOptions
      .describe('The choices, if the answer is one of a few; a pick answers with its label')
      .optional(),
  }),
  'factory.already': P({
    ...token,
    ref: chars(1, 200).describe('What did it, up to 200 characters: a PR, commit or ticket (#189, say)'),
    evidence: ask.describe(`Up to ${MAX_ASK} characters: what you ran or read that shows each criterion holds already`),
  }),
  'factory.role_answer': P({ ...token, text: result.describe('The answer, markdown') }),
  'factory.plan': P({
    ...token,
    plan: result.describe('The plan, markdown'),
    subtasks: z
      .array(
        z.object({
          title: taskTitle,
          body: taskText
            .describe('What and why, then an `## Acceptance criteria` heading with a list of checks')
            .optional(),
        }),
        { error: 'a list' },
      )
      .min(2, 'at least 2 subtasks')
      .max(MAX_SUBTASKS, `at most ${MAX_SUBTASKS} subtasks`)
      .describe(
        `Only when the task is too big for one PR: 2 to ${MAX_SUBTASKS} smaller tasks, in the order to build them. Each waits for the one before it`,
      )
      .optional(),
  }),
  'factory.answer': P({ ...rid, ...item, text: filled }),
  'factory.dispute_open': P({
    ...token,
    criterion: str.describe('Its id, as the review named it (c2, say)'),
    why: ask.describe(`Up to ${MAX_ASK} characters: why it does not belong to this task`),
  }),
  'factory.dispute': P({ ...rid, ...item, verdict: oneOf(['keep', 'drop']), note: str.optional() }),
  'factory.accept_verdict': P({
    ...token,
    accept: bool.optional(),
    note: chars(0, MAX_ASK, `up to ${MAX_ASK} characters`).describe(`Up to ${MAX_ASK} characters`).optional(),
    revert: bool.describe('Revert the document you accepted (accept is then ignored)').optional(),
  }),
  'factory.decide': P({
    ...rid,
    ...token,
    subject: str.describe("The item's key, as the matter names it (FP-3, say)"),
    verdict: str,
    reason: ask.describe(`Up to ${MAX_ASK} characters`),
    text: str.describe("With answer: the answer to the builder's question").optional(),
  }),
  'factory.confirm': P({ ...rid, ...project, decision: num, ok: bool }),
  'factory.decisions': P({ project: projectId.optional(), query: str.optional(), limit: intRange(1, 1000).optional() }),
  'factory.resume': P(project),
  'factory.providerResume': P({ key: str }),
  'factory.revise': P({
    ...rid,
    ...token,
    decision: num.describe("The decision's # in the journal"),
    verdict: str,
    why: ask.describe(`Up to ${MAX_ASK} characters`),
  }),
  'factory.watch_eval': P(project),
  'factory.decide_eval': P(project),
  'factory.lessons': P(project),
  'factory.lesson': P({ ...project, id: num, verdict: oneOf(['approve', 'reject', 'retire']), text: str.optional() }),
} satisfies Partial<Record<Method, z.ZodType>>
